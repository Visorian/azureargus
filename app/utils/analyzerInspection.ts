import type {
  FirewallProcessingPlan,
  FirewallSimulationResult,
  FirewallSnapshot,
  AnalyzerRule,
  AnalyzerTraffic,
  AnalyzerExpectation,
  AnalyzerIpGroup,
  SimulationTraceEntry,
  ProcessingCollection,
} from '#shared/types/firewallAnalyzer'
import {
  addressMatches,
  addressRange,
  firewallResourceKey,
  fqdnMatches,
  portRange,
  translatedEndpoint,
  verifyFirewallOutcome,
} from '#shared/utils/firewallAnalyzer'
import type { AddressPart } from '~/utils/analyzerPresentation'
import {
  addressSummary,
  resourceName,
  analyzerAddresses,
  analyzerProtocols,
} from '~/utils/analyzerPresentation'

import { checkCoverage, strings } from './firewallCoverage'
import type { CheckedRule, CoverageLimit, RuleFinding, RulePointer } from './firewallCoverage'

interface RuleAddress {
  pattern: string
  group: string
}
export interface InspectedRule extends RulePointer {
  rule: AnalyzerRule
  source: RuleAddress[]
  destination: RuleAddress[]
  from: AddressPart[]
  to: AddressPart[]
  service: string
  translation: string
  issues: RuleFinding[]
  priority: boolean
  limit?: CoverageLimit
  searchText: string
}

function references(
  rule: AnalyzerRule,
  side: 'source' | 'destination',
  groups: Map<string, AnalyzerIpGroup>,
  issues: RuleFinding[],
) {
  const addresses = strings(rule, `${side}Addresses`).map((pattern) => ({ pattern, group: '' }))
  for (const id of strings(rule, `${side}IpGroups`)) {
    const group = groups.get(firewallResourceKey(id))
    if (!group) {
      issues.push({
        title: 'Missing IP group',
        reason: `Import ${resourceName(id)} to resolve the ${side}.`,
      })
    } else if (group.addresses.length === 0) {
      issues.push({
        title: 'Empty IP group',
        reason: `${group.name} is empty. Azure skips this rule.`,
      })
    } else {
      for (const pattern of group.addresses) {
        addresses.push({ pattern, group: group.name })
      }
    }
  }
  return addresses
}

interface InspectedCollection {
  collection: ProcessingCollection
  ordinal: number
  searchText: string
  rules: InspectedRule[]
}
export interface PolicyInspection {
  collections: InspectedCollection[]
  total: number
  checked: number
  affected: number
  priorityCount: number
  redundantCount: number
  findings: (RuleFinding & { detail: InspectedRule })[]
  groups: { first: RuleFinding & { detail: InspectedRule }; members: InspectedRule[] }[]
  counts: Map<string, number>
  byId: Map<string, InspectedCollection>
}

function impact(finding: RuleFinding) {
  switch (finding.title) {
    case 'Deny never applies': {
      return 4
    }
    case 'Any-to-any allow':
    case 'All ports from any source':
    case 'All ports allowed':
    case 'All ports and protocols allowed':
    case 'Deny partly covered':
    case 'DNAT conflict':
    case 'Missing IP group': {
      return 3
    }
    case 'Duplicate rule': {
      return 0
    }
    case 'Redundant rule': {
      return 1
    }
    default: {
      return 2
    }
  }
}

export function needsReview(finding: RuleFinding): boolean {
  return impact(finding) > 1
}

export function describeRule(
  collection: ProcessingCollection,
  rule: AnalyzerRule,
  ruleIndex: number,
  groups: Map<string, AnalyzerIpGroup>,
  earlier?: CheckedRule[],
): InspectedRule {
  const issues: RuleFinding[] = []
  const source = references(rule, 'source', groups, issues)
  const destination = references(rule, 'destination', groups, issues)
  const from = analyzerAddresses(rule, groups, 'source')
  const to = analyzerAddresses(rule, groups, 'destination')
  const service = analyzerProtocols(rule)
  const translation = rule.ruleType === 'DNAT' ? translatedEndpoint(rule.properties, rule.name) : ''
  const limit = earlier
    ? checkCoverage(
        earlier,
        collection,
        ruleIndex,
        source.map((item) => item.pattern),
        destination.map((item) => item.pattern),
        translation,
        issues,
      )
    : undefined
  return {
    rule,
    collectionId: collection.id,
    ruleIndex,
    source,
    destination,
    from,
    to,
    service,
    translation,
    issues: earlier ? issues : [],
    limit,
    priority: earlier !== undefined && issues.some((issue) => needsReview(issue)),
    searchText: [
      rule.name,
      ...[...from, ...to].flatMap((part) => [part.label, part.groupId, part.values.join('\n')]),
      service,
      translation,
      limit?.label,
      limit?.reason,
      ...issues.map((issue) => issue.title),
    ]
      .join('\n')
      .toLowerCase(),
  }
}

export function inspectPolicy(
  plan: FirewallProcessingPlan,
  snapshot: FirewallSnapshot,
): PolicyInspection {
  const groups = new Map(snapshot.ipGroups.map((group) => [firewallResourceKey(group.id), group]))
  const earlier: CheckedRule[] = []
  const collections = plan.collections.map((collection, index) => ({
    collection,
    ordinal: index + 1,
    searchText: [
      collection.name,
      collection.groupName,
      collection.policyName,
      collection.action,
      collection.ruleType,
    ]
      .join('\n')
      .toLowerCase(),
    rules: collection.rules.map((rule, ruleIndex) => {
      return describeRule(collection, rule, ruleIndex, groups, earlier)
    }),
  }))
  const rules = collections.flatMap((item) => item.rules)
  const affected = rules.filter((detail) => detail.issues.length)
  const priorityCount = affected.filter((detail) => detail.priority).length
  const findings = affected.flatMap((detail) =>
    detail.issues.map((issue) => ({ ...issue, detail })),
  )
  const counts = new Map<string, number>()
  const byCause = new Map<string, PolicyInspection['groups'][number]>()
  for (const finding of findings.toSorted((a, b) => impact(b) - impact(a))) {
    counts.set(finding.title, (counts.get(finding.title) ?? 0) + 1)
    const cause =
      finding.earlier?.length === 1 && finding.title !== 'DNAT conflict'
        ? finding.earlier[0]
        : undefined
    const key = cause
      ? `${finding.title}:${cause.collectionId}:${cause.ruleIndex}`
      : String(byCause.size)
    const group = byCause.get(key)
    if (group) {
      group.members.push(finding.detail)
    } else {
      byCause.set(key, { first: finding, members: [finding.detail] })
    }
  }
  const groupsByImpact = [...byCause.values()].toSorted(
    (a, b) => impact(b.first) - impact(a.first) || b.members.length - a.members.length,
  )
  return {
    groups: groupsByImpact,
    counts,
    collections,
    total: rules.length,
    checked: rules.filter((detail) => detail.limit === undefined).length,
    affected: affected.length,
    priorityCount,
    redundantCount: affected.length - priorityCount,
    findings,
    byId: new Map(collections.map((item) => [item.collection.id, item])),
  }
}

export function matchesIpGroupAddress(value: string, query: string): boolean {
  return addressMatches(value, query) ?? value.toLowerCase().includes(query)
}

export function ruleContainsTarget(
  rule: InspectedRule,
  query: string,
  includeAny: boolean,
): boolean {
  const port = Number(query)
  if (Number.isInteger(port) && port > 0 && port <= 65535) {
    return strings(rule.rule, 'destinationPorts').some((pattern) => {
      const range = portRange(pattern)
      return pattern !== '*' && range !== undefined && range[0] <= port && port <= range[1]
    })
  }
  if (!query.includes('.')) {
    return false
  }
  if (
    strings(rule.rule, 'targetFqdns').some(
      (pattern) => pattern !== '*' && fqdnMatches(pattern, query) === true,
    )
  ) {
    return true
  }
  const matches = ({ pattern }: RuleAddress) =>
    (includeAny || pattern !== '*') && addressMatches(pattern, query) === true
  return rule.source.some(matches) || rule.destination.some(matches)
}

function addressEvidence(patterns: RuleAddress[], address: string): string | undefined {
  const found = patterns.find(({ pattern }) => addressMatches(pattern, address) === true)
  if (!found) {
    return undefined
  }
  return found.group ? `${found.group} · ${found.pattern}` : found.pattern
}

// Edit distance is only for ranking suggestions. It must never influence a rule match.
function labelSimilarity(a: string, b: string) {
  if (a === b) {
    return 1
  }
  const row = Array.from({ length: b.length }, (_, index) => index + 1)
  let distance = b.length
  for (let i = 0; i < a.length; i++) {
    let diagonal = i
    distance = i + 1
    for (const [j, above] of row.entries()) {
      distance = a[i] === b[j] ? diagonal : Math.min(diagonal, above, distance) + 1
      row[j] = distance
      diagonal = above
    }
  }
  return 1 - distance / Math.max(a.length, b.length)
}

function hostnameLabels(host: string) {
  return host.toLowerCase().split('.').filter(Boolean).toReversed()
}

function closestHostname(patterns: string[], target: string) {
  const labels = hostnameLabels(target)
  let best: { pattern: string; score: number } | undefined
  for (const pattern of patterns) {
    let score = 0
    const parts = hostnameLabels(pattern)
    for (const [index, label] of parts.entries()) {
      if (label === '*' || (index === 0 && labels.length > 1)) {
        continue
      }
      const tested = labels[index]
      const similarity = tested === undefined ? 0 : labelSimilarity(label, tested)
      const credit = Math.max(similarity, labels.includes(label) ? 0.5 : 0)
      // A shared prefix like "api" or suffix like ".com" alone is not a useful near miss.
      if (index === 1 && credit < 0.5) {
        break
      }
      if (credit >= 0.5) {
        score += index === 1 ? 2 * credit : credit
      }
    }
    if (score > 0 && parts[0] === labels[0]) {
      score += 0.1
    }
    if (!best || score > best.score) {
      best = { pattern, score }
    }
  }
  return best
}

type Condition = NonNullable<SimulationTraceEntry['checks']>[number] & {
  tested: string
  expected: string
}
interface Evidence {
  collection: ProcessingCollection
  ordinal: number
  detail: InspectedRule
  hostScore: number
  entry: SimulationTraceEntry
  checks: Condition[]
}
export function ruleEvidence(
  inspection: PolicyInspection,
  entry: SimulationTraceEntry,
  traffic: AnalyzerTraffic,
): Evidence | undefined {
  const item = inspection.byId.get(entry.collectionId)
  const detail = item?.rules[entry.ruleIndex]
  if (!item || !detail) {
    return undefined
  }
  const { collection, ordinal } = item
  const ports = strings(detail.rule, 'destinationPorts')
  const hosts = strings(detail.rule, 'targetFqdns')
  const nearest =
    entry.status === 'no-match' &&
    hosts.length > 0 &&
    entry.checks?.every((check) => check.status !== 'unknown') === true
      ? closestHostname(hosts, traffic.targetFqdn)
      : undefined
  const protocols = strings(
    detail.rule,
    Array.isArray(detail.rule.properties['ipProtocols']) ? 'ipProtocols' : 'protocols',
  )
  const pairs: Record<Condition['field'], [string, string]> = {
    Source: [
      traffic.sourceIp,
      addressEvidence(detail.source, traffic.sourceIp) ?? addressSummary(detail.from),
    ],
    Destination: [
      traffic.destinationIp,
      addressEvidence(detail.destination, traffic.destinationIp) ?? addressSummary(detail.to),
    ],
    Protocol: [traffic.protocol, protocols.join(', ')],
    Port: [traffic.destinationPort, ports.join(', ')],
    Host: [
      traffic.targetFqdn,
      hosts.find((pattern) => fqdnMatches(pattern, traffic.targetFqdn) === true) ??
        (nearest
          ? `${nearest.pattern}${hosts.length > 1 ? ` (+${hosts.length - 1} more)` : ''}`
          : addressSummary(detail.to)),
    ],
    Application: [
      `${traffic.applicationProtocol.toUpperCase()}:${traffic.destinationPort}`,
      detail.service,
    ],
  }
  const checks = (entry.checks ?? [])
    .filter(
      (check) =>
        !(check.field === 'Port' && traffic.protocol === 'ICMP') &&
        !(
          check.field === 'Destination' &&
          collection.ruleType === 'Application' &&
          strings(detail.rule, 'destinationAddresses').length === 0
        ),
    )
    .map(({ field, status, reason }) => ({
      field,
      status,
      reason,
      tested: pairs[field][0],
      expected: pairs[field][1],
    }))
  return { collection, ordinal, entry, detail, checks, hostScore: nearest?.score ?? 0 }
}

function addressRelevance(addresses: RuleAddress[], target: string) {
  const ip = addressRange(target)?.[0]
  if (ip === undefined) {
    return 0
  }
  let score = 0
  for (const { pattern } of addresses) {
    const range = addressRange(pattern)
    if (!range) {
      continue
    }
    const [low, high] = range
    // Compare the shared IPv4 prefix with the nearest endpoint, capped by the range's specificity.
    const nearest = Math.min(high, Math.max(low, ip))
    const common = Math.clz32(ip ^ nearest)
    score = Math.max(score, Math.min(common, 32 - Math.log2(high - low + 1)))
  }
  return score
}
function relevance(row: Evidence, traffic: AnalyzerTraffic) {
  if (row.collection.ruleType !== 'Application') {
    return (
      addressRelevance(row.detail.source, traffic.sourceIp) +
      addressRelevance(row.detail.destination, traffic.destinationIp)
    )
  }
  return 65 + row.hostScore
}
export function closestRules(
  inspection: PolicyInspection,
  result: FirewallSimulationResult,
  traffic: AnalyzerTraffic,
  expected: AnalyzerExpectation = 'Any',
): (Evidence & { misses: Condition[] })[] {
  return result.trace
    .filter((entry) => entry.status === 'no-match')
    .map((entry) => ruleEvidence(inspection, entry, traffic))
    .filter((row) => row !== undefined)
    .filter(
      (row) =>
        traffic.direction === 'inbound' ||
        expected === 'DNAT' ||
        row.collection.ruleType !== 'DNAT',
    )
    .filter((row) => verifyFirewallOutcome(row.collection.action, expected) !== 'Fail')
    .filter((row) => row.checks.every((check) => check.status !== 'unknown'))
    .map((row) => {
      const misses = row.checks.filter((check) => check.status === 'no-match')
      // One missed condition costs one exact IPv4 address. Two nearby subnets can outrank a wildcard.
      return { row, misses, score: relevance(row, traffic) - 32 * misses.length }
    })
    .filter(
      ({ row, misses }) =>
        misses.length > 0 &&
        row.checks.some((check) => check.field !== 'Protocol' && check.status === 'match'),
    )
    .filter(
      ({ row, misses }) => row.hostScore > 0 || !misses.some((check) => check.field === 'Host'),
    )
    .toSorted((a, b) => b.score - a.score || a.misses.length - b.misses.length)
    .slice(0, 3)
    .map(({ row, misses }) => Object.assign(row, { misses }))
}
