import type { ProcessingCollection, SimulatorRule } from '#shared/types/firewallSimulator'
import {
  addressRange,
  portRange,
  fqdnMatches,
  globalServiceTag,
  namedRuleTargets,
  SERVICE_TAG_NAME,
} from '#shared/utils/firewallSimulator'
import type { FirewallRange } from '#shared/utils/firewallSimulator'

import { resourceName } from './simulatorPresentation'

export interface RulePointer {
  collectionId: string
  ruleIndex: number
}
export interface RuleFinding {
  title: string
  reason: string
  earlier?: (RulePointer & { name: string })[]
}
export interface CoverageLimit {
  label:
    | 'Compared by target name only'
    | 'Checked only against rules for any destination'
    | 'Not compared with earlier rules'
  reason: string
}

export function strings(rule: SimulatorRule, key: string): string[] {
  const values = rule.properties[key]
  return Array.isArray(values)
    ? values.filter((value): value is string => typeof value === 'string')
    : []
}

interface Scope {
  source: FirewallRange[]
  destination: FirewallRange[]
  ports: FirewallRange[]
  protocols: string[]
  hosts: string[]
}

export interface CheckedRule extends RulePointer {
  name: string
  targets: string[]
  collection: ProcessingCollection
  scope: Scope
  translation: string
}

export function mergeRanges(values: (FirewallRange | undefined)[]): FirewallRange[] {
  const ranges = values.filter((range) => range !== undefined)
  if (ranges.length < 2) {
    return ranges
  }
  const merged: FirewallRange[] = []
  for (const range of ranges.toSorted(([a], [b]) => a - b)) {
    const last = merged.at(-1)
    if (last && range[0] <= last[1] + 1) {
      merged[merged.length - 1] = [last[0], Math.max(last[1], range[1])]
    } else {
      merged.push(range)
    }
  }
  return merged
}

const allAddresses: FirewallRange[] = [[0, 2 ** 32 - 1]]
const allPorts: FirewallRange[] = [[1, 65535]]
const dynamicTargets = {
  destinationGeoLocations: 'Destination geolocation requires live classification.',
  destinationFqdns: 'Domain names need IPs from the firewall DNS cache.',
  targetUrls: 'URL matching requires request or inspection data.',
  webCategories: 'Web categories require live classification.',
  fqdnTags: 'FQDN tags require the current Azure domain list.',
}

export function readScope(
  rule: SimulatorRule,
  sourceValues: string[],
  destinationValues: string[],
): { scope: Scope; inputError?: string; targetError?: string; dynamicDestination?: string } {
  let targetError = Object.entries(dynamicTargets).find(
    ([key]) => strings(rule, key).length > 0,
  )?.[1]
  let inputError: string | undefined
  const source = sourceValues.map((value) => addressRange(value))
  if (strings(rule, 'sourceKubeSelectorGroups').length > 0) {
    inputError = 'Kubernetes selectors require cluster membership.'
  } else if (strings(rule, 'sourceGeoLocations').length > 0) {
    inputError = 'Source geolocation requires live classification.'
  } else if (source.length === 0 || source.includes(undefined)) {
    inputError = 'The source contains a service tag or unsupported address range.'
  }
  if (rule.ruleType === 'Application') {
    const hosts = strings(rule, 'targetFqdns').map((host) => host.toLowerCase())
    const entries = rule.properties['protocols']
    if (destinationValues.length > 0) {
      targetError ??= 'Application destination addresses require the firewall DNS mapping.'
    }
    if (
      hosts.length === 0 ||
      hosts.some((host) => fqdnMatches(host, 'test.example') === undefined)
    ) {
      targetError ??= 'The application has no supported static hostname pattern.'
    }
    const protocols: string[] = []
    const pairs = Array.isArray(entries) ? entries : []
    for (const entry of pairs) {
      if (
        entry === null ||
        typeof entry !== 'object' ||
        Array.isArray(entry) ||
        typeof entry['protocolType'] !== 'string' ||
        typeof entry['port'] !== 'number'
      ) {
        break
      }
      protocols.push(`${entry['protocolType']}:${entry['port']}`)
    }
    if (protocols.length === 0 || protocols.length !== pairs.length) {
      inputError ??= 'The application protocol or port cannot be resolved.'
    }
    return {
      inputError,
      targetError,
      scope: {
        source: mergeRanges(source),
        destination: allAddresses,
        ports: allPorts,
        protocols,
        hosts,
      },
    }
  }
  const destination = destinationValues.map((value) => addressRange(value))
  const portValues = strings(rule, 'destinationPorts')
  const ports = portValues.map((value) => portRange(value))
  const unresolvedAddress = destinationValues.find((_, index) => destination[index] === undefined)
  if (destination.length === 0 || unresolvedAddress !== undefined) {
    targetError ??=
      unresolvedAddress !== undefined && SERVICE_TAG_NAME.test(unresolvedAddress)
        ? 'The export lacks IP ranges for service tags.'
        : 'The destination address range cannot be resolved.'
  }
  if (ports.length === 0 || ports.includes(undefined)) {
    inputError ??= 'The destination port range cannot be resolved.'
  }
  let protocols = strings(
    rule,
    Array.isArray(rule.properties['ipProtocols']) ? 'ipProtocols' : 'protocols',
  ).map((value) => value.toUpperCase())
  if (protocols.includes('ANY')) {
    protocols =
      portValues.every((value) => value === '*') || protocols.includes('ICMP')
        ? ['TCP', 'UDP', 'ICMP']
        : ['TCP', 'UDP']
  }
  const dynamicDestination =
    unresolvedAddress ??
    strings(rule, 'destinationFqdns')[0] ??
    strings(rule, 'destinationGeoLocations')[0]
  return {
    inputError,
    targetError,
    dynamicDestination,
    scope: {
      source: mergeRanges(source),
      destination: mergeRanges(destination),
      ports: mergeRanges(ports),
      protocols,
      hosts: [],
    },
  }
}

function contains(outer: FirewallRange[], inner: FirewallRange[]) {
  return inner.every(([low, high]) => outer.some(([start, end]) => low >= start && high <= end))
}
function overlap(outer: FirewallRange[], inner: FirewallRange[]) {
  return inner.some(([low, high]) => outer.some(([start, end]) => low <= end && high >= start))
}
function containsHosts(outer: string[], inner: string[]) {
  return inner.every((host) =>
    outer.some(
      (pattern) => pattern === host || (pattern.startsWith('*') && host.endsWith(pattern.slice(1))),
    ),
  )
}
function covers(outer: Scope, inner: Scope) {
  return (
    inner.protocols.every((p) => outer.protocols.includes(p)) &&
    containsHosts(outer.hosts, inner.hosts) &&
    (inner.protocols.every((p) => p === 'ICMP') || contains(outer.ports, inner.ports)) &&
    contains(outer.source, inner.source) &&
    contains(outer.destination, inner.destination)
  )
}

function asNetwork(scope: Scope): Scope {
  const ports: FirewallRange[] = scope.protocols.map((pair) => {
    const port = Number(pair.slice(pair.indexOf(':') + 1))
    return [port, port]
  })
  return {
    source: scope.source,
    destination: allAddresses,
    ports: mergeRanges(ports),
    protocols: ['TCP'],
    hosts: [],
  }
}

// Combining ranges is sound only when each contributing rule covers every other dimension.
function combinedCoverage(candidates: CheckedRule[], scope: Scope): CheckedRule[] {
  if (candidates.length < 2) {
    return []
  }
  for (const key of ['source', 'destination', 'ports'] as const) {
    const contributors = candidates.filter((item) =>
      covers({ ...item.scope, [key]: scope[key] }, scope),
    )
    if (contributors.length < 2) {
      continue
    }
    const used = new Set<CheckedRule>()
    const ranges = contributors
      .flatMap((item) => item.scope[key].map(([low, high]) => ({ low, high, item })))
      .toSorted((a, b) => a.low - b.low || b.high - a.high)
    const covered = scope[key].every(([low, high]) => {
      let cursor = low
      for (const range of ranges) {
        if (range.low > cursor) {
          break
        }
        if (range.high >= cursor) {
          used.add(range.item)
          cursor = range.high + 1
          if (cursor > high) {
            return true
          }
        }
      }
      return false
    })
    if (covered) {
      return [...used]
    }
  }
  return []
}

function addressCount(ranges: FirewallRange[]) {
  return ranges.reduce((total, [low, high]) => total + high - low + 1, 0)
}

const managementServices = [
  { name: 'SSH', port: 22 },
  { name: 'RDP', port: 3389 },
]

function destinationSummary(rule: SimulatorRule, dynamicDestination?: string) {
  const targets = [
    ...strings(rule, 'destinationAddresses'),
    ...strings(rule, 'destinationFqdns'),
    ...strings(rule, 'destinationGeoLocations'),
    ...strings(rule, 'destinationIpGroups').map((id) => `IP group ${resourceName(id)}`),
  ]
  if (targets.length <= 2) {
    return targets.join(' and ')
  }
  return `${dynamicDestination ?? targets[0]} and ${targets.length - 1} more destinations`
}

function broadAccess(
  scope: Scope,
  rule: SimulatorRule,
  issues: RuleFinding[],
  dynamicDestination?: string,
) {
  const anySource = contains(scope.source, allAddresses)
  if (rule.ruleType === 'Application') {
    if (scope.hosts.includes('*')) {
      issues.push({
        title: 'All hosts allowed',
        reason: 'The application rule accepts every host for its configured protocols.',
      })
    }
    return
  }
  const anyDestination = contains(scope.destination, allAddresses)
  const sources = addressCount(scope.source)
  const transports = ['TCP', 'UDP'].filter((protocol) => scope.protocols.includes(protocol))
  const everyPort = transports.length > 0 && contains(scope.ports, allPorts)
  if (anySource && anyDestination) {
    issues.push({
      title: 'Any-to-any allow',
      reason: everyPort
        ? `This rule allows every ${transports.join(' and ')} port from any source to any destination.`
        : 'All source and destination IPs are in scope. Verify the allowed protocols and ports.',
    })
    if (rule.ruleType !== 'DNAT') {
      return
    }
  } else if (everyPort && anyDestination) {
    issues.push({
      title: 'All ports to any destination',
      reason: `Check whether the source needs every ${transports.join(' and ')} port on every destination.`,
    })
  } else if (everyPort && rule.ruleType === 'Network') {
    const destinations = addressCount(scope.destination)
    if (anySource && (dynamicDestination !== undefined || destinations < 256)) {
      const management = transports.includes('TCP') ? ' This includes SSH (22) and RDP (3389).' : ''
      issues.push({
        title: 'All ports from any source',
        reason: `The rule allows every ${transports.join(' and ')} port to ${destinationSummary(rule, dynamicDestination)}.${management}`,
      })
      return
    }
    if (
      sources >= 2 ** 24 ||
      (sources >= 256 && (dynamicDestination !== undefined || destinations >= 256))
    ) {
      const everyProtocol =
        dynamicDestination === undefined &&
        transports.length === 2 &&
        scope.protocols.includes('ICMP')
      const from = anySource ? 'any source' : `${sources.toLocaleString('en-US')} source addresses`
      const to =
        dynamicDestination === undefined && destinations >= 256
          ? `${destinations.toLocaleString('en-US')} destination addresses`
          : destinationSummary(rule, dynamicDestination)
      issues.push({
        title: everyProtocol ? 'All ports and protocols allowed' : 'All ports allowed',
        reason: `This rule allows every ${transports.join(' and ')} port from ${from} to ${to}.`,
      })
    }
  }
  // Flag management access spanning at least half the IPv4 space without calling it a wildcard.
  if (sources < 2 ** 31 || !scope.protocols.includes('TCP')) {
    return
  }
  const from = anySource ? 'any source' : 'a broad source range'
  const reach = anySource
    ? ''
    : `The rule covers ${sources.toLocaleString('en-US')} source addresses. `
  const services = managementServices.filter(({ port }) => contains(scope.ports, [[port, port]]))
  const ports = services.map(({ name, port }) => `${name} (${port})`).join(' and ')
  if (rule.ruleType === 'DNAT') {
    const translatedPort = Number(rule.properties['translatedPort'])
    const target = managementServices.find(({ port }) => port === translatedPort)
    if (target || services.length > 0) {
      const published = strings(rule, 'destinationPorts').join(', ')
      const destination = target ? `${target.name} (${translatedPort})` : `port ${translatedPort}`
      const included =
        !target && !services.some(({ port }) => published === String(port))
          ? ` The published ports include ${ports}.`
          : ''
      issues.push({
        title: `${target?.name ?? 'Management port'} from ${from}`,
        reason: `${reach}DNAT forwards TCP ${published} to ${destination}.${included} Verify which clients need access.`,
      })
    }
  } else if (services.length > 0) {
    issues.push({
      title: `${services.map(({ name }) => name).join(' and ')} from ${from}`,
      reason: `${reach}Verify which clients need access to ${destinationSummary(rule, dynamicDestination)} on ${ports}.`,
    })
  }
}

function links(rules: CheckedRule[]) {
  return rules.map(({ collectionId, ruleIndex, name }) => ({ collectionId, ruleIndex, name }))
}
function coverageTitle(current: CheckedRule, covering: CheckedRule[]) {
  const action = current.collection.action
  if (covering.every((item) => item.collection.action === action)) {
    return 'Redundant rule'
  }
  if (action === 'Deny') {
    return 'Deny never applies'
  }
  return 'Allow never applies'
}
export function intersectRanges(left: FirewallRange[], right: FirewallRange[]): FirewallRange[] {
  const ranges: FirewallRange[] = []
  let index = 0
  for (const [low, high] of left) {
    while ((right[index]?.[1] ?? Infinity) < low) {
      index++
    }
    for (let i = index; i < right.length; i++) {
      const other = right[i]
      if (!other || other[0] > high) {
        break
      }
      ranges.push([Math.max(low, other[0]), Math.min(high, other[1])])
    }
  }
  return ranges
}

// A preceding rule can decide the shared traffic without covering either rule in full.
function partialAllows(candidates: CheckedRule[], scope: Scope): CheckedRule[] {
  const preceding: CheckedRule[] = []
  const allows: CheckedRule[] = []
  for (const item of candidates) {
    const other = item.scope
    if (!overlap(scope.source, other.source) || !overlap(scope.destination, other.destination)) {
      continue
    }
    if (item.collection.action === 'Deny') {
      preceding.push(item)
      continue
    }
    const ports = intersectRanges(scope.ports, other.ports)
    const protocols = scope.protocols.filter(
      (protocol) => other.protocols.includes(protocol) && (protocol === 'ICMP' || ports.length > 0),
    )
    if (protocols.length === 0) {
      continue
    }
    const hosts = [
      ...scope.hosts.filter((host) => containsHosts(other.hosts, [host])),
      ...other.hosts.filter((host) => containsHosts(scope.hosts, [host])),
    ]
    if (scope.hosts.length > 0 && hosts.length === 0) {
      continue
    }
    const common = {
      source: intersectRanges(scope.source, other.source),
      destination: intersectRanges(scope.destination, other.destination),
      hosts,
      ports,
      protocols,
    }
    if (
      !preceding.some((earlier) => covers(earlier.scope, common)) &&
      combinedCoverage(preceding, common).length === 0
    ) {
      allows.push(item)
      preceding.push(item)
    }
  }
  return allows
}

// Compare source and service ranges only after establishing that two rules share a target.
function namedCandidates(current: CheckedRule, earlier: CheckedRule[]) {
  const application = current.collection.ruleType === 'Application'
  const candidates: CheckedRule[] = []
  for (const item of earlier) {
    const { scope, collection, targets } = item
    let protocols = scope.protocols
    if (collection.ruleType !== current.collection.ruleType) {
      if (
        !application ||
        collection.ruleType !== 'Network' ||
        targets.length > 0 ||
        !contains(scope.destination, allAddresses) ||
        !scope.protocols.includes('TCP')
      ) {
        continue
      }
      protocols = current.scope.protocols.filter((pair) => {
        const port = Number(pair.slice(pair.indexOf(':') + 1))
        return contains(scope.ports, [[port, port]])
      })
    } else if (
      targets.length === 0 &&
      !(application ? scope.hosts.includes('*') : contains(scope.destination, allAddresses))
    ) {
      continue
    }
    candidates.push({
      ...item,
      scope: {
        ...scope,
        protocols,
        ports: application ? allPorts : scope.ports,
        destination: allAddresses,
        hosts: application ? ['*'] : [],
      },
    })
  }
  return candidates
}

export function ruleKey(rule: RulePointer): string {
  return `${rule.collectionId}:${rule.ruleIndex}`
}

function candidatesForTarget(candidates: CheckedRule[], name: string) {
  const global = globalServiceTag(name)
  return candidates.filter(
    (item) =>
      item.targets.length === 0 || item.targets.includes(name) || item.targets.includes(global),
  )
}

function namedAllowsBeforeWildcard(current: CheckedRule, earlier: CheckedRule[]) {
  const wildcard =
    current.collection.ruleType === 'Application'
      ? current.scope.hosts.includes('*')
      : contains(current.scope.destination, allAddresses)
  if (!wildcard || !earlier.some((item) => item.targets.length > 0)) {
    return []
  }
  const candidates = namedCandidates(current, earlier)
  const names = new Set(candidates.flatMap((item) => item.targets))
  const permits = new Set<CheckedRule>()
  for (const name of names) {
    const matching = candidatesForTarget(candidates, name)
    for (const rule of partialAllows(matching, { ...current.scope, hosts: [] })) {
      if (rule.targets.length > 0) {
        permits.add(rule)
      }
    }
  }
  return [...permits]
}

function unresolvedCoverage(current: CheckedRule, earlier: CheckedRule[]): RuleFinding | undefined {
  const { collection, scope, targets } = current
  const candidates = namedCandidates(current, earlier)
  const covering = new Set<string>()
  const allows = new Set<string>()
  let complete = true
  function compare(part: Scope, rules: CheckedRule[], required = true) {
    if (collection.action === 'Deny') {
      for (const rule of partialAllows(rules, part)) {
        allows.add(ruleKey(rule))
      }
    }
    if (!required) {
      return true
    }
    const first = rules.find((item) => covers(item.scope, part))
    const contributors = first ? [first] : combinedCoverage(rules, part)
    for (const rule of contributors) {
      covering.add(ruleKey(rule))
    }
    return contributors.length > 0
  }

  const namedScope = { ...scope, destination: allAddresses, hosts: [] }
  const names = new Set(targets)
  // Without a comparable name, only a wildcard can establish coverage.
  if (names.size === 0) {
    names.add('')
  }
  const regions = new Set<string>()
  for (const item of candidates) {
    for (const name of item.targets) {
      if (!names.has(name) && names.has(globalServiceTag(name))) {
        regions.add(name)
      }
    }
  }
  for (const name of [...names, ...regions]) {
    const matching = candidatesForTarget(candidates, name)
    if (!compare(namedScope, matching, names.has(name))) {
      complete = false
    }
  }
  // Mixed lists also have to cover the literal addresses or host patterns.
  const application = collection.ruleType === 'Application'
  if (targets.length > 0 && (application ? scope.hosts.length > 0 : scope.destination.length > 0)) {
    const fixed = earlier.filter(
      (item) =>
        item.collection.ruleType === collection.ruleType &&
        (application ? item.scope.hosts.length > 0 : item.scope.destination.length > 0),
    )
    const network = candidates.filter((item) => item.collection.ruleType !== collection.ruleType)
    if (!compare(scope, [...network, ...fixed])) {
      complete = false
    }
  }
  const contributors = earlier.filter((rule) => covering.has(ruleKey(rule)))
  const first = contributors[0]
  if (!complete || !first) {
    if (allows.size === 0) {
      return undefined
    }
    const permits = earlier.filter((rule) => allows.has(ruleKey(rule)))
    const ruleNames = permits.map((rule) => rule.name)
    const label =
      ruleNames.length > 2
        ? `${ruleNames[0]} and ${ruleNames.length - 1} more`
        : ruleNames.join(' and ')
    return {
      title: 'Deny partly covered',
      reason: `${label} can allow some traffic to this target before the deny. Check the sources, protocols and ports.`,
      earlier: links(permits),
    }
  }
  if (contributors.length > 1) {
    return {
      title: coverageTitle(current, contributors),
      reason: `${contributors.length} earlier rules together cover all the named targets for these sources, protocols and ports.`,
      earlier: links(contributors),
    }
  }
  const wildcard = first.collection.ruleType === 'Application' ? 'every host' : 'every destination'
  const coverage = first.targets.length > 0 ? 'the named targets' : wildcard
  const duplicate =
    first.targets.length > 0 &&
    collection.action === first.collection.action &&
    first.targets.every((name) => targets.includes(name)) &&
    targets.every((name) => first.targets.includes(name)) &&
    covers(scope, first.scope)
  return {
    title: duplicate ? 'Duplicate rule' : coverageTitle(current, [first]),
    reason: `${first.collection.name} / ${first.name} (${first.collection.action}) covers ${coverage} for these sources, protocols and ports.`,
    earlier: links([first]),
  }
}

function reviewCoverage(current: CheckedRule, earlier: CheckedRule[], issues: RuleFinding[]) {
  const { collection, scope } = current
  const sameStage = earlier.filter(
    (item) => item.targets.length === 0 && item.collection.ruleType === collection.ruleType,
  )
  if (collection.ruleType === 'DNAT') {
    const conflict = sameStage.find(
      (item) =>
        item.translation !== current.translation &&
        scope.protocols.some((p) => item.scope.protocols.includes(p)) &&
        overlap(scope.source, item.scope.source) &&
        overlap(scope.destination, item.scope.destination) &&
        overlap(scope.ports, item.scope.ports),
    )
    if (conflict) {
      issues.push({
        title: 'DNAT conflict',
        reason: `${conflict.name} translates overlapping traffic to ${conflict.translation} first, instead of ${current.translation}.`,
        earlier: links([conflict]),
      })
      return
    }
  }
  // The snapshot cannot tie a hostname to a specific destination IP.
  const networkRules =
    collection.ruleType === 'Application'
      ? earlier.filter(
          (item) =>
            item.targets.length === 0 &&
            item.collection.ruleType === 'Network' &&
            contains(item.scope.destination, allAddresses),
        )
      : []
  if (networkRules.length > 0) {
    const network = asNetwork(scope)
    const preceding = networkRules.find((item) => covers(item.scope, network))
    if (preceding) {
      issues.push({
        title: coverageTitle(current, [preceding]),
        reason: `Network rule ${preceding.name} (${preceding.collection.action}) decides this traffic before host matching.`,
        earlier: links([preceding]),
      })
      return
    }
  }
  const covering = sameStage.find((item) => covers(item.scope, scope))
  if (covering) {
    const duplicate =
      covering.collection.action === collection.action && covers(scope, covering.scope)
    issues.push({
      title: duplicate ? 'Duplicate rule' : coverageTitle(current, [covering]),
      reason: `${covering.collection.name} / ${covering.name} (${covering.collection.action}) covers this rule first.`,
      earlier: links([covering]),
    })
    return
  }
  const overlapping = sameStage.filter(
    (item) =>
      overlap(scope.source, item.scope.source) &&
      overlap(scope.destination, item.scope.destination) &&
      scope.protocols.some(
        (protocol) =>
          item.scope.protocols.includes(protocol) &&
          (protocol === 'ICMP' || overlap(scope.ports, item.scope.ports)),
      ),
  )
  const combined = combinedCoverage(overlapping, scope)
  if (combined.length > 1) {
    issues.push({
      title: coverageTitle(current, combined),
      reason: `${combined.length} earlier rules together cover all this traffic.`,
      earlier: links(combined),
    })
    return
  }
  if (collection.action !== 'Deny') {
    return
  }
  const network = networkRules.length > 0 ? partialAllows(networkRules, asNetwork(scope)) : []
  const permits = [
    ...network,
    ...partialAllows(overlapping, scope),
    ...namedAllowsBeforeWildcard(current, earlier),
  ]
  const first = permits[0]
  if (first) {
    const names =
      permits.length > 2
        ? `${first.name} and ${permits.length - 1} more`
        : permits.map((rule) => rule.name).join(' and ')
    const label = permits.length === 1 ? 'allow rule' : 'allow rules'
    issues.push({
      title: 'Deny partly covered',
      reason:
        network.length === permits.length
          ? `Network ${label} ${names} can accept traffic before the host check. Test the host with its destination IP.`
          : `This deny overlaps earlier ${label} ${names}. Test the overlapping traffic to verify which rule decides it.`,
      earlier: links(permits),
    })
  }
}
export function checkCoverage(
  earlier: CheckedRule[],
  collection: ProcessingCollection,
  ruleIndex: number,
  source: string[],
  destination: string[],
  translation: string,
  issues: RuleFinding[],
): CoverageLimit | undefined {
  const rule = collection.rules[ruleIndex]
  if (!rule || issues.length > 0) {
    return {
      label: 'Not compared with earlier rules',
      reason: issues[0]?.reason ?? 'No rule definition is available.',
    }
  }
  const { scope, inputError, targetError, dynamicDestination } = readScope(
    rule,
    source,
    destination,
  )
  if (collection.action !== 'Deny') {
    broadAccess(scope, rule, issues, dynamicDestination)
  }
  if (inputError !== undefined) {
    return { label: 'Not compared with earlier rules', reason: inputError }
  }
  const current = {
    name: rule.name,
    targets: targetError === undefined ? [] : namedRuleTargets(rule),
    collection,
    collectionId: collection.id,
    ruleIndex,
    scope,
    translation,
  }
  if (targetError !== undefined) {
    if (collection.ruleType === 'DNAT') {
      return { label: 'Not compared with earlier rules', reason: targetError }
    }
    const finding = unresolvedCoverage(current, earlier)
    if (finding) {
      issues.push(finding)
      if (finding.title !== 'Deny partly covered') {
        return undefined
      }
    }
    if (current.targets.length > 0) {
      earlier.push(current)
      return { label: 'Compared by target name only', reason: targetError }
    }
    return { label: 'Checked only against rules for any destination', reason: targetError }
  }
  reviewCoverage(current, earlier, issues)
  earlier.push(current)
  return undefined
}
