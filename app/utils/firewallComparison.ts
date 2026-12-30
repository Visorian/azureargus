import type {
  AnalyzerAction,
  AnalyzerPolicy,
  ProcessingCollection,
  AnalyzerRule,
  FirewallJsonObject,
  FirewallJsonValue,
  FirewallSnapshot,
} from '#shared/types/firewallAnalyzer'
import { buildFirewallProcessingPlan, firewallResourceKey } from '#shared/utils/firewallAnalyzer'

import type { InspectedRule, PolicyInspection } from './analyzerInspection'
import { describeRule } from './analyzerInspection'
import { resourceName } from './analyzerPresentation'

export interface ComparisonSource {
  name: string
  snapshot: FirewallSnapshot
}
export interface ComparisonPair {
  left: ComparisonSource
  right: ComparisonSource
}
export type ChangeStatus = 'Added' | 'Changed' | 'Removed'

export interface ComparisonTable extends Pick<PolicyInspection, 'collections' | 'byId' | 'total'> {
  changes: ConfigurationChange[]
  resources: ConfigurationChange[]
  policies: AnalyzerPolicy[]
  groups: Record<'before' | 'after', FirewallSnapshot['ipGroups']>
  ruleChanges: Map<AnalyzerRule, ConfigurationChange>
  collectionChanges: Map<string, ConfigurationChange>
  groupChanges: Map<string, ConfigurationChange>
  previousRules: Map<AnalyzerRule, InspectedRule>
  gaps: { side: string; reasons: string[] }[]
  unrelated: boolean
}

interface Item {
  kind: 'Policy' | 'Collection group' | 'Collection' | 'Rule' | 'IP group'
  name: string
  resourceId: string
  path: string[]
  fields: FirewallJsonObject
  ruleOrder?: Set<string>
  collection?: ProcessingCollection
  policy?: AnalyzerPolicy
  parent?: string
  index?: number
  rule?: AnalyzerRule
  action?: AnalyzerAction
}

export interface ConfigurationChange extends Pick<
  Item,
  'kind' | 'name' | 'path' | 'resourceId' | 'action'
> {
  key: string
  status: ChangeStatus
  previousAction?: AnalyzerAction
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
    items.set(key, { ...item, parent })
    return key
  }

  for (const policy of snapshot.policies) {
    const resourceId = policy.id
    const policyKey = add({
      kind: 'Policy',
      policy,
      name: policy.name,
      resourceId,
      path: [],
      fields: { ...policy.settings, basePolicy: policy.basePolicyId },
    })
    for (const group of policy.groups.toSorted((a, b) => a.priority - b.priority)) {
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
      for (const collection of group.collections.toSorted((a, b) => a.priority - b.priority)) {
        const path = [policy.name, group.name]
        const ruleOrder = new Set<string>()
        const collectionKey = add(
          {
            kind: 'Collection',
            action: collection.action,
            collection: {
              ...collection,
              id: collection.name,
              policyId: policy.id,
              policyName: policy.name,
              groupPriority: group.priority,
              groupName: group.name,
              inherited: false,
              reason: '',
            },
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
        for (const [index, rule] of collection.rules.entries()) {
          const ruleKey = add(
            {
              rule,
              kind: 'Rule',
              index,
              name: rule.name,
              path: [...path, collection.name],
              resourceId,
              fields: ruleFields(rule),
              action: collection.action,
            },
            collectionKey,
          )
          ruleOrder.add(ruleKey)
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

function ruleMoves(before: Set<string>, after: Set<string>) {
  // Ignore insertions and deletions when comparing the relative order of surviving rules.
  const surviving = [...before].filter((key) => after.has(key))
  const updated = [...after].filter((key) => before.has(key))
  return surviving.filter((key, index) => updated[index] !== key)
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
): ComparisonTable {
  const children = new Map<string, Set<string>>()
  // Keep the right-hand order and append removed rows under their original parent.
  const updated = indexSnapshot(after, children)
  const original = indexSnapshot(before, children)
  const changes = new Map<string, ConfigurationChange>()
  const beforeGroups = new Map(
    before.ipGroups.map((group) => [firewallResourceKey(group.id), group]),
  )
  const afterGroups = new Map(after.ipGroups.map((group) => [firewallResourceKey(group.id), group]))
  const baseIds = new Set(
    [...after.policies, ...before.policies].flatMap((p) =>
      p.basePolicyId === undefined ? [] : [firewallResourceKey(p.basePolicyId)],
    ),
  )
  const moved = new Set<string>()
  const table: ComparisonTable = {
    total: 0,
    collections: [],
    byId: new Map(),
    policies: [],
    groups: { before: before.ipGroups, after: after.ipGroups },
    changes: [],
    resources: [],
    ruleChanges: new Map(),
    collectionChanges: new Map(),
    groupChanges: new Map(),
    previousRules: new Map(),
    gaps: [
      { side: 'Left', reasons: configurationGaps(before) },
      { side: 'Right', reasons: configurationGaps(after) },
    ].filter((side) => side.reasons.length),
    unrelated: !after.policies.some((p) =>
      before.policies.some((q) => firewallResourceKey(p.id) === firewallResourceKey(q.id)),
    ),
  }
  for (const key of orderedKeys(children)) {
    const a = original.get(key)
    const b = updated.get(key)
    const item = b ?? a
    if (!item) {
      continue
    }
    const fields = fieldChanges(a?.fields ?? {}, b?.fields ?? {})
    if (a?.ruleOrder && b?.ruleOrder) {
      for (const rule of ruleMoves(a.ruleOrder, b.ruleOrder)) {
        moved.add(rule)
      }
    }
    if (moved.has(key) && a?.index !== undefined && b?.index !== undefined && a.index !== b.index) {
      fields.push({
        label: 'Rule order',
        before: [`#${a.index + 1}`],
        after: [`#${b.index + 1}`],
        order: true,
      })
    }
    if (item.rule && a?.action && b?.action && a.action !== b.action) {
      fields.unshift({ label: 'Action', before: [a.action], after: [b.action] })
    }
    let change: ConfigurationChange | undefined
    if (!a || !b || fields.length > 0) {
      let status: ChangeStatus = 'Changed'
      if (!a) {
        status = 'Added'
      } else if (!b) {
        status = 'Removed'
      }
      change = {
        key,
        kind: item.kind,
        name: item.name,
        resourceId: item.resourceId,
        path: item.path,
        status,
        action: item.action,
        previousAction: a && b && a.action !== b.action ? a.action : undefined,
        fields,
      }
      changes.set(key, change)
      table.changes.push(change)
      if (
        item.kind === 'Policy' ||
        item.kind === 'IP group' ||
        (item.kind === 'Collection group' && !children.has(key))
      ) {
        table.resources.push(change)
      }
    }
    if (item.policy) {
      table.policies.push(item.policy)
    }
    if (item.collection) {
      const collection = {
        ...item.collection,
        id: key,
        inherited: baseIds.has(firewallResourceKey(item.resourceId)),
      }
      const row = {
        collection,
        ordinal: table.collections.length + 1,
        rules: [],
        searchText: [
          ...item.path,
          item.name,
          item.resourceId,
          collection.action,
          collection.ruleType,
          a?.collection?.action,
          a?.collection?.priority,
          b?.collection?.priority,
          a?.collection?.groupPriority,
          b?.collection?.groupPriority,
        ]
          .join('\n')
          .toLowerCase(),
      }
      table.byId.set(key, row)
      table.collections.push(row)
      if (change) {
        table.collectionChanges.set(key, change)
      }
      const group = changes.get(item.parent ?? '')
      if (group) {
        table.groupChanges.set(key, group)
      }
    }
    const row = table.byId.get(item.parent ?? '')
    if (item.rule && row) {
      const detail = describeRule(
        row.collection,
        item.rule,
        item.index ?? 0,
        b ? afterGroups : beforeGroups,
      )
      if (a?.rule && b) {
        const previous = describeRule(row.collection, a.rule, a.index ?? 0, beforeGroups)
        table.previousRules.set(item.rule, previous)
        detail.searchText += `\n${previous.searchText}`
      }
      if (change) {
        table.ruleChanges.set(item.rule, change)
        detail.searchText += `\n${change.fields
          .flatMap((f) => [f.label].concat(f.before, f.after))
          .join('\n')
          .toLowerCase()}`
      }
      row.rules.push(detail)
      table.total += 1
    }
  }
  return table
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
