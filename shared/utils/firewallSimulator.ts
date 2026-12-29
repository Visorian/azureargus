import type {
  FirewallExport,
  FirewallJsonObject,
  FirewallJsonValue,
  FirewallProcessingPlan,
  FirewallSimulationResult,
  FirewallSnapshot,
  FirewallTrafficErrors,
  ProcessingCollection,
  SimulationTraceEntry,
  SimulatorAction,
  SimulatorExpectation,
  SimulatorIpGroup,
  SimulatorPolicy,
  SimulatorRule,
  SimulatorRuleCollection,
  SimulatorRuleCollectionGroup,
  SimulatorRuleType,
  SimulatorTraffic,
} from '../types/firewallSimulator'

const RULE_TYPES: SimulatorRuleType[] = ['DNAT', 'Network', 'Application']
const PRIORITY_MIN = 100
const PRIORITY_MAX = 65_000
const POLICY_TYPE = 'microsoft.network/firewallpolicies'
const GROUP_TYPE = `${POLICY_TYPE}/rulecollectiongroups`
const IP_GROUP_TYPE = 'microsoft.network/ipgroups'
const TRAILING_SLASH = /\/$/u
const TRAILING_DOT = /\.$/u
const BOM = /^\uFEFF/u
const CIDR_PREFIX = /^\d{1,2}$/u
const FLOW_PORT = /^\d{1,5}$/u
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu
const DNS_SUFFIX = /\.[a-z][a-z0-9-]*$/iu
const GROUP_ID_SEPARATOR = '/rulecollectiongroups/'
const IPV4_PART = /^(?:0|[1-9]\d{0,2})$/u
const PORT_RANGE = /^(\d+)(?:-(\d+))?$/u
const POLICY_PATH = /(?:^|\/)firewallpolicies\/([^/]+)$/iu
const GROUP_PATH = /(?:^|\/)firewallpolicies\/([^/]+)\/rulecollectiongroups\/([^/]+)$/iu

interface ImportedResource {
  resource: FirewallJsonObject
  owner?: string
}

interface ImportedSnapshot {
  resources: ImportedResource[]
  selectedPolicyId?: string
}

interface MatchResult {
  status: 'match' | 'no-match' | 'unknown' | 'skipped'
  reason: string
  condition?: string
  checks?: SimulationTraceEntry['checks']
}

function jsonValue(value: unknown): value is FirewallJsonValue {
  if (
    value === undefined ||
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return true
  }
  if (typeof value === 'number') {
    return Number.isFinite(value)
  }
  if (Array.isArray(value)) {
    return value.every((item: unknown) => jsonValue(item))
  }
  return record(value)
}

function record(value: unknown): value is FirewallJsonObject {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((item: unknown) => jsonValue(item))
  )
}

function properties(value: FirewallJsonObject): FirewallJsonObject {
  return record(value['properties']) ? { ...value, ...value['properties'] } : value
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} must be an array.`)
  }
  return value
}

function strings(value: unknown, label: string): string[] {
  if (value === undefined || value === null) {
    return []
  }
  return array(value, label).map((item) => requiredText(item, label))
}

function requiredText(value: unknown, label: string): string {
  const result = text(value)
  if (result === undefined) {
    throw new Error(`${label} is required.`)
  }
  if (result.startsWith('[')) {
    throw new Error(
      `${label} contains an unresolved ARM expression. Export deployed resources instead.`,
    )
  }
  return result
}

function priority(value: unknown, label: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < PRIORITY_MIN ||
    value > PRIORITY_MAX
  ) {
    throw new Error(`${label} must be an integer from ${PRIORITY_MIN} to ${PRIORITY_MAX}.`)
  }
  return value
}

function key(value: string): string {
  return value.toLowerCase().replace(TRAILING_SLASH, '')
}

export { key as firewallResourceKey }

function lastName(value: string): string {
  return value.slice(value.lastIndexOf('/') + 1)
}

function resourceKind(value: FirewallJsonObject): string {
  const explicitType = text(value['type'])?.toLowerCase()
  if (explicitType !== undefined) {
    if (explicitType === 'rulecollectiongroups') {
      return GROUP_TYPE
    }
    return explicitType
  }
  if (Array.isArray(value['policies'])) {
    return ''
  }
  const fields = properties(value)
  if (Array.isArray(fields['ipAddresses'])) {
    return IP_GROUP_TYPE
  }
  if (Array.isArray(fields['ruleCollections'])) {
    return GROUP_TYPE
  }
  const id = text(value['id']) ?? ''
  if (
    POLICY_PATH.test(id) ||
    'basePolicy' in fields ||
    'ruleCollectionGroups' in fields ||
    'groups' in fields
  ) {
    return POLICY_TYPE
  }
  return ''
}

function collectResources(value: unknown, imported: ImportedSnapshot, owner?: string): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectResources(item, imported, owner)
    }
    return
  }
  if (!record(value)) {
    throw new Error(
      'Import JSON must contain Azure policy, rule collection group, or IP group objects.',
    )
  }
  if (text(value['nextLink']) !== undefined) {
    throw new Error(
      'This REST response has a nextLink. Fetch all pages and import their resource objects together.',
    )
  }
  if (value['selectedPolicyId'] !== undefined) {
    const id = requiredText(value['selectedPolicyId'], 'selectedPolicyId')
    if (imported.selectedPolicyId !== undefined && key(imported.selectedPolicyId) !== key(id)) {
      throw new Error('Imported bundles have conflicting selectedPolicyId values.')
    }
    imported.selectedPolicyId = id
  }
  const kind = resourceKind(value)
  if (kind === POLICY_TYPE) {
    const suppliedId =
      value['id'] === undefined
        ? undefined
        : requiredText(value['id'], 'Policy ID').replace(TRAILING_SLASH, '')
    const name = requiredText(value['name'] ?? lastName(suppliedId ?? ''), 'Policy name')
    const id = suppliedId ?? `Microsoft.Network/firewallPolicies/${name}`
    if (POLICY_PATH.test(id) && key(name) !== key(lastName(id))) {
      throw new Error(`Policy name ${name} conflicts with its ID ${id}.`)
    }
    imported.resources.push({ resource: { ...value, id, name } })
    const fields = properties(value)
    for (const field of ['ruleCollectionGroups', 'groups', 'resources']) {
      const children = fields[field]
      if (!Array.isArray(children)) {
        continue
      }
      for (const child of children) {
        if (record(child) && (field === 'resources' || 'ruleCollections' in properties(child))) {
          collectResources(child, imported, id)
        }
      }
    }
    return
  }
  if (kind === GROUP_TYPE || kind === IP_GROUP_TYPE) {
    imported.resources.push({ owner, resource: value })
    return
  }
  let foundContainer = false
  for (const field of [
    'resources',
    'value',
    'policies',
    'ruleCollectionGroups',
    'groups',
    'ipGroups',
  ]) {
    if (Array.isArray(value[field])) {
      foundContainer = true
      collectResources(value[field], imported, owner)
    }
  }
  if (!foundContainer && text(value['type']) === undefined) {
    throw new Error(
      'No supported Azure resources found. Include policies, their rule collection groups, and referenced IP groups.',
    )
  }
}

function parseRuleType(value: unknown): SimulatorRuleType | undefined {
  switch (value) {
    case 'NatRule':
    case 'DNAT': {
      return 'DNAT'
    }
    case 'NetworkRule':
    case 'Network': {
      return 'Network'
    }
    case 'ApplicationRule':
    case 'Application': {
      return 'Application'
    }
    default: {
      return undefined
    }
  }
}

function validPort(value: string): boolean {
  return FLOW_PORT.test(value) && Number(value) >= 1 && Number(value) <= 65_535
}

function validHostname(hostname: string): boolean {
  return hostname.length <= 253 && hostname.split('.').every((label) => DNS_LABEL.test(label))
}

function hasTranslationTarget(value: unknown): boolean {
  // An unused field may be blank. Keep malformed non-string values visible to validation.
  return typeof value === 'string'
    ? text(value) !== undefined
    : value !== undefined && value !== null
}

export function translatedEndpoint(fields: FirewallJsonObject, name: string): string {
  const address = fields['translatedAddress']
  const fqdn = fields['translatedFqdn']
  const hasAddress = hasTranslationTarget(address)
  const hasFqdn = hasTranslationTarget(fqdn)
  if (hasAddress === hasFqdn) {
    throw new Error(`DNAT rule ${name} needs exactly one translatedAddress or translatedFqdn.`)
  }
  let target: string
  if (hasAddress) {
    target = requiredText(address, `${name} translatedAddress`)
    if (ipv4(target) === undefined) {
      throw new Error(`DNAT rule ${name} needs an IPv4 translatedAddress.`)
    }
  } else {
    target = requiredText(fqdn, `${name} translatedFqdn`)
    const hostname = target.replace(TRAILING_DOT, '')
    if (!validHostname(hostname) || !DNS_SUFFIX.test(hostname)) {
      throw new Error(`DNAT rule ${name} needs a valid translatedFqdn.`)
    }
  }
  const port = requiredText(fields['translatedPort'], `${name} translatedPort`)
  if (!validPort(port)) {
    throw new Error(`DNAT rule ${name} needs a translatedPort from 1 to 65535.`)
  }
  return `${target}:${port}`
}

function normalizeRule(value: unknown, collectionType?: SimulatorRuleType): SimulatorRule {
  if (!record(value)) {
    throw new Error('Each firewall rule must be an object.')
  }
  const fields = properties(value)
  const name = requiredText(value['name'], 'Rule name')
  if (fields['ruleType'] !== undefined && parseRuleType(fields['ruleType']) === undefined) {
    throw new Error(`Rule ${name} has an unsupported ruleType.`)
  }
  const ruleType = parseRuleType(fields['ruleType']) ?? collectionType
  if (!ruleType) {
    throw new Error(`Rule ${name} has an unsupported or missing ruleType.`)
  }
  if (collectionType && ruleType !== collectionType) {
    throw new Error(`Rule ${name} does not match its collection type.`)
  }
  const sourceAddresses = strings(fields['sourceAddresses'], `${name} sourceAddresses`)
  const sourceIpGroups = strings(fields['sourceIpGroups'], `${name} sourceIpGroups`)
  const sourceSelectors = strings(
    fields['sourceKubeSelectorGroups'],
    `${name} sourceKubeSelectorGroups`,
  )
  const sourceLocations = strings(fields['sourceGeoLocations'], `${name} sourceGeoLocations`)
  if (
    sourceAddresses.length +
      sourceIpGroups.length +
      sourceSelectors.length +
      sourceLocations.length ===
    0
  ) {
    throw new Error(
      `Rule ${name} needs a source address, IP group, geographic location, or Kubernetes selector group.`,
    )
  }
  for (const field of [
    'destinationAddresses',
    'destinationIpGroups',
    'destinationPorts',
    'destinationFqdns',
    'destinationGeoLocations',
    'targetFqdns',
    'targetUrls',
    'fqdnTags',
    'webCategories',
  ]) {
    strings(fields[field], `${name} ${field}`)
  }
  if (ruleType === 'Application') {
    const protocols = array(fields['protocols'], `${name} protocols`)
    for (const protocol of protocols) {
      if (
        !record(protocol) ||
        !['Http', 'Https', 'Mssql'].includes(text(protocol['protocolType']) ?? '') ||
        typeof protocol['port'] !== 'number' ||
        !Number.isInteger(protocol['port']) ||
        protocol['port'] < 1 ||
        protocol['port'] > 65_535
      ) {
        throw new Error(`Rule ${name} needs valid application protocolType and port values.`)
      }
    }
    if (protocols.length === 0) {
      throw new Error(`Rule ${name} needs at least one application protocol.`)
    }
    if (
      !['targetFqdns', 'targetUrls', 'fqdnTags', 'webCategories', 'destinationAddresses'].some(
        (field) => strings(fields[field], field).length > 0,
      )
    ) {
      throw new Error(`Rule ${name} needs an application target.`)
    }
  } else {
    const protocols = strings(fields['ipProtocols'] ?? fields['protocols'], `${name} ipProtocols`)
    if (
      protocols.length === 0 ||
      protocols.some((protocol) => !['TCP', 'UDP', 'ICMP', 'ANY'].includes(protocol.toUpperCase()))
    ) {
      throw new Error(`Rule ${name} needs valid TCP, UDP, ICMP, or Any protocols.`)
    }
    if (strings(fields['destinationPorts'], `${name} destinationPorts`).length === 0) {
      throw new Error(`Rule ${name} needs destinationPorts.`)
    }
    if (
      ![
        'destinationAddresses',
        'destinationIpGroups',
        'destinationFqdns',
        'destinationGeoLocations',
      ].some((field) => strings(fields[field], field).length > 0)
    ) {
      throw new Error(`Rule ${name} needs a destination.`)
    }
    if (ruleType === 'DNAT') {
      translatedEndpoint(fields, name)
    }
  }
  return { name, properties: fields, ruleType }
}

function normalizeCollection(value: unknown): SimulatorRuleCollection | undefined {
  if (!record(value)) {
    throw new Error('Each rule collection must be an object.')
  }
  const fields = properties(value)
  const name = requiredText(value['name'], 'Rule collection name')
  const collectionPriority = priority(fields['priority'], `${name} priority`)
  const rawRules = array(fields['rules'], `${name} rules`)
  if (
    (fields['ruleType'] !== undefined && parseRuleType(fields['ruleType']) === undefined) ||
    (fields['ruleCollectionType'] !== undefined &&
      !['FirewallPolicyNatRuleCollection', 'FirewallPolicyFilterRuleCollection'].includes(
        text(fields['ruleCollectionType']) ?? '',
      ))
  ) {
    throw new Error(`Collection ${name} has an unsupported rule collection type.`)
  }
  const declaredType =
    parseRuleType(fields['ruleType']) ??
    (fields['ruleCollectionType'] === 'FirewallPolicyNatRuleCollection' ? 'DNAT' : undefined)
  if (rawRules.length === 0 && !declaredType) {
    return undefined
  }
  const rules = rawRules.map((rule) => normalizeRule(rule, declaredType))
  const ruleType = declaredType ?? rules[0]?.ruleType
  if (!ruleType || rules.some((rule) => rule.ruleType !== ruleType)) {
    throw new Error(`Collection ${name} must contain a single supported rule type.`)
  }
  const actionValue = record(fields['action']) ? fields['action']['type'] : fields['action']
  let action: SimulatorAction
  if (ruleType === 'DNAT' && (actionValue === 'Dnat' || actionValue === 'DNAT')) {
    action = 'DNAT'
  } else if (ruleType !== 'DNAT' && (actionValue === 'Allow' || actionValue === 'Deny')) {
    action = actionValue
  } else {
    throw new Error(`Collection ${name} has an invalid action for ${ruleType} rules.`)
  }
  return { action, name, priority: collectionPriority, rules, ruleType }
}

function collectionGroupId(policy: SimulatorPolicy, name: string): string {
  return `${policy.id}/ruleCollectionGroups/${name}`
}

function collectionGroupIdentity(policy: SimulatorPolicy, resource: FirewallJsonObject) {
  const label = `Policy ${policy.name} rule collection group`
  const qualifiedName = requiredText(resource['name'] ?? resource['id'], label).replace(
    TRAILING_SLASH,
    '',
  )
  const name = requiredText(lastName(qualifiedName), label)
  const id = collectionGroupId(policy, name)
  const policyId = properties(resource)['policyId']
  if (
    (resource['id'] !== undefined && key(requiredText(resource['id'], label)) !== key(id)) ||
    (policyId !== undefined && key(requiredText(policyId, label)) !== key(policy.id)) ||
    (qualifiedName.includes('/') &&
      key(qualifiedName) !== key(`${policy.name}/${name}`) &&
      key(qualifiedName) !== key(id))
  ) {
    throw new Error(`${label} ${name} has a conflicting ID, name or owning policy.`)
  }
  return { id, name }
}

function normalizeGroup(
  resource: FirewallJsonObject,
  policy: SimulatorPolicy,
): SimulatorRuleCollectionGroup {
  const fields = properties(resource)
  const { name } = collectionGroupIdentity(policy, resource)
  const collections: SimulatorRuleCollection[] = []
  const priorities = new Map<number, string>()
  for (const value of array(fields['ruleCollections'], `${name} ruleCollections`)) {
    const collection = normalizeCollection(value)
    if (collection) {
      const previous = priorities.get(collection.priority)
      if (previous !== undefined) {
        throw new Error(
          `Group ${name} has duplicate collection priority ${collection.priority} for ${previous} and ${collection.name}.`,
        )
      }
      priorities.set(collection.priority, collection.name)
      collections.push(collection)
    }
  }
  return { collections, name, priority: priority(fields['priority'], `${name} priority`) }
}

function policyReference(fields: FirewallJsonObject): string | undefined {
  const reference = fields['basePolicy']
  const alias = fields['basePolicyId']
  const baseId =
    reference === null || reference === undefined
      ? undefined
      : requiredText(record(reference) ? reference['id'] : reference, 'basePolicy ID')
  const aliasId =
    alias === null || alias === undefined ? undefined : requiredText(alias, 'basePolicyId')
  if (baseId !== undefined && aliasId !== undefined && key(baseId) !== key(aliasId)) {
    throw new Error('The basePolicy and basePolicyId references disagree.')
  }
  const id = baseId ?? aliasId
  if (id !== undefined && !POLICY_PATH.test(key(id))) {
    throw new Error('basePolicy must reference a firewall policy ID.')
  }
  return id
}

function selectedPolicyId(policies: SimulatorPolicy[], id?: string): string | undefined {
  if (id === undefined) {
    return undefined
  }
  const policy = policies.find((candidate) => key(candidate.id) === key(id))
  if (!policy) {
    throw new Error('selectedPolicyId must identify an imported firewall policy.')
  }
  return policy.id
}

function findPolicy(policies: SimulatorPolicy[], id: string): SimulatorPolicy | undefined {
  const exact = policies.find((policy) => key(policy.id) === key(id))
  if (exact || id.includes('/')) {
    return exact
  }
  const candidates = policies.filter(
    (policy) => !policy.id.startsWith('/') && key(policy.name) === key(lastName(id)),
  )
  return candidates.length === 1 ? candidates[0] : undefined
}

export function normalizeFirewallSnapshot(value: unknown): FirewallSnapshot {
  const imported: ImportedSnapshot = { resources: [] }
  collectResources(value, imported)
  const { resources } = imported
  const policies: SimulatorPolicy[] = []
  const ipGroups: SimulatorIpGroup[] = []
  const diagnostics: string[] = []
  const policyIds = new Set<string>()
  for (const { resource } of resources) {
    const kind = resourceKind(resource)
    const fields = properties(resource)
    if (kind === POLICY_TYPE) {
      const id = requiredText(resource['id'], 'Policy ID')
      if (policyIds.has(key(id))) {
        throw new Error(`Policy ${id} occurs more than once. Import one snapshot per resource.`)
      }
      policyIds.add(key(id))
      policies.push({
        basePolicyId: policyReference(fields),
        groups: [],
        groupsComplete: false,
        id,
        name: lastName(requiredText(resource['name'], 'Policy name')),
        settings: fields,
      })
    } else if (kind === IP_GROUP_TYPE) {
      const id = requiredText(resource['id'], 'IP group ID')
      if (ipGroups.some((group) => key(group.id) === key(id))) {
        throw new Error(`IP group ${id} occurs more than once.`)
      }
      ipGroups.push({
        addresses: strings(array(fields['ipAddresses'], `${id} ipAddresses`), `${id} ipAddresses`),
        id,
        name: lastName(text(resource['name']) ?? id),
      })
    }
  }
  if (policies.length === 0) {
    throw new Error(
      'No firewall policies found. Include each policy object along with its rule collection groups and IP groups.',
    )
  }
  for (const { resource, owner } of resources) {
    if (resourceKind(resource) !== GROUP_TYPE) {
      continue
    }
    const id = text(resource['id'])
    const name = text(resource['name']) ?? (id === undefined ? undefined : lastName(id))
    const match = GROUP_PATH.exec(id ?? name ?? '')
    const separatorIndex = key(id ?? '').indexOf(GROUP_ID_SEPARATOR)
    let ownerId = owner ?? text(resource['policyId'])
    if (ownerId === undefined && id !== undefined && separatorIndex !== -1) {
      ownerId = id.slice(0, separatorIndex)
    }
    if (ownerId === undefined && match?.[1] !== undefined) {
      ownerId = `Microsoft.Network/firewallPolicies/${match[1]}`
    }
    if (ownerId === undefined && name?.includes('/') === true) {
      ownerId = `Microsoft.Network/firewallPolicies/${name.slice(0, name.lastIndexOf('/'))}`
    }
    if (ownerId === undefined && policies.length === 1) {
      ownerId = policies[0]?.id
    }
    const policy = ownerId === undefined ? undefined : findPolicy(policies, ownerId)
    if (!policy) {
      throw new Error(
        `Cannot associate collection group ${name ?? '(unnamed)'} with an imported policy. Include its full ID or policyId.`,
      )
    }
    const group = normalizeGroup(resource, policy)
    if (
      policy.groups.some(
        (existing) =>
          key(existing.name) === key(group.name) || existing.priority === group.priority,
      )
    ) {
      throw new Error(
        `Policy ${policy.name} has a duplicate group name or priority (${group.name}).`,
      )
    }
    policy.groups.push(group)
  }
  for (const policy of policies) {
    const referencedGroups = policy.settings['ruleCollectionGroups'] ?? policy.settings['groups']
    if (referencedGroups !== undefined && referencedGroups !== null) {
      const references = array(referencedGroups, `${policy.name} ruleCollectionGroups`).map(
        (group) => {
          if (
            !record(group) ||
            (group['id'] === undefined && !Array.isArray(properties(group)['ruleCollections']))
          ) {
            throw new Error(
              `Policy ${policy.name} contains an invalid rule collection group reference.`,
            )
          }
          return { id: collectionGroupIdentity(policy, group).id }
        },
      )
      const declared = new Set(references.map((group) => key(group.id)))
      if (declared.size !== references.length) {
        throw new Error(`Policy ${policy.name} has duplicate rule collection group references.`)
      }
      policy.groupsComplete =
        declared.size === policy.groups.length &&
        policy.groups.every((group) => declared.has(key(collectionGroupId(policy, group.name))))
      // Preserve the declared set independently of loaded definitions, even for partial exports.
      policy.settings = { ...policy.settings, ruleCollectionGroups: references }
    }
    if (!policy.groupsComplete) {
      diagnostics.push(
        `Policy ${policy.name}: collection groups are missing or their completeness cannot be established. Include the complete collection group list.`,
      )
    }
  }
  return {
    diagnostics,
    ipGroups,
    policies,
    selectedPolicyId: selectedPolicyId(policies, imported.selectedPolicyId),
  }
}

export function parseFirewallDocuments(input: string): unknown[] {
  const source = input.trim().replace(BOM, '')
  if (!source) {
    throw new Error('Paste or upload Azure resource JSON first.')
  }
  const documents: unknown[] = []
  let depth = 0
  let start = 0
  let quoted = false
  let escaped = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (depth === 0) {
      if (char?.trim() === '') {
        continue
      }
      if (char !== '{' && char !== '[') {
        throw new Error(
          'Expected JSON objects or arrays. Paste Azure CLI JSON output, an ARM resource export, or a simulator snapshot.',
        )
      }
      start = index
    }
    if (quoted) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        quoted = false
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === '{' || char === '[') {
      depth += 1
    } else if (char === '}' || char === ']') {
      depth -= 1
      if (depth === 0) {
        try {
          const document: unknown = JSON.parse(source.slice(start, index + 1))
          documents.push(document)
        } catch {
          throw new Error('Invalid JSON. Export with --output json and include complete objects.')
        }
      }
    }
  }
  if (depth !== 0 || quoted || documents.length === 0) {
    throw new Error(
      'Incomplete JSON. Include the complete policy, rule collection group, and IP group objects.',
    )
  }
  return documents
}

export function parseFirewallSnapshot(input: string): FirewallSnapshot {
  return normalizeFirewallSnapshot(parseFirewallDocuments(input))
}

export function buildFirewallProcessingPlan(
  snapshot: FirewallSnapshot,
  policyId: string,
): FirewallProcessingPlan {
  const warnings: string[] = []
  const incompleteReasons: string[] = []
  const policyChain: SimulatorPolicy[] = []
  const visited = new Set<string>()
  function incomplete(reason: string): void {
    incompleteReasons.push(reason)
    warnings.push(reason)
  }
  let current = findPolicy(snapshot.policies, policyId)
  if (!current) {
    throw new Error('Select an imported firewall policy.')
  }
  while (current) {
    if (visited.has(key(current.id))) {
      incomplete('The base-policy chain contains a cycle. Processing order cannot be established.')
      break
    }
    visited.add(key(current.id))
    policyChain.unshift(current)
    if (!current.groupsComplete) {
      incomplete(
        `Collection groups for ${current.name} are incomplete. Import the policy's complete group references and all of its rule collection groups. Get export command collects these and referenced IP groups together.`,
      )
    }
    if (current.basePolicyId === undefined) {
      break
    }
    const baseId = current.basePolicyId
    current = findPolicy(snapshot.policies, baseId)
    if (!current) {
      incomplete(`Base policy ${baseId} is missing. Import it and its collection groups.`)
    }
  }
  if (policyChain.length > 2) {
    incomplete(
      'This policy chain nests base policies. Azure rejects a base policy that inherits from another policy; use a base policy and direct children.',
    )
  }
  const collections: ProcessingCollection[] = []
  for (const ruleType of RULE_TYPES) {
    for (const policy of policyChain) {
      const inherited = key(policy.id) !== key(policyId)
      const ordered = policy.groups
        .toSorted((left, right) => left.priority - right.priority)
        .flatMap((group) =>
          group.collections
            .filter((item) => item.ruleType === ruleType)
            .toSorted((left, right) => left.priority - right.priority)
            .map((collection) => ({ collection, group })),
        )
      for (const { collection, group } of ordered) {
        if (inherited && ruleType === 'DNAT') {
          warnings.push(
            `DNAT collection ${collection.name} in ${policy.name} is not inherited by a child policy.`,
          )
          continue
        }
        collections.push({
          ...collection,
          groupName: group.name,
          groupPriority: group.priority,
          id: `${policy.id}/ruleCollectionGroups/${group.name}/ruleCollections/${collection.name}`,
          inherited,
          policyId: policy.id,
          policyName: policy.name,
          reason: `${ruleType} pass; ${inherited ? 'inherited policy before child policies' : 'selected policy'}; group priority ${group.priority}, then collection priority ${collection.priority}. Rules run top to bottom.`,
        })
      }
    }
  }
  const loadedIpGroups = new Set(snapshot.ipGroups.map((group) => key(group.id)))
  const missingIpGroups = new Map<string, string>()
  for (const rule of collections.flatMap((collection) => collection.rules)) {
    for (const field of ['sourceIpGroups', 'destinationIpGroups']) {
      for (const id of strings(rule.properties[field], field)) {
        if (!loadedIpGroups.has(key(id))) {
          missingIpGroups.set(key(id), id)
        }
      }
    }
  }
  return {
    collections,
    complete: incompleteReasons.length === 0,
    incompleteReasons,
    missingIpGroupIds: [...missingIpGroups.values()],
    policyChain,
    warnings,
  }
}

function ipv4(value: string): number | undefined {
  const parts = value.split('.')
  if (parts.length !== 4 || parts.some((part) => !IPV4_PART.test(part) || Number(part) > 255)) {
    return undefined
  }
  return parts.reduce((address, part) => address * 256 + Number(part), 0)
}

export type FirewallRange = readonly [number, number]

export function addressRange(pattern: string): FirewallRange | undefined {
  if (pattern === '*') {
    return [0, 2 ** 32 - 1]
  }
  const direct = ipv4(pattern)
  if (direct !== undefined) {
    return [direct, direct]
  }
  const slash = pattern.indexOf('/')
  if (slash !== -1) {
    const network = ipv4(pattern.slice(0, slash))
    const prefixText = pattern.slice(slash + 1)
    const prefix = Number(prefixText)
    if (network === undefined || !CIDR_PREFIX.test(prefixText) || prefix < 0 || prefix > 32) {
      return undefined
    }
    const size = 2 ** (32 - prefix)
    const first = Math.floor(network / size) * size
    return [first, first + size - 1]
  }
  const dash = pattern.indexOf('-')
  if (dash !== -1) {
    const first = ipv4(pattern.slice(0, dash))
    const last = ipv4(pattern.slice(dash + 1))
    return first === undefined || last === undefined || first > last ? undefined : [first, last]
  }
  return undefined
}

export function addressMatches(pattern: string, address: string): boolean | undefined {
  const target = ipv4(address)
  const range = addressRange(pattern)
  return target === undefined || !range ? undefined : target >= range[0] && target <= range[1]
}

function anyMatch(values: (boolean | undefined)[]): boolean | undefined {
  if (values.includes(true)) {
    return true
  }
  return values.includes(undefined) ? undefined : false
}

// These public Azure service tags exclude RFC 1918 ranges. Other tags can include private networks.
export const PUBLIC_SERVICE_TAG = /^(?:azurecloud|azuremonitor|storage|sql)(?:\.[a-z][a-z0-9]*)?$/iu
export const SERVICE_TAG_NAME = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)?$/iu
export const privateNetworks = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']

// A dotted tag can also identify a service role, such as AzureFrontDoor.Backend.
// https://learn.microsoft.com/en-us/azure/virtual-network/service-tags-overview#available-service-tags
const regionalServices = new Set([
  'agentfabric',
  'apimanagement',
  'appservice',
  'azurecloud',
  'azureconnectors',
  'azurecontainerregistry',
  'azurecosmosdb',
  'azuredevops',
  'azureiothub',
  'azurekeyvault',
  'azurewebpubsub',
  'batchnodemanagement',
  'datafactory',
  'dynamics365formarketingemail',
  'eventhub',
  'hdinsight',
  'm365managementactivityapi',
  'm365managementactivityapiwebhook',
  'powerbi',
  'powerplatforminfra',
  'powerplatformplex',
  'servicebus',
  'sql',
  'storage',
  'storagemover',
  'systemserviceazurespringappsresourceprovider',
])

export function globalServiceTag(target: string): string {
  const prefix = 'serviceTag:'
  const dot = target.indexOf('.')
  if (
    target.startsWith(prefix) &&
    dot > 0 &&
    regionalServices.has(target.slice(prefix.length, dot))
  ) {
    return target.slice(0, dot)
  }
  return target
}

// Target names identify the same predicate within a snapshot, even without the live membership list.
export function namedRuleTargets(rule: SimulatorRule): string[] {
  const values = (field: string) => strings(rule.properties[field], field)
  const addresses = values('destinationAddresses')
  if (values('destinationIpGroups').length > 0 || values('destinationGeoLocations').length > 0) {
    return []
  }
  if (rule.ruleType === 'Application') {
    if (
      addresses.length > 0 ||
      values('targetFqdns').some((host) => fqdnMatches(host, 'test.example') === undefined)
    ) {
      return []
    }
    return [
      ...values('fqdnTags').map((tag) => `fqdnTag:${tag.toLowerCase()}`),
      ...values('webCategories').map((category) => `category:${category.toLowerCase()}`),
      ...values('targetUrls').map((url) => `url:${url}`),
    ]
  }
  const tags = addresses.filter((address) => addressRange(address) === undefined)
  if (tags.some((tag) => !SERVICE_TAG_NAME.test(tag))) {
    return []
  }
  return [
    ...tags.map((tag) => `serviceTag:${tag.toLowerCase()}`),
    ...values('destinationFqdns').map(
      (host) => `dns:${host.toLowerCase().replace(TRAILING_DOT, '')}`,
    ),
  ]
}

type AddressSide = 'source' | 'destination'

interface AddressField {
  ranges: FirewallRange[]
  unresolved: string[]
}

function addressField(
  rule: SimulatorRule,
  field: AddressSide,
  ipGroups: SimulatorIpGroup[],
  parse: typeof addressRange = addressRange,
): MatchResult | AddressField {
  const patterns = strings(rule.properties[`${field}Addresses`], field)
  const groupIds = strings(rule.properties[`${field}IpGroups`], field)
  const missingGroups: string[] = []
  for (const id of groupIds) {
    const group = ipGroups.find((candidate) => key(candidate.id) === key(id))
    if (!group) {
      missingGroups.push(lastName(id))
    } else if (group.addresses.length === 0) {
      return {
        reason: `Referenced ${field} IP group ${group.name} is empty; Azure skips the rule.`,
        status: 'skipped',
      }
    } else {
      patterns.push(...group.addresses)
    }
  }
  if (missingGroups.length > 0) {
    return {
      reason: `${field === 'source' ? 'Source' : 'Destination'} IP group${missingGroups.length === 1 ? '' : 's'} ${missingGroups.join(', ')} ${missingGroups.length === 1 ? 'is' : 'are'} missing. Import the referenced IP groups to evaluate this rule.`,
      status: 'unknown',
    }
  }
  if (
    field === 'source' &&
    strings(rule.properties['sourceKubeSelectorGroups'], 'sourceKubeSelectorGroups').length > 0
  ) {
    return {
      status: 'unknown',
      reason: 'Kubernetes selector membership is not available for source matching.',
    }
  }
  if (strings(rule.properties[`${field}GeoLocations`], `${field}GeoLocations`).length > 0) {
    return { status: 'unknown', reason: `Geolocation data is not available for ${field} matching.` }
  }
  const ranges: FirewallRange[] = []
  const unresolved: string[] = []
  for (const pattern of patterns) {
    const range = parse(pattern)
    if (range) {
      ranges.push(range)
    } else {
      unresolved.push(pattern)
    }
  }
  return { ranges, unresolved }
}

function addressMatch(
  scope: AddressField | MatchResult,
  field: AddressSide,
  address: string,
): MatchResult {
  if ('status' in scope) {
    return scope
  }
  const target = ipv4(address)
  const match =
    target !== undefined && scope.ranges.some(([low, high]) => target >= low && target <= high)
  const excludedTags: string[] = []
  const unknownPatterns: string[] = []
  for (const pattern of scope.unresolved) {
    if (
      field === 'destination' &&
      PUBLIC_SERVICE_TAG.test(pattern) &&
      privateNetworks.some((range) => addressMatches(range, address) === true)
    ) {
      excludedTags.push(pattern)
    } else {
      unknownPatterns.push(pattern)
    }
  }
  if (!match && unknownPatterns.length > 0) {
    const tag = unknownPatterns.length === 1 ? unknownPatterns[0] : undefined
    if (tag !== undefined && SERVICE_TAG_NAME.test(tag)) {
      return {
        status: 'unknown',
        reason: `The export does not include service tag ${tag} ranges for ${address}.`,
        condition: `${tag} includes ${address}`,
      }
    }
    return {
      reason: `${field === 'source' ? 'Source' : 'Destination'} service tag or address cannot be resolved: ${unknownPatterns.join(', ')}.`,
      status: 'unknown',
    }
  }
  if (!match && excludedTags.length > 0) {
    return {
      status: 'no-match',
      reason: `Private destination ${address} is outside the public service tag ranges for ${excludedTags.join(', ')}.`,
    }
  }
  return {
    reason: `${field === 'source' ? 'Source' : 'Destination'} address ${match ? 'matches' : 'does not match'}.`,
    status: match ? 'match' : 'no-match',
  }
}

export function portRange(pattern: string): FirewallRange | undefined {
  if (pattern === '*') {
    return [1, 65_535]
  }
  const match = PORT_RANGE.exec(pattern)
  if (!match) {
    return undefined
  }
  const low = Number(match[1])
  const high = Number(match[2] ?? match[1])
  if (low < 1 || high > 65_535 || low > high) {
    return undefined
  }
  return [low, high]
}

function portMatches(pattern: string, target: string): boolean | undefined {
  const range = portRange(pattern)
  const port = Number(target)
  return !range || !Number.isInteger(port) || port < 1 || port > 65_535
    ? undefined
    : port >= range[0] && port <= range[1]
}

export function fqdnMatches(pattern: string, host: string): boolean | undefined {
  const normalizedPattern = pattern.toLowerCase().replace(TRAILING_DOT, '')
  const normalizedHost = host.toLowerCase().replace(TRAILING_DOT, '')
  const wildcard = normalizedPattern.startsWith('*')
  // Replace only the supported leading wildcard before checking the DNS labels.
  const hostname = wildcard ? `x${normalizedPattern.slice(1)}` : normalizedPattern
  if (!validHostname(normalizedHost) || !validHostname(hostname)) {
    return undefined
  }
  return wildcard
    ? normalizedHost.endsWith(normalizedPattern.slice(1))
    : normalizedPattern === normalizedHost
}

function matchStatus(value: boolean | undefined): MatchResult['status'] {
  if (value === undefined) {
    return 'unknown'
  }
  return value ? 'match' : 'no-match'
}

function conjunction(
  results: NonNullable<SimulationTraceEntry['checks']>,
  matchReason = 'All configured source, destination, protocol, and port conditions match.',
): MatchResult {
  const skipped = results.find((result) => result.status === 'skipped')
  const mismatch = results.find((result) => result.status === 'no-match')
  const unknown = results.find((result) => result.status === 'unknown')
  const result = skipped ??
    mismatch ??
    unknown ?? {
      reason: matchReason,
      status: 'match' as const,
    }
  return { status: result.status, reason: result.reason, checks: results }
}

type RuleMatcher = (source: MatchResult, destination: MatchResult) => MatchResult

function networkMatcher(rule: SimulatorRule, traffic: SimulatorTraffic): RuleMatcher {
  const fields = rule.properties
  const protocols = new Set(
    strings(fields['ipProtocols'] ?? fields['protocols'], 'ipProtocols').map((protocol) =>
      protocol.toUpperCase(),
    ),
  )
  const ports = strings(fields['destinationPorts'], 'destinationPorts')
  const anyProtocol = protocols.has('ANY')
  const portRestricted = ports.some((port) => port !== '*')
  const protocolMatches =
    protocols.has(traffic.protocol) ||
    (anyProtocol && (!portRestricted || traffic.protocol === 'TCP' || traffic.protocol === 'UDP'))
  const fqdnTargets = strings(fields['destinationFqdns'], 'destinationFqdns')
  const port =
    traffic.protocol === 'ICMP'
      ? true
      : anyMatch(ports.map((pattern) => portMatches(pattern, traffic.destinationPort)))
  const portReason =
    port === true ? 'Destination port matches.' : 'Destination port does not match.'
  const checks: NonNullable<MatchResult['checks']> = [
    {
      field: 'Protocol',
      reason: protocolMatches ? 'IP protocol matches.' : 'IP protocol does not match.',
      status: protocolMatches ? 'match' : 'no-match',
    },
    {
      field: 'Port',
      reason: port === undefined ? 'Destination port could not be evaluated.' : portReason,
      status: matchStatus(port),
    },
  ]
  return (source, destination) => {
    const target: MatchResult =
      fqdnTargets.length > 0 && destination.status !== 'match'
        ? {
            reason:
              'Network FQDN rules depend on the firewall DNS cache. A supplied hostname does not establish the destination IP mapping.',
            status: 'unknown',
          }
        : destination
    return conjunction([
      { field: 'Source', ...source },
      { field: 'Destination', ...target },
      ...checks,
    ])
  }
}

function applicationMatcher(rule: SimulatorRule, traffic: SimulatorTraffic): RuleMatcher {
  if (traffic.direction === 'inbound') {
    return () => ({
      reason: 'Application rules are not applied to inbound connections.',
      status: 'skipped',
    })
  }
  if (traffic.protocol !== 'TCP' || traffic.applicationProtocol === 'None') {
    return () => ({
      reason: 'Application rules require TCP with HTTP, HTTPS, or MSSQL.',
      status: 'skipped',
    })
  }
  const fields = rule.properties
  const protocol = array(fields['protocols'], 'protocols').some(
    (entry) =>
      record(entry) &&
      entry['protocolType'] === traffic.applicationProtocol &&
      entry['port'] === Number(traffic.destinationPort),
  )
  const fqdns = strings(fields['targetFqdns'], 'targetFqdns')
  const destinationAddresses = strings(fields['destinationAddresses'], 'destinationAddresses')
  const destinationReason =
    'Application destination addresses require the firewall DNS-resolved target. That runtime mapping is not available.'
  let target = anyMatch(fqdns.map((pattern) => fqdnMatches(pattern, traffic.targetFqdn)))
  let targetReason = 'Application hostname does not match.'
  const tags = strings(fields['fqdnTags'], 'fqdnTags')
  const webFilters = ['targetUrls', 'webCategories'].some(
    (field) => strings(fields[field], field).length > 0,
  )
  const dynamicTargets = webFilters || tags.length > 0
  const tagOnly =
    tags.length === 1 && !webFilters && fqdns.length === 0 && destinationAddresses.length === 0
  if ((dynamicTargets || destinationAddresses.length > 0) && target !== true) {
    target = undefined
    if (destinationAddresses.length > 0) {
      targetReason = destinationReason
    } else if (tagOnly) {
      targetReason = `The export does not include the current host list for FQDN tag ${tags[0]}.`
    } else {
      targetReason =
        'URL filtering, FQDN tags, and web categories require live classification or TLS inspection data.'
    }
  }
  if (target === undefined && !dynamicTargets && destinationAddresses.length === 0) {
    targetReason =
      traffic.targetFqdn.trim() === ''
        ? 'Supply the HTTP Host, HTTPS SNI, or MSSQL target FQDN to evaluate this rule.'
        : 'The application hostname or configured FQDN pattern is unsupported.'
  }
  const checks: NonNullable<MatchResult['checks']> = [
    {
      field: 'Application',
      reason: protocol
        ? 'Application protocol and port match.'
        : 'Application protocol or destination port does not match.',
      status: protocol ? 'match' : 'no-match',
    },
    {
      field: 'Host',
      condition: tagOnly ? `${tags[0]} includes ${traffic.targetFqdn}` : undefined,
      reason: target === true ? 'Application hostname matches.' : targetReason,
      status: matchStatus(target),
    },
    {
      field: 'Destination',
      reason:
        destinationAddresses.length > 0 ? destinationReason : 'No destination address restriction.',
      status: destinationAddresses.length > 0 ? 'unknown' : 'match',
    },
  ]
  return (source) =>
    conjunction(
      [{ field: 'Source', ...source }, ...checks],
      `The source, ${traffic.applicationProtocol.toUpperCase()} on port ${traffic.destinationPort} and host ${traffic.targetFqdn} match.`,
    )
}

function settingsWarnings(plan: FirewallProcessingPlan): string[] {
  const warnings = [
    ...plan.warnings,
    'This evaluates new connections. Existing TCP/UDP return traffic depends on firewall connection state.',
  ]
  for (const policy of plan.policyChain) {
    const settings = policy.settings
    const threatIntel = text(settings['threatIntelMode'])
    if (threatIntel !== undefined && threatIntel !== 'Off') {
      warnings.push(
        `${policy.name}: threat intelligence ${threatIntel} runs before configured rules; live threat feeds and allowlists are not evaluated.`,
      )
    }
    const intrusionDetection = settings['intrusionDetection']
    if (
      record(intrusionDetection) &&
      text(intrusionDetection['mode']) !== undefined &&
      intrusionDetection['mode'] !== 'Off'
    ) {
      warnings.push(
        `${policy.name}: IDPS ${text(intrusionDetection['mode'])}; Alert inspects in parallel, Deny can drop traffic after a rule match. Signature inspection is not simulated.`,
      )
    }
    if (
      record(settings['transportSecurity']) ||
      plan.collections.some(
        (collection) =>
          collection.policyId === policy.id &&
          collection.rules.some(
            (rule) =>
              rule.properties['terminateTLS'] === true || rule.properties['terminateTls'] === true,
          ),
      )
    ) {
      warnings.push(`${policy.name}: TLS inspection and certificate validation are not simulated.`)
    }
  }
  return warnings
}

export function validateFirewallTraffic(traffic: SimulatorTraffic): FirewallTrafficErrors {
  const errors: FirewallTrafficErrors = {}
  if (ipv4(traffic.sourceIp) === undefined) {
    errors.sourceIp =
      'Enter a valid IPv4 source address, for example 10.20.0.10. Ranges are not supported as connection inputs.'
  }
  if (ipv4(traffic.destinationIp) === undefined) {
    errors.destinationIp = 'Enter a valid IPv4 destination address, for example 10.30.0.4.'
  }
  if (traffic.protocol !== 'ICMP' && !validPort(traffic.destinationPort)) {
    errors.destinationPort = 'Enter a destination port from 1 to 65535.'
  }
  if (traffic.protocol === 'TCP' && traffic.applicationProtocol !== 'None') {
    if (traffic.targetFqdn.trim() === '') {
      errors.targetFqdn = 'Enter the HTTP Host, HTTPS SNI, or MSSQL target FQDN.'
    } else if (!validHostname(traffic.targetFqdn.replace(TRAILING_DOT, ''))) {
      errors.targetFqdn = 'Enter a valid hostname, for example app.example.com.'
    }
  }
  return errors
}

export function verifyFirewallOutcome(
  verdict: FirewallSimulationResult['verdict'],
  expected: SimulatorExpectation,
  cause?: FirewallSimulationResult['cause'],
): '' | 'Unverified' | 'Conditional' | 'Pass' | 'Fail' {
  if (expected === 'Any') {
    return ''
  }
  if (verdict === 'Indeterminate') {
    return cause === 'infrastructure' ? 'Conditional' : 'Unverified'
  }
  return verdict === expected || (expected === 'Allow' && verdict === 'DNAT') ? 'Pass' : 'Fail'
}

const unrestricted: MatchResult = { status: 'match', reason: 'No address restriction.' }

function matchRule(rule: SimulatorRule, traffic: SimulatorTraffic, groups: SimulatorIpGroup[]) {
  const source = addressMatch(addressField(rule, 'source', groups), 'source', traffic.sourceIp)
  if (rule.ruleType === 'Application') {
    return applicationMatcher(rule, traffic)(source, unrestricted)
  }
  const destination = addressMatch(
    addressField(rule, 'destination', groups),
    'destination',
    traffic.destinationIp,
  )
  return networkMatcher(rule, traffic)(source, destination)
}

function canMatch(result: MatchResult) {
  return result.status === 'match' || result.status === 'unknown'
}

interface PreparedTraffic {
  scopes: Record<AddressSide, AddressField[]>
  evaluate: (pair: Pick<SimulatorTraffic, 'sourceIp' | 'destinationIp'>) => FirewallSimulationResult
}

// The protocol, port and host stay fixed for all address pairs in a group test.
export function prepareFirewallTraffic(
  snapshot: FirewallSnapshot,
  plan: FirewallProcessingPlan,
  traffic: SimulatorTraffic,
  intersect: (field: AddressSide, ranges: FirewallRange[]) => FirewallRange[],
): PreparedTraffic {
  const scopes: PreparedTraffic['scopes'] = { source: [], destination: [] }
  const parsed = new Map<string, FirewallRange | undefined>()
  function parse(pattern: string) {
    if (!parsed.has(pattern)) {
      parsed.set(pattern, addressRange(pattern))
    }
    return parsed.get(pattern)
  }
  function selectedScope(rule: SimulatorRule, field: AddressSide): AddressField | MatchResult {
    const scope = addressField(rule, field, snapshot.ipGroups, parse)
    if ('status' in scope) {
      return scope
    }
    scope.ranges = intersect(field, scope.ranges)
    return scope.ranges.length > 0 || scope.unresolved.length > 0
      ? scope
      : { status: 'no-match', reason: 'Outside the selected addresses.' }
  }
  function prepareSide(scope: AddressField | MatchResult, field: AddressSide) {
    if ('status' in scope) {
      return () => scope
    }
    scopes[field].push(scope)
    const matches = new Map<string, MatchResult>()
    return (address: string) => {
      const previous = matches.get(address)
      if (previous) {
        return previous
      }
      const result = addressMatch(scope, field, address)
      matches.set(address, result)
      return result
    }
  }
  const matchers = new Map<SimulatorRule, (pair: SimulatorTraffic) => MatchResult | undefined>()
  for (const collection of plan.collections) {
    for (const rule of collection.rules) {
      const application = rule.ruleType === 'Application'
      const match = application ? applicationMatcher(rule, traffic) : networkMatcher(rule, traffic)
      if (!canMatch(match(unrestricted, unrestricted))) {
        continue
      }
      const fromScope = selectedScope(rule, 'source')
      const toScope = application ? unrestricted : selectedScope(rule, 'destination')
      // A network FQDN can still match when its explicit IP ranges are disjoint.
      const possible = match(
        'status' in fromScope ? fromScope : unrestricted,
        'status' in toScope ? toScope : unrestricted,
      )
      if (!canMatch(possible)) {
        continue
      }
      const source = prepareSide(fromScope, 'source')
      const destination = prepareSide(toScope, 'destination')
      matchers.set(rule, (pair) => {
        const from = source(pair.sourceIp)
        const result = canMatch(from) ? match(from, destination(pair.destinationIp)) : from
        return canMatch(result) ? result : undefined
      })
    }
  }
  return {
    scopes,
    evaluate: ({ sourceIp, destinationIp }) => {
      const pair = { ...traffic, sourceIp, destinationIp }
      return evaluateFirewallTraffic(plan, pair, (rule) => matchers.get(rule)?.(pair))
    },
  }
}

function onlyUnknownTarget(checks: MatchResult['checks']) {
  const unknown = checks?.filter((check) => check.status === 'unknown')
  const target = unknown?.length === 1 ? unknown[0] : undefined
  return target?.field === 'Destination' || target?.field === 'Host' ? target : undefined
}

// Keep hypothetical matches out of the trace. Evaluation still stops at the first match.
export function laterMatch(
  collections: ProcessingCollection[],
  evaluation: FirewallSimulationResult,
  traffic: SimulatorTraffic,
  groups: SimulatorIpGroup[],
  expected: SimulatorExpectation,
): FirewallSimulationResult['laterMatch'] {
  const last = evaluation.trace.at(-1)
  if (evaluation.verdict === 'Indeterminate' || last?.status !== 'match') {
    return undefined
  }
  const opposite = evaluation.verdict === 'Deny' ? 'Allow' : 'Deny'
  const failed = verifyFirewallOutcome(evaluation.verdict, expected) === 'Fail'
  const target = failed ? expected : opposite
  const index = collections.findIndex((collection) => collection.id === last.collectionId)
  if (index === -1) {
    return undefined
  }
  let possible: FirewallSimulationResult['laterMatch']
  for (const collection of collections.slice(index + 1)) {
    if (verifyFirewallOutcome(collection.action, target) !== 'Pass') {
      continue
    }
    for (const [ruleIndex, rule] of collection.rules.entries()) {
      const { status, checks } = matchRule(rule, traffic, groups)
      if (status === 'match') {
        return { collectionId: collection.id, ruleName: rule.name, ruleIndex }
      }
      if (!failed || possible || status !== 'unknown') {
        continue
      }
      const targetCheck = onlyUnknownTarget(checks)
      if (targetCheck) {
        possible = {
          collectionId: collection.id,
          ruleName: rule.name,
          ruleIndex,
          unresolved: targetCheck,
        }
      }
    }
  }
  return possible
}

function remainingMatch(
  rule: SimulatorRule,
  result: MatchResult,
  missedTargets: Set<string>,
): MatchResult {
  if (
    result.status !== 'unknown' ||
    result.checks?.some(
      (check) =>
        check.status === 'unknown' && (check.field === 'Destination' || check.field === 'Host'),
    ) !== true
  ) {
    return result
  }
  const targets = namedRuleTargets(rule)
  // Later rules run only on the path where every earlier candidate missed this connection.
  if (
    targets.length > 0 &&
    targets.every(
      (target) => missedTargets.has(target) || missedTargets.has(globalServiceTag(target)),
    )
  ) {
    const regional = targets.some((target) => !missedTargets.has(target))
    return {
      status: 'skipped',
      reason: regional
        ? 'An earlier rule covers the global service tag. It also covers this region.'
        : 'If the target matched, an earlier rule would already have decided this connection.',
    }
  }
  if (onlyUnknownTarget(result.checks)) {
    for (const target of targets) {
      missedTargets.add(target)
    }
  }
  return result
}

export function simulateFirewallTraffic(
  snapshot: FirewallSnapshot,
  plan: FirewallProcessingPlan,
  traffic: SimulatorTraffic,
): FirewallSimulationResult {
  return evaluateFirewallTraffic(plan, traffic, (rule) =>
    matchRule(rule, traffic, snapshot.ipGroups),
  )
}

function evaluateFirewallTraffic(
  plan: FirewallProcessingPlan,
  traffic: SimulatorTraffic,
  match: (rule: SimulatorRule) => MatchResult | undefined,
): FirewallSimulationResult {
  const errors = validateFirewallTraffic(traffic)
  const error =
    errors.sourceIp ?? errors.destinationIp ?? errors.destinationPort ?? errors.targetFqdn
  if (error !== undefined) {
    throw new Error(error)
  }
  const trace: SimulationTraceEntry[] = []
  const warnings = settingsWarnings(plan)
  const possible: { verdict: SimulatorAction; translation?: string }[] = []
  const missedTargets = new Set<string>()
  let firstUnresolvedReason: string | undefined
  for (const collection of plan.collections) {
    for (const [ruleIndex, rule] of collection.rules.entries()) {
      const candidate = match(rule)
      if (!candidate) {
        continue
      }
      const result = remainingMatch(rule, candidate, missedTargets)
      trace.push({ collectionId: collection.id, ruleName: rule.name, ruleIndex, ...result })
      if (!canMatch(result)) {
        continue
      }
      const translation =
        collection.action === 'DNAT' ? translatedEndpoint(rule.properties, rule.name) : undefined
      if (result.status === 'unknown') {
        possible.push({ verdict: collection.action, translation })
        firstUnresolvedReason ??= `${collection.name} / ${rule.name}: ${result.reason}`
        continue
      }
      if (!plan.complete) {
        return {
          cause: 'incomplete-policy',
          summary: plan.incompleteReasons[0] ?? 'The policy configuration is incomplete.',
          trace,
          verdict: 'Indeterminate',
          warnings,
        }
      }
      if (firstUnresolvedReason !== undefined) {
        const agreed = possible.every(
          (item) => item.verdict === collection.action && item.translation === translation,
        )
        return {
          cause: 'unresolved-rule',
          summary: `${firstUnresolvedReason} Otherwise ${collection.name} / ${rule.name} matches (${collection.action}).`,
          trace,
          verdict: agreed ? collection.action : 'Indeterminate',
          translation: agreed ? translation : undefined,
          warnings,
        }
      }
      return {
        cause: 'rule-match',
        summary: `${collection.name} / ${rule.name} (${collection.policyName}${collection.inherited ? ', inherited' : ''}) is the first matching rule. Configured-rule processing stops here.`,
        trace,
        translation,
        verdict: collection.action,
        warnings,
      }
    }
  }
  const infrastructure =
    traffic.direction === 'outbound' &&
    traffic.protocol === 'TCP' &&
    traffic.applicationProtocol !== 'None'
  if (infrastructure) {
    warnings.push(
      'The built-in infrastructure collection runs after application rules. Its platform-specific FQDNs are not included in policy exports, so its outcome is unknown.',
    )
  }
  let cause: FirewallSimulationResult['cause']
  let summary: string
  if (!plan.complete) {
    cause = 'incomplete-policy'
    summary = plan.incompleteReasons[0] ?? 'The policy configuration is incomplete.'
  } else if (firstUnresolvedReason !== undefined) {
    cause = 'unresolved-rule'
    summary = firstUnresolvedReason
  } else if (infrastructure) {
    cause = 'infrastructure'
    summary =
      "No configured rule matches. Azure's built-in infrastructure collection may still allow platform FQDNs; otherwise default deny applies."
  } else {
    cause = 'default-deny'
    summary = 'No configured rule matches. Azure Firewall denies the new connection by default.'
    if (
      traffic.direction === 'outbound' &&
      traffic.protocol === 'TCP' &&
      traffic.applicationProtocol === 'None' &&
      plan.collections.some((collection) => collection.ruleType === 'Application')
    ) {
      summary +=
        ' Application rules were not evaluated because Application protocol is None. For HTTP, HTTPS or MSSQL traffic, choose it and enter the host.'
    }
  }
  const denied =
    cause === 'default-deny' ||
    (cause === 'unresolved-rule' &&
      !infrastructure &&
      possible.every((item) => item.verdict === 'Deny'))
  return {
    cause,
    summary,
    trace,
    verdict: denied ? 'Deny' : 'Indeterminate',
    warnings,
  }
}

export function exportFirewallSnapshot(snapshot: FirewallSnapshot): FirewallExport {
  const resources: FirewallJsonObject[] = []
  for (const policy of snapshot.policies) {
    const settings = Object.fromEntries(
      Object.entries(policy.settings).filter(
        ([field]) =>
          ![
            'id',
            'name',
            'type',
            'properties',
            'resources',
            'groups',
            'basePolicyId',
            'selectedPolicyId',
          ].includes(field),
      ),
    )
    resources.push({
      id: policy.id,
      name: policy.name,
      type: 'Microsoft.Network/firewallPolicies',
      properties: {
        ...settings,
        basePolicy: policy.basePolicyId === undefined ? undefined : { id: policy.basePolicyId },
      },
    })
    for (const group of policy.groups) {
      resources.push({
        id: collectionGroupId(policy, group.name),
        name: group.name,
        type: 'Microsoft.Network/firewallPolicies/ruleCollectionGroups',
        properties: {
          priority: group.priority,
          ruleCollections: group.collections.map((collection) => ({
            name: collection.name,
            priority: collection.priority,
            action: { type: collection.action === 'DNAT' ? 'Dnat' : collection.action },
            ruleCollectionType:
              collection.ruleType === 'DNAT'
                ? 'FirewallPolicyNatRuleCollection'
                : 'FirewallPolicyFilterRuleCollection',
            ruleType: collection.ruleType,
            rules: collection.rules.map((rule) => ({
              ...rule.properties,
              name: rule.name,
              ruleType: `${rule.ruleType === 'DNAT' ? 'Nat' : rule.ruleType}Rule`,
            })),
          })),
        },
      })
    }
  }
  for (const group of snapshot.ipGroups) {
    resources.push({
      id: group.id,
      name: group.name,
      type: 'Microsoft.Network/ipGroups',
      properties: { ipAddresses: group.addresses },
    })
  }
  return {
    resources,
    selectedPolicyId: selectedPolicyId(snapshot.policies, snapshot.selectedPolicyId),
  }
}
