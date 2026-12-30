import type {
  AnalyzerAction,
  AnalyzerRule,
  FirewallJsonObject,
  FirewallJsonValue,
  FirewallSnapshot,
} from '#shared/types/firewallAnalyzer'
import { buildFirewallProcessingPlan, firewallResourceKey } from '#shared/utils/firewallAnalyzer'

interface Item {
  kind: 'Policy' | 'Collection group' | 'Collection' | 'Rule' | 'IP group'
  name: string
  resourceId: string
  path: string[]
  fields: FirewallJsonObject
  ruleOrder?: string[]
  action?: AnalyzerAction
}

export interface ConfigurationChange extends Omit<Item, 'fields' | 'ruleOrder'> {
  key: string
  status: 'Added' | 'Changed' | 'Removed'
  fields: { label: string; before: string[]; after: string[] }[]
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

function indexSnapshot(snapshot: FirewallSnapshot) {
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
            ruleOrder: collection.rules.map((rule) => rule.name),
          },
          groupKey,
        )
        for (const rule of collection.rules) {
          add(
            {
              kind: 'Rule',
              name: rule.name,
              path: [...path, collection.name],
              resourceId,
              fields: ruleFields(rule),
              action: collection.action,
            },
            collectionKey,
          )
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

function changes(before?: Item, after?: Item) {
  const fields: ConfigurationChange['fields'] = []
  const left = new Map(Object.entries(before?.fields ?? {}))
  const right = new Map(Object.entries(after?.fields ?? {}))
  const keys = new Set([...left.keys(), ...right.keys()])
  for (const field of keys) {
    if (ignored.has(field)) {
      continue
    }
    const a = values(field, left.get(field))
    const b = values(field, right.get(field))
    const removed = difference(a, b)
    const added = difference(b, a)
    if (removed.length > 0 || added.length > 0) {
      fields.push({ label: fieldLabel(field), before: removed, after: added })
    }
  }
  // An insertion shifts indexes without changing the order of the surviving rules.
  if (before?.ruleOrder && after?.ruleOrder) {
    const oldNames = new Set(before.ruleOrder)
    const newNames = new Set(after.ruleOrder)
    const a = before.ruleOrder.filter((name) => newNames.has(name))
    const b = after.ruleOrder.filter((name) => oldNames.has(name))
    const moved = a.filter((name, i) => name !== b[i])
    if (moved.length > 0) {
      fields.push({
        label: 'Rule order',
        before: moved,
        after: b.filter((name, i) => name !== a[i]),
      })
    }
  }
  return fields
}

export function compareConfigurations(
  before: FirewallSnapshot,
  after: FirewallSnapshot,
): ConfigurationChange[] {
  const original = indexSnapshot(before)
  const updated = indexSnapshot(after)
  const results: ConfigurationChange[] = []
  for (const key of new Set([...original.keys(), ...updated.keys()])) {
    const a = original.get(key)
    const b = updated.get(key)
    const item = b ?? a
    const fields = changes(a, b)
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
      action: status === 'Changed' ? undefined : item.action,
      fields,
    })
  }
  return results
}

export function hasMissingResources(snapshot: FirewallSnapshot): boolean {
  return snapshot.policies.some((policy) => {
    const plan = buildFirewallProcessingPlan(snapshot, policy.id)
    return !plan.complete || plan.missingIpGroupIds.length > 0
  })
}
