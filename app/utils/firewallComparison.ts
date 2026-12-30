import type {
  AnalyzerAction,
  AnalyzerRule,
  FirewallJsonObject,
  FirewallJsonValue,
  FirewallSnapshot,
} from '#shared/types/firewallAnalyzer'
import { buildFirewallProcessingPlan, firewallResourceKey } from '#shared/utils/firewallAnalyzer'

import { analyzerAddresses, analyzerProtocols, resourceName } from './analyzerPresentation'

interface Item {
  kind: 'Policy' | 'Collection group' | 'Collection' | 'Rule' | 'IP group'
  name: string
  resourceId: string
  path: string[]
  fields: FirewallJsonObject
  ruleOrder?: Map<string, string>
  rule?: AnalyzerRule
  action?: AnalyzerAction
}

export interface ConfigurationChange extends Omit<Item, 'fields' | 'ruleOrder' | 'rule'> {
  key: string
  status: 'Added' | 'Changed' | 'Removed'
  previousAction?: AnalyzerAction
  traffic?: string
  fields: {
    label: string
    before: string[]
    after: string[]
    common?: string[]
    order?: boolean
    ipGroups?: boolean
  }[]
}

const ignored = new Set([
  'id',
  'type',
  'name',
  'properties',
  'etag',
  'provisioningState',
  'systemData',
  'resourceGroup',
  'size',
  'resources',
  'groups',
  'ruleCollectionGroups',
  'childPolicies',
  'firewalls',
  'basePolicyId',
  'selectedPolicyId',
])

function ruleFields(rule: AnalyzerRule): FirewallJsonObject {
  const fields: FirewallJsonObject = { ...rule.properties, ruleType: rule.ruleType }
  if (rule.ruleType !== 'Application') {
    fields['ipProtocols'] ??= fields['protocols']
    fields['protocols'] = undefined
  }
  return fields
}

function indexSnapshot(snapshot: FirewallSnapshot, children: Map<string, Set<string>>) {
  const items = new Map<string, Item>()
  const occurrences = new Map<string, number>()
  function add(item: Item, parent = '') {
    const identity = JSON.stringify([
      parent,
      item.kind,
      parent ? item.name : firewallResourceKey(item.resourceId),
    ])
    // Some exports repeat a rule name in one collection. Keep every occurrence.
    const occurrence = occurrences.get(identity) ?? 0
    occurrences.set(identity, occurrence + 1)
    const key = identity + occurrence
    const siblings = children.get(parent) ?? new Set<string>()
    siblings.add(key)
    children.set(parent, siblings)
    items.set(key, item)
    return key
  }

  for (const policy of snapshot.policies) {
    const resourceId = policy.id
    const policyKey = add({
      kind: 'Policy',
      name: policy.name,
      resourceId,
      path: [],
      fields: { ...policy.settings, basePolicy: policy.basePolicyId },
    })
    for (const group of policy.groups) {
      const groupKey = add(
        {
          kind: 'Collection group',
          name: group.name,
          resourceId,
          path: [policy.name],
          fields: { priority: group.priority },
        },
        policyKey,
      )
      for (const collection of group.collections) {
        const path = [policy.name, group.name]
        const ruleOrder = new Map<string, string>()
        const collectionKey = add(
          {
            kind: 'Collection',
            name: collection.name,
            path,
            resourceId,
            fields: {
              action: collection.action,
              priority: collection.priority,
              ruleType: collection.ruleType,
            },
            ruleOrder,
          },
          groupKey,
        )
        for (const rule of collection.rules) {
          const ruleKey = add(
            {
              rule,
              kind: 'Rule',
              name: rule.name,
              path: [...path, collection.name],
              resourceId,
              fields: ruleFields(rule),
              action: collection.action,
            },
            collectionKey,
          )
          ruleOrder.set(ruleKey, rule.name)
        }
      }
    }
  }
  for (const group of snapshot.ipGroups) {
    add({
      kind: 'IP group',
      name: group.name,
      path: [],
      resourceId: group.id,
      fields: { ipAddresses: group.addresses },
    })
  }
  return items
}

const labels: Record<string, string> = {
  sourceIpGroups: 'Source IP groups',
  destinationIpGroups: 'Destination IP groups',
  ipAddresses: 'IP addresses',
  ipProtocols: 'IP protocols',
  targetFqdns: 'Target FQDNs',
  destinationFqdns: 'Destination FQDNs',
  targetUrls: 'Target URLs',
  fqdnTags: 'FQDN tags',
  dnsSettings: 'DNS settings',
}
const capitals = /[A-Z]/gu
function fieldLabel(key: string) {
  return Object.hasOwn(labels, key)
    ? (labels[key] ?? key)
    : key.charAt(0).toUpperCase() + key.slice(1).replaceAll(capitals, (c) => ` ${c.toLowerCase()}`)
}

function canonical(value: FirewallJsonValue): FirewallJsonValue {
  if (Array.isArray(value)) {
    return value.map((item) => canonical(item))
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonical(value[key])]),
    )
  }
  return value
}

function describe(value: FirewallJsonValue) {
  if (typeof value === 'string') {
    return value || '""'
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value['protocolType'] === 'string' &&
    typeof value['port'] === 'number' &&
    Object.keys(value).length === 2
  ) {
    return `${value['protocolType'].toUpperCase()}:${value['port']}`
  }
  return JSON.stringify(value)
}

function values(field: string, value: FirewallJsonValue) {
  const items = new Map<string, string>()
  for (const part of Array.isArray(value) ? value : [value]) {
    if (part === undefined || part === null) {
      continue
    }
    const reference =
      field === 'basePolicy' || field === 'sourceIpGroups' || field === 'destinationIpGroups'
    const key =
      reference && typeof part === 'string'
        ? firewallResourceKey(part)
        : JSON.stringify(canonical(part))
    items.set(key, describe(part))
  }
  return items
}

function difference(left: Map<string, string>, right: Map<string, string>) {
  return [...left].filter(([key]) => !right.has(key)).map(([, value]) => value)
}

function fieldChanges(before: FirewallJsonObject, after: FirewallJsonObject, prefix = '') {
  const fields: ConfigurationChange['fields'] = []
  const left = new Map(Object.entries(before))
  const right = new Map(Object.entries(after))
  for (const field of new Set([...left.keys(), ...right.keys()])) {
    if ((!prefix && ignored.has(field)) || field === 'etag' || field === 'provisioningState') {
      continue
    }
    const label = prefix + fieldLabel(field)
    const previous = left.get(field)
    const current = right.get(field)
    const oldObject = objectFields(previous)
    const newObject = objectFields(current)
    if (oldObject || newObject) {
      fields.push(...fieldChanges(oldObject ?? {}, newObject ?? {}, `${label} / `))
      if ((oldObject || previous === undefined) && (newObject || current === undefined)) {
        continue
      }
    }
    const a = values(field, oldObject ? undefined : previous)
    const b = values(field, newObject ? undefined : current)
    const removed = difference(a, b)
    const added = difference(b, a)
    if (removed.length > 0 || added.length > 0) {
      fields.push({
        label,
        before: removed,
        after: added,
        common: [...a].filter(([key]) => b.has(key)).map(([, value]) => value),
        ipGroups: field === 'sourceIpGroups' || field === 'destinationIpGroups',
      })
    }
  }
  return fields
}

function objectFields(value: FirewallJsonValue) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined
}

function ruleMoves(
  before: Map<string, string>,
  after: Map<string, string>,
): ConfigurationChange['fields'] {
  // Insertions shift indexes without changing the order of the surviving rules.
  const surviving = [...before.keys()].filter((key) => after.has(key))
  const positions = new Map([...after.keys()].map((key, i) => [key, i + 1]))
  const updated = [...after.keys()].filter((key) => before.has(key))
  const moved = new Set(surviving.filter((key, i) => updated[i] !== key))
  return [...before].flatMap(([key, name], i) =>
    moved.has(key) && positions.get(key) !== i + 1
      ? [
          {
            label: `Rule order · ${name}`,
            before: [`#${i + 1}`],
            after: [`#${positions.get(key)}`],
            order: true,
          },
        ]
      : [],
  )
}

function ruleTraffic(rule: AnalyzerRule) {
  function endpoint(side: 'source' | 'destination') {
    const endpoints = analyzerAddresses(rule, new Map(), side).flatMap((part) =>
      part.groupId === undefined ? part.values : [part.label],
    )
    const first = endpoints[0] ?? '—'
    return endpoints.length > 1 ? `${first} and ${endpoints.length - 1} more` : first
  }
  return `${endpoint('source')} → ${endpoint('destination')} · ${analyzerProtocols(rule)}`
}

function* orderedKeys(children: Map<string, Set<string>>, parent = ''): Generator<string> {
  for (const key of children.get(parent) ?? []) {
    yield key
    yield* orderedKeys(children, key)
  }
}

export function compareConfigurations(
  before: FirewallSnapshot,
  after: FirewallSnapshot,
): ConfigurationChange[] {
  const children = new Map<string, Set<string>>()
  const original = indexSnapshot(before, children)
  const updated = indexSnapshot(after, children)
  const results: ConfigurationChange[] = []
  for (const key of orderedKeys(children)) {
    const a = original.get(key)
    const b = updated.get(key)
    const item = b ?? a
    const fields = fieldChanges(a?.fields ?? {}, b?.fields ?? {})
    if (a?.ruleOrder && b?.ruleOrder) {
      fields.push(...ruleMoves(a.ruleOrder, b.ruleOrder))
    }
    if (!item || (a && b && fields.length === 0)) {
      continue
    }
    let status: ConfigurationChange['status'] = 'Changed'
    if (!a) {
      status = 'Added'
    } else if (!b) {
      status = 'Removed'
    }
    results.push({
      key,
      kind: item.kind,
      name: item.name,
      resourceId: item.resourceId,
      path: item.path,
      status,
      action: item.action,
      previousAction: a && b && a.action !== b.action ? a.action : undefined,
      traffic: item.rule && status !== 'Changed' ? ruleTraffic(item.rule) : undefined,
      fields,
    })
  }
  return results
}

export function configurationGaps(snapshot: FirewallSnapshot): string[] {
  const gaps = new Set<string>()
  for (const policy of snapshot.policies) {
    const plan = buildFirewallProcessingPlan(snapshot, policy.id)
    for (const reason of plan.incompleteReasons) {
      gaps.add(reason)
    }
    for (const id of plan.missingIpGroupIds) {
      gaps.add(`Missing IP group · ${resourceName(id)}`)
    }
  }
  return [...gaps]
}
