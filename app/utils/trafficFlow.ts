import type { SimulatorAction } from '#shared/types/firewallSimulator'
import type { FirewallRange as Range } from '#shared/utils/firewallSimulator'
import {
  addressRange,
  globalServiceTag,
  namedRuleTargets,
  portRange,
  privateNetworks,
  PUBLIC_SERVICE_TAG,
} from '#shared/utils/firewallSimulator'

import { intersectRanges, mergeRanges, readScope, ruleKey, strings } from './firewallCoverage'
import type { RulePointer } from './firewallCoverage'
import type { InspectedRule, PolicyInspection } from './simulatorInspection'

export interface Region {
  source: Range[]
  destination: Range[]
  service: Range[]
}

export interface Step {
  detail: InspectedRule
  action: SimulatorAction
  ordinal: number
}

export interface FlowRow extends Step {
  regions: Region[]
  alternatives?: Step[]
}

export interface TrafficFlow {
  input: Region
  names: Map<number, string>
  indexed: Set<string>
  tags: Map<string, string>
  opposite: FlowRow[]
  same: FlowRow[]
  here: FlowRow
  unclear: FlowRow[]
  earlier: Candidate[]
}

export type FlowBranch = 'opposite' | 'conflict' | 'same' | 'unclear' | 'here'

export interface FlowPoint {
  source: number
  destination: number
  service: number
}

interface TraceStep extends Step {
  status: 'match' | 'possible' | 'miss' | 'unreached' | 'empty' | 'omitted'
  misses: ('source' | 'destination' | 'protocol' | 'port' | 'earlier target')[]
}

const ipv4Size = 2 ** 32
const anyIp: Range[] = [[0, ipv4Size - 1]]
const allPorts: Range[] = [[1, 65535]]
const stride = 65536
const network = ['TCP', 'UDP', 'ICMP']
const application = ['HTTP', 'HTTPS', 'MSSQL']
export const maxRegions = 4096

// Inputs are sorted, disjoint ranges. Keep whole ranges even for large IP groups.
export function difference(left: Range[], right: Range[]): Range[] {
  const ranges: Range[] = []
  let index = 0
  for (const [low, high] of left) {
    let cursor = low
    while ((right[index]?.[1] ?? Infinity) < cursor) {
      index++
    }
    for (let i = index; i < right.length; i++) {
      const other = right[i]
      if (!other || other[0] > high) {
        break
      }
      if (cursor < other[0]) {
        ranges.push([cursor, other[0] - 1])
      }
      cursor = other[1] + 1
    }
    if (cursor <= high) {
      ranges.push([cursor, high])
    }
  }
  return ranges
}

const publicIps = difference(
  anyIp,
  mergeRanges(privateNetworks.map((value) => addressRange(value))),
)

// Subtract the hit one axis at a time so the remaining regions cannot overlap.
function split(region: Region, rule: Region, rest: Region[]): Region | undefined {
  const hit = { ...region }
  for (const axis of ['service', 'source', 'destination'] as const) {
    hit[axis] = intersectRanges(region[axis], rule[axis])
    if (hit[axis].length === 0) {
      rest.push(region)
      return undefined
    }
  }
  const part = { ...region }
  for (const axis of ['source', 'destination', 'service'] as const) {
    const outside = difference(region[axis], hit[axis])
    if (outside.length > 0) {
      rest.push({ ...part, [axis]: outside })
    }
    part[axis] = hit[axis]
  }
  return hit
}

function scopeOf(detail: InspectedRule) {
  return readScope(
    detail.rule,
    detail.source.map((item) => item.pattern),
    detail.destination.map((item) => item.pattern),
  )
}

// Encode each protocol in its own port interval. ICMP has a single portless point.
function services(scope: ReturnType<typeof scopeOf>['scope'], app: boolean, ports: Range[]) {
  const ranges: Range[] = []
  for (const protocol of scope.protocols) {
    if (protocol.includes(':')) {
      const [kind, port] = protocol.split(':')
      const point = application.indexOf(kind?.toUpperCase() ?? '') * stride + Number(port)
      ranges.push([point, point])
    } else if (app && protocol !== 'TCP') {
      continue
    } else if (protocol === 'ICMP') {
      ranges.push([2 * stride + 1, 2 * stride + 1])
    } else {
      const offsets = app ? [0, stride, 2 * stride] : [network.indexOf(protocol) * stride]
      for (const offset of offsets) {
        for (const [start, end] of ports) {
          ranges.push([offset + start, offset + end])
        }
      }
    }
  }
  return mergeRanges(ranges)
}

function coversName(outer: string, inner: string) {
  return (
    outer === inner ||
    outer === globalServiceTag(inner) ||
    (outer.startsWith('*') && inner.endsWith(outer.slice(1)))
  )
}

const trailingDot = /\.$/u
function targets(detail: InspectedRule) {
  const hosts = strings(detail.rule, 'targetFqdns').map((host) =>
    host.toLowerCase().replace(trailingDot, ''),
  )
  return [...hosts, ...namedRuleTargets(detail.rule)]
}

function prepare(step: Step, app: boolean) {
  const { detail } = step
  const { scope, inputError, targetError } = scopeOf(detail)
  const missingSource = detail.from.some((part) => part.missing === true)
  const missingTarget = detail.to.some((part) => part.missing === true)
  const badPorts = strings(detail.rule, 'destinationPorts').some((port) => !portRange(port))
  const names = targets(detail)
  const sourceUnknown =
    missingSource ||
    (inputError !== undefined &&
      (!badPorts ||
        scope.source.length === 0 ||
        detail.source.some((item) => !addressRange(item.pattern))))
  const unknown = sourceUnknown || missingTarget || badPorts
  const address = detail.rule.ruleType === 'Application' ? [] : scope.destination
  const dynamic = missingTarget || (targetError !== undefined && names.length === 0)
  return {
    step,
    names,
    unknown,
    dynamic,
    address,
    source: sourceUnknown ? anyIp : scope.source,
    service: services(scope, app, badPorts ? allPorts : scope.ports),
  }
}
type Prepared = ReturnType<typeof prepare>
interface Candidate extends Prepared {
  skipped?: 'empty' | 'omitted'
  reach?: { known?: Region; maybe: Region }
}

function nameBounds(name: string) {
  return name.startsWith('serviceTag:') && PUBLIC_SERVICE_TAG.test(name.slice(11))
    ? publicIps
    : anyIp
}

// A named point represents the pattern outside its more-specific subpatterns.
function namedPoints(target: Prepared, earlier: Prepared[]) {
  const names = new Set(target.names)
  const wildcard = difference(anyIp, target.address).length === 0
  for (const item of earlier) {
    if (
      target.step.detail.rule.ruleType === 'Application' &&
      item.step.detail.rule.ruleType !== 'Application'
    ) {
      continue
    }
    for (const name of item.names) {
      if (wildcard || target.names.some((outer) => coversName(outer, name))) {
        names.add(name)
      }
    }
  }
  return new Map(Array.from(names, (name, i) => [ipv4Size + 1 + 2 * i, name]))
}

function regionsFor(item: Prepared, flow: TrafficFlow) {
  const { names, indexed } = flow
  const certain = [...item.address]
  const uncertain: Range[] = []
  for (const [point, name] of names) {
    const bounds = nameBounds(name)
    if (
      item.names.some((outer) => coversName(outer, name)) ||
      difference(bounds, item.address).length === 0
    ) {
      certain.push([point, point])
    } else if (
      item.dynamic ||
      intersectRanges(bounds, item.address).length > 0 ||
      // A point excludes its known subpatterns. Other DNS names and tags can
      // resolve to the same IP, even when both names have points in the diagram.
      item.names.some(
        (other) =>
          (name.includes(':') || other.includes(':')) &&
          !(indexed.has(other) && coversName(name, other)),
      )
    ) {
      uncertain.push([point, point])
    }
  }
  if (item.dynamic) {
    uncertain.push(...anyIp)
  } else if (flow.here.detail.rule.ruleType !== 'Application') {
    for (const name of item.names) {
      if (!indexed.has(name)) {
        uncertain.push(...nameBounds(name))
      }
    }
  }
  const base = { source: item.source, service: item.service }
  const known = { ...base, destination: certain }
  const maybe = {
    ...base,
    destination: mergeRanges(item.unknown ? [...certain, ...uncertain] : uncertain),
  }
  return { known: item.unknown ? undefined : known, maybe }
}

// A possible match can fall through only if its targets missed, unless another
// condition (such as an unresolved source IP group) could explain the miss.
function remainingMatch(
  flow: TrafficFlow,
  item: Candidate,
  maybe: Region,
  pending: Prepared[],
): Region {
  if (pending.length === 0 || maybe.destination.length === 0 || item.dynamic) {
    return maybe
  }
  const missed = pending.filter((other) => !other.unknown)
  const names = item.names.filter(
    (name) => !missed.some((other) => other.names.some((outer) => coversName(outer, name))),
  )
  const excluded =
    item.address.length > 0 ? mergeRanges(missed.flatMap((other) => other.address)) : []
  if (excluded.length === 0 && names.length === item.names.length) {
    return maybe
  }
  const address = difference(item.address, excluded)
  return regionsFor({ ...item, names, address }, flow).maybe
}

export function sameOutcome(left: Step, right: Step): boolean {
  if (right.action === 'DNAT') {
    return left.detail.translation === right.detail.translation
  }
  return (left.action === 'Deny') === (right.action === 'Deny')
}

export function stepsOf(row: FlowRow): Step[] {
  return [row, ...(row.alternatives ?? [])]
}

export function flowBranch(steps: Step[], here: Step): FlowBranch {
  const differing = steps.filter((step) => !sameOutcome(step, here)).length
  if (differing > 0) {
    return differing === steps.length ? 'opposite' : 'conflict'
  }
  if (steps.at(-1)?.detail !== here.detail) {
    return 'same'
  }
  return steps.length > 1 ? 'unclear' : 'here'
}

// Join paths only when two whole axes are identical. Taking three independent
// unions would invent combinations of addresses and services.
export function coalesce(regions: Region[]): Region[] {
  let parts = regions
  let size
  do {
    size = parts.length
    for (const [axis, left, right] of [
      ['source', 'destination', 'service'],
      ['destination', 'source', 'service'],
      ['service', 'source', 'destination'],
    ] as const) {
      if (parts.length < 2) {
        break
      }
      const groups = Map.groupBy(parts, (r) => JSON.stringify([r[left], r[right]]))
      parts = []
      for (const items of groups.values()) {
        const first = items[0]
        if (first) {
          parts.push(
            items.length === 1
              ? first
              : { ...first, [axis]: mergeRanges(items.flatMap((item) => item[axis])) },
          )
        }
      }
    }
  } while (parts.length < size)
  return parts
}

interface Cell {
  region: Region
  pending: Prepared[]
}

export function trafficFlow(
  target: InspectedRule,
  collections: PolicyInspection['byId'],
  omit?: RulePointer,
): TrafficFlow | undefined {
  const app = target.rule.ruleType === 'Application'
  const omitted = omit && ruleKey(omit)
  const order: Candidate[] = []
  let current: Prepared | undefined
  for (const { collection, ordinal, rules } of collections.values()) {
    for (const detail of rules) {
      const step = { detail, ordinal, action: collection.action }
      if (detail.collectionId === target.collectionId && detail.ruleIndex === target.ruleIndex) {
        current = prepare(step, app)
        break
      }
      const candidate: Candidate = prepare(step, app)
      if (
        [...detail.from, ...detail.to].some(
          (part) => part.groupId !== undefined && part.missing !== true && part.values.length === 0,
        )
      ) {
        candidate.skipped = 'empty'
      } else if (ruleKey(detail) === omitted) {
        candidate.skipped = 'omitted'
      }
      // A matching host is not enough when the rule also restricts the resolved address.
      candidate.unknown ||= detail.rule.ruleType === 'Application' && detail.destination.length > 0
      order.push(candidate)
    }
    if (current) {
      break
    }
  }
  if (!current || current.unknown || current.dynamic) {
    return undefined
  }
  // Keep an omitted rule's names so that destination points stay the same in a preview.
  const earlier = order.filter((item) => item.skipped !== 'empty')
  const names = namedPoints(current, earlier)
  if (names.size > maxRegions) {
    return undefined
  }
  const indexed = new Set(names.values())
  const tags = new Map<string, string>()
  if (indexed.size > 0) {
    for (const { step } of [current, ...earlier]) {
      for (const tag of strings(step.detail.rule, 'destinationAddresses')) {
        const key = `serviceTag:${tag.toLowerCase()}`
        if (indexed.has(key) && !tags.has(key)) {
          tags.set(key, tag)
        }
      }
    }
  }
  const input: Region = {
    source: current.source,
    destination: [...current.address, ...Array.from(names.keys(), (key): Range => [key, key])],
    service: current.service,
  }
  const here: FlowRow = { ...current.step, regions: [] }
  const flow: TrafficFlow = {
    input,
    names,
    indexed,
    tags,
    opposite: [],
    same: [],
    here,
    unclear: [],
    earlier: order,
  }
  const conditional = new Map<string, FlowRow>()
  let count = 0
  function decide({ region, pending }: Cell, row: FlowRow) {
    count++
    const first = pending[0]
    if (!first) {
      row.regions.push(region)
      return
    }

    // Only coalesce paths with the same possible first matches AND the same fallback.
    const steps = pending.map((item) => item.step)
    steps.push({ detail: row.detail, action: row.action, ordinal: row.ordinal })
    const key = steps.map((step) => `${step.ordinal}.${step.detail.ruleIndex}`).join('/')
    const existing = conditional.get(key)
    if (existing) {
      existing.regions.push(region)
      return
    }
    const candidate = { ...first.step, alternatives: steps.slice(1), regions: [region] }
    conditional.set(key, candidate)
    if (row === here || pending.some((item) => !sameOutcome(item.step, row))) {
      flow.unclear.push(candidate)
    } else {
      const lane = sameOutcome(row, here) ? flow.same : flow.opposite
      lane.push(candidate)
    }
  }

  let open: Cell[] = [{ region: input, pending: [] }]
  for (const item of earlier) {
    if (open.length === 0) {
      break
    }
    if (item.skipped) {
      continue
    }
    const { known, maybe } = regionsFor(item, flow)
    item.reach = { known, maybe }
    const row: FlowRow = { ...item.step, regions: [] }
    const next: Cell[] = []
    for (const { region, pending } of open) {
      const rest: Region[] = []
      if (known) {
        const hit = split(region, known, rest)
        if (hit) {
          decide({ region: hit, pending }, row)
        }
      } else {
        rest.push(region)
      }
      for (const leftover of rest) {
        const candidate = remainingMatch(flow, item, maybe, pending)
        if (candidate.destination.length === 0) {
          next.push({ region: leftover, pending })
          continue
        }
        const clear: Region[] = []
        const possible = split(leftover, candidate, clear)
        if (possible) {
          next.push({ region: possible, pending: [...pending, item] })
        }
        for (const part of clear) {
          next.push({ region: part, pending })
        }
      }
      if (count + next.length > maxRegions) {
        return undefined
      }
    }
    if (row.regions.length > 0) {
      const lane = sameOutcome(row, here) ? flow.same : flow.opposite
      lane.push(row)
    }
    open = next
  }
  for (const cell of open) {
    decide(cell, here)
  }
  for (const row of [...flow.opposite, ...flow.same, here, ...flow.unclear]) {
    row.regions = coalesce(row.regions)
  }
  return flow
}

export function holds(ranges: Range[], point: number): boolean {
  return ranges.some(([low, high]) => low <= point && point <= high)
}

function reaches(region: Region, at: FlowPoint) {
  return (
    holds(region.source, at.source) &&
    holds(region.destination, at.destination) &&
    holds(region.service, at.service)
  )
}

function missesOf(item: Candidate, at: FlowPoint) {
  const misses: TraceStep['misses'] = []
  if (!holds(item.source, at.source)) {
    misses.push('source')
  }
  if (
    !holds(item.reach?.known?.destination ?? [], at.destination) &&
    !holds(item.reach?.maybe.destination ?? [], at.destination)
  ) {
    misses.push('destination')
  }
  if (!holds(item.service, at.service)) {
    const protocol = Math.floor(at.service / stride)
    const sameProtocol = item.service.some(
      ([low, high]) =>
        Math.floor(low / stride) <= protocol && Math.floor(high / stride) >= protocol,
    )
    misses.push(sameProtocol ? 'port' : 'protocol')
  }
  return misses.length > 0 ? misses : (['earlier target'] satisfies TraceStep['misses'])
}

export function traceConnection(
  flow: TrafficFlow,
  at: FlowPoint,
): { steps: TraceStep[]; branch: FlowBranch } {
  const pending: Candidate[] = []
  let winner: Step | undefined
  function evaluate(item: Candidate): Pick<TraceStep, 'status' | 'misses'> {
    if (item.skipped === 'omitted') {
      return { status: 'omitted', misses: [] }
    }
    if (winner) {
      return { status: 'unreached', misses: [] }
    }
    if (item.skipped) {
      return { status: item.skipped, misses: [] }
    }
    if (item.reach?.known && reaches(item.reach.known, at)) {
      winner = item.step
      return { status: 'match', misses: [] }
    }
    if (item.reach && reaches(remainingMatch(flow, item, item.reach.maybe, pending), at)) {
      pending.push(item)
      return { status: 'possible', misses: [] }
    }
    return { status: 'miss', misses: missesOf(item, at) }
  }
  const steps: TraceStep[] = flow.earlier.map((item) => ({ ...item.step, ...evaluate(item) }))
  steps.push({ ...flow.here, status: winner ? 'unreached' : 'match', misses: [] })
  const deciding = [...pending.map((item) => item.step), winner ?? flow.here]
  return { steps, branch: flowBranch(deciding, flow.here) }
}

export function ipv4(value: number): string {
  return [24, 16, 8, 0].map((bits) => (value >>> bits) & 255).join('.')
}

export function formatAddress([start, end]: Range): string {
  if (start === end) {
    return ipv4(start)
  }
  const size = end - start + 1
  const prefix = 32 - Math.log2(size)
  if (prefix === 0) {
    return 'Any IPv4'
  }
  return Number.isInteger(prefix) && start % size === 0
    ? `${ipv4(start)}/${prefix}`
    : `${ipv4(start)}–${ipv4(end)}`
}

export function serviceProtocol(point: number, app: boolean): string {
  return (app ? application : network)[Math.floor(point / stride)] ?? ''
}

export function formatService([start, end]: Range, app: boolean): string {
  const name = serviceProtocol(start, app)
  if (name === 'ICMP') {
    return name
  }
  const low = start % stride
  const high = end % stride
  if (low === high) {
    return `${name} ${low}`
  }
  const ports = low === 1 && high === 65535 ? 'all ports' : `${low}–${high}`
  return `${name} ${ports}`
}

function targetLabel(flow: TrafficFlow, name: string) {
  return flow.tags.get(name) ?? name.slice(name.indexOf(':') + 1)
}

// Name one destination and the more specific targets that it leaves out.
export function destinationName(
  flow: TrafficFlow,
  range: Range,
  others: Range[] = difference(flow.input.destination, [range]),
  limit = Infinity,
): string {
  const name = flow.names.get(range[0])
  const value = name === undefined ? formatAddress(range) : targetLabel(flow, name)
  const excluded = others
    .flatMap(([point]) => flow.names.get(point) ?? [])
    .filter((other) => name === undefined || coversName(name, other))
  const [first] = excluded
  if (first === undefined) {
    return value
  }
  const list =
    excluded.length > limit
      ? `${excluded.length} other targets`
      : excluded.map((other) => targetLabel(flow, other)).join(', ')
  if (name !== undefined || range[0] !== range[1]) {
    return `${value} except ${list}`
  }
  return excluded.length === 1 && first.startsWith('dns:')
    ? `${value} unless ${list} resolves to it`
    : `${value} if not in ${list}`
}

function destinations(flow: TrafficFlow, ranges: Range[]) {
  const extra = difference(flow.input.destination, ranges)
  const first = flow.input.destination[0]
  if (
    first?.[0] === 0 &&
    first[1] === ipv4Size - 1 &&
    ranges.length > 1 &&
    ranges.every((range) => range[1] < ipv4Size) &&
    extra.length <= 2
  ) {
    const exceptions = extra.map((range) => destinationName(flow, range, []))
    return [`Any IPv4 except ${exceptions.join(', ')}`]
  }
  return ranges.map((range) => destinationName(flow, range, extra))
}

export function pathFields(
  flow: TrafficFlow,
  region: Region,
): { label: string; values: string[] }[] {
  const app = flow.here.detail.rule.ruleType === 'Application'
  const fields = []
  if (difference(flow.input.source, region.source).length > 0) {
    fields.push({ label: 'From', values: region.source.map((range) => formatAddress(range)) })
  }
  if (difference(flow.input.destination, region.destination).length > 0) {
    fields.push({ label: 'To', values: destinations(flow, region.destination) })
  }
  if (difference(flow.input.service, region.service).length > 0) {
    fields.push({ label: 'Via', values: region.service.map((range) => formatService(range, app)) })
  }
  return fields
}

const exampleAddresses = difference(
  anyIp,
  mergeRanges(
    ['0.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '224.0.0.0/3'].map((value) =>
      addressRange(value),
    ),
  ),
)

// Prefer a usable host over the network address and reserved ranges.
export function exampleAddress(ranges: Range[]): number | undefined {
  const first = intersectRanges(ranges, exampleAddresses)[0] ?? ranges[0]
  if (!first) {
    return undefined
  }
  const [low, high] = first
  return low < high ? low + 1 : low
}

export function exampleService([low, high]: Range): number {
  const base = Math.floor(low / stride) * stride
  return [443, 80].map((port) => base + port).find((point) => low <= point && point <= high) ?? low
}
