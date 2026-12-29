import type {
  FirewallProcessingPlan,
  FirewallSimulationResult,
  FirewallSnapshot,
  FirewallTrafficErrors,
  SimulatorExpectation,
  SimulatorIpGroup,
  SimulatorTraffic,
} from '#shared/types/firewallSimulator'
import type { FirewallRange } from '#shared/utils/firewallSimulator'
import {
  addressRange,
  firewallResourceKey,
  prepareFirewallTraffic,
  privateNetworks,
  PUBLIC_SERVICE_TAG,
  simulateFirewallTraffic,
  validateFirewallTraffic,
  verifyFirewallOutcome,
} from '#shared/utils/firewallSimulator'

import { intersectRanges, mergeRanges } from './firewallCoverage'
import { coalesce, difference, exampleAddress, ipv4, maxRegions } from './trafficFlow'
import type { Region } from './trafficFlow'

export interface GroupOption {
  label: string
  value: string
  description: string
  disabled: boolean
  addresses: string[]
}

export interface ConnectionInput extends SimulatorTraffic {
  sourceGroup: string
  destinationGroup: string
}

type Decision = Pick<FirewallSimulationResult, 'verdict' | 'cause' | 'translation'>
type Endpoints = Pick<Region, 'source' | 'destination'>
export interface GroupPath extends Decision, Endpoints {
  rule: string
  pairs: bigint
}

export function groupProblem(group: SimulatorIpGroup | undefined): string | undefined {
  if (!group) {
    return 'IP group unavailable'
  }
  if (group.addresses.length === 0) {
    return 'Empty IP group'
  }
  return group.addresses.some((value) => !addressRange(value))
    ? 'Unsupported IPv4 range'
    : undefined
}

export function connectionErrors(
  data: FirewallSnapshot,
  input: ConnectionInput,
): FirewallTrafficErrors {
  const errors = validateFirewallTraffic(input)
  for (const side of ['source', 'destination'] as const) {
    const id = input[`${side}Group`]
    if (id) {
      const problem = groupProblem(data.ipGroups.find((group) => group.id === id))
      if (problem === undefined) {
        delete errors[`${side}Ip`]
      } else {
        errors[`${side}Ip`] = problem
      }
    }
  }
  return errors
}

function endpointRanges(
  groups: Map<string, string[]>,
  input: ConnectionInput,
  side: 'source' | 'destination',
) {
  const id = input[`${side}Group`]
  const values = id ? groups.get(firewallResourceKey(id)) : [input[`${side}Ip`]]
  const ranges = values?.map((value) => addressRange(value))
  if (!ranges || ranges.length === 0 || ranges.includes(undefined)) {
    throw new Error(`No IPv4 addresses for the ${side}.`)
  }
  return mergeRanges(ranges)
}

// All addresses in a partition have the same membership in every rule's address
// field. Splitting on whole sets also keeps large disjoint IP groups together.
function partitions(
  scopes: ReturnType<typeof prepareFirewallTraffic>['scopes'],
  endpoints: Endpoints,
  side: 'source' | 'destination',
) {
  let parts = [endpoints[side]]
  function split(scope: FirewallRange[]) {
    if (scope.length === 0) {
      return
    }
    parts = parts.flatMap((part) => {
      const inside = intersectRanges(part, scope)
      if (inside.length === 0) {
        return [part]
      }
      const outside = difference(part, scope)
      return outside.length > 0 ? [inside, outside] : [part]
    })
    checkSize(parts.length)
  }
  for (const scope of scopes[side]) {
    split(scope.ranges)
  }
  if (
    side === 'destination' &&
    scopes.destination.some(({ unresolved }) =>
      unresolved.some((value) => PUBLIC_SERVICE_TAG.test(value)),
    )
  ) {
    split(mergeRanges(privateNetworks.map((value) => addressRange(value))))
  }
  return parts
}

function checkSize(size: number) {
  if (size > maxRegions) {
    throw new Error(
      'Too many distinct address combinations. Choose a smaller group or enter a single IPv4 address.',
    )
  }
}

export function exampleConnection(input: SimulatorTraffic, path: Endpoints): SimulatorTraffic {
  const source = exampleAddress(path.source)
  const destination = exampleAddress(path.destination)
  if (source === undefined || destination === undefined) {
    throw new Error('No IP pair available.')
  }
  return { ...input, sourceIp: ipv4(source), destinationIp: ipv4(destination) }
}

function addressCount(ranges: FirewallRange[]) {
  return BigInt(ranges.reduce((total, [start, end]) => total + end - start + 1, 0))
}

export interface GroupResult {
  paths: GroupPath[]
  totals: Map<Decision['verdict'], bigint>
  label: string
  tone: 'success' | 'warning' | 'error'
  warnings: string[]
}
export type ConnectionResult = FirewallSimulationResult | GroupResult

export function verdictTone(verdict: Decision['verdict'] | 'Mixed outcomes'): GroupResult['tone'] {
  if (verdict === 'Deny') {
    return 'error'
  }
  return verdict === 'Indeterminate' || verdict === 'Mixed outcomes' ? 'warning' : 'success'
}

export function simulateConnection(
  data: FirewallSnapshot,
  plan: FirewallProcessingPlan,
  input: ConnectionInput,
): ConnectionResult {
  if (!input.sourceGroup && !input.destinationGroup) {
    return simulateFirewallTraffic(data, plan, input)
  }
  const groups = new Map(
    data.ipGroups.map((group) => [firewallResourceKey(group.id), group.addresses]),
  )
  const endpoints = {
    source: endpointRanges(groups, input, 'source'),
    destination: endpointRanges(groups, input, 'destination'),
  }
  const { scopes, evaluate } = prepareFirewallTraffic(data, plan, input, (side, ranges) =>
    intersectRanges(endpoints[side], mergeRanges(ranges)),
  )
  const sources = partitions(scopes, endpoints, 'source')
  const destinations = partitions(scopes, endpoints, 'destination')
  checkSize(sources.length * destinations.length)
  const paths = new Map<string, { decision: Decision; rule: string; regions: Region[] }>()
  const warnings = new Set<string>()
  for (const source of sources) {
    for (const destination of destinations) {
      const pair = { source, destination }
      const traffic = exampleConnection(input, pair)
      const result = evaluate(traffic)
      for (const warning of result.warnings) {
        warnings.add(warning)
      }
      const { verdict, cause, translation } = result
      const matches = result.trace.filter(
        (item) => item.status === 'match' || item.status === 'unknown',
      )
      const key = JSON.stringify([
        cause,
        ...matches.map((item) => [item.collectionId, item.ruleIndex, item.status]),
      ])
      const path = paths.get(key) ?? {
        decision: { verdict, cause, translation },
        rule: matches[0]?.ruleName ?? '',
        regions: [],
      }
      path.regions.push({ ...pair, service: [] })
      paths.set(key, path)
    }
  }
  const rows: GroupPath[] = []
  for (const { decision, rule, regions } of paths.values()) {
    for (const { source, destination } of coalesce(regions)) {
      rows.push({
        ...decision,
        rule,
        source,
        destination,
        pairs: addressCount(source) * addressCount(destination),
      })
    }
  }
  const totals = new Map<Decision['verdict'], bigint>()
  for (const { verdict, pairs } of rows) {
    totals.set(verdict, (totals.get(verdict) ?? 0n) + pairs)
  }
  const mixed = totals.size > 1
  const label = mixed ? 'Mixed outcomes' : (rows[0]?.verdict ?? 'Indeterminate')
  return { paths: rows, totals, label, tone: verdictTone(label), warnings: [...warnings] }
}

export const verificationOrder: ReturnType<typeof verifyFirewallOutcome>[] = [
  'Fail',
  'Unverified',
  'Conditional',
  'Pass',
]

export function verification(
  result: GroupResult | Decision,
  expected: SimulatorExpectation,
): ReturnType<typeof verifyFirewallOutcome> {
  if (!('paths' in result)) {
    return verifyFirewallOutcome(result.verdict, expected, result.cause)
  }
  const checks = new Set(
    result.paths.map((path) => verifyFirewallOutcome(path.verdict, expected, path.cause)),
  )
  return verificationOrder.find((check) => checks.has(check)) ?? ''
}
