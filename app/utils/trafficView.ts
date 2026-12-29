import type { SimulatorAction } from '#shared/types/firewallSimulator'
import type { FirewallRange as Range } from '#shared/utils/firewallSimulator'
import { addressRange } from '#shared/utils/firewallSimulator'

import { intersectRanges, mergeRanges, strings } from './firewallCoverage'
import type { RulePointer } from './firewallCoverage'
import type { InspectedRule, PolicyInspection } from './simulatorInspection'
import { addressSummary } from './simulatorPresentation'
import {
  coalesce,
  destinationName,
  difference,
  flowBranch,
  formatService,
  holds,
  sameOutcome,
  serviceProtocol,
  stepsOf,
} from './trafficFlow'
import type { FlowBranch, FlowRow, Region, Step, TrafficFlow } from './trafficFlow'

export interface FlowView {
  source: string
  destination: number
  service: number
  branch?: FlowBranch
  page: number
  paths: Record<string, number | undefined>
  trace?: { source: number; service: number; omit?: RulePointer; all: boolean }
}

export interface FlowOrigin {
  detail: InspectedRule
  view: FlowView
  link: string
}

interface FlowChoice {
  range: Range
  branch: FlowBranch
  weight: number
}

export interface FlowSlice {
  row: FlowRow
  source: Range[]
}

export interface FlowGroup {
  branch: FlowBranch
  slices: FlowSlice[]
  count: number
}

const branches: FlowBranch[] = ['opposite', 'conflict', 'same', 'unclear', 'here']

export const flowTones = {
  opposite: 'warning',
  conflict: 'warning',
  same: 'neutral',
  unclear: 'neutral',
  here: 'primary',
} as const

export function isAffected(branch: FlowBranch): boolean {
  return branch === 'opposite' || branch === 'conflict'
}

export function flowIcons(action: SimulatorAction): Record<FlowBranch, string> {
  return {
    opposite: action === 'Allow' ? 'i-lucide-circle-stop' : 'i-lucide-arrow-up-right',
    conflict: 'i-lucide-circle-help',
    same: action === 'Deny' ? 'i-lucide-circle-stop' : 'i-lucide-corner-down-right',
    unclear: 'i-lucide-circle-help',
    here: 'i-lucide-shield',
  }
}

export function flowTitles(action: SimulatorAction): Record<FlowBranch, string> {
  return {
    Deny: {
      opposite: 'Bypasses deny',
      conflict: 'May bypass',
      same: 'Blocked earlier',
      unclear: 'Blocked either way',
      here: 'Blocked here',
    },
    Allow: {
      opposite: 'Blocked earlier',
      conflict: 'May be blocked',
      same: 'Allowed earlier',
      unclear: 'Allowed either way',
      here: 'Allowed here',
    },
    DNAT: {
      opposite: 'Translated elsewhere',
      conflict: 'May translate elsewhere',
      same: 'Translated earlier',
      unclear: 'Translated either way',
      here: 'Translated here',
    },
  }[action]
}

export function stepNumber(
  { ordinal, detail }: Pick<Step, 'ordinal' | 'detail'>,
  collections: PolicyInspection['byId'],
): string {
  const single = collections.get(detail.collectionId)?.rules.length === 1
  return single ? `#${ordinal}` : `#${ordinal}.${detail.ruleIndex + 1}`
}

export function matchCondition(detail: InspectedRule): string {
  if (detail.limit && detail.limit.label !== 'Compared by target name only') {
    return detail.limit.reason
  }
  const dns = strings(detail.rule, 'destinationFqdns')
  if (dns.length === 1 && detail.to.length === 1) {
    return `If ${dns[0]} resolves to the destination IP`
  }
  return `If the destination matches ${addressSummary(detail.to)}`
}

export function flowHeadline(
  action: SimulatorAction,
  groups: FlowGroup[],
  service: string,
): { title: string; hint: string } {
  const count = (branch: FlowBranch) => groups.find((group) => group.branch === branch)?.count ?? 0
  const sure = count('opposite')
  const maybe = count('conflict')
  const words = {
    Deny: {
      sure: sure === 1 ? 'bypasses this deny' : 'bypass this deny',
      maybe: 'may bypass',
      none: 'No bypass on',
    },
    Allow: {
      sure: sure === 1 ? 'is blocked earlier' : 'are blocked earlier',
      maybe: 'may be blocked',
      none: 'No earlier block on',
    },
    DNAT: {
      sure: sure === 1 ? 'translates elsewhere' : 'translate elsewhere',
      maybe: 'may translate elsewhere',
      none: 'No conflicting translation on',
    },
  }[action]
  if (sure > 0) {
    return {
      title: `${sourceCount(sure)} ${words.sure}`,
      hint: maybe > 0 ? `${formatCount(maybe)} more ${words.maybe}` : '',
    }
  }
  return {
    title: maybe > 0 ? `${sourceCount(maybe)} ${words.maybe}` : `${words.none} ${service}`,
    hint: '',
  }
}

export function countAddresses(ranges: Range[]): number {
  return ranges.reduce((total, [low, high]) => total + high - low + 1, 0)
}

export function formatCount(count: number): string {
  return count < 100_000
    ? count.toLocaleString('en-US')
    : count.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 })
}

function sourceCount(count: number) {
  return `${formatCount(count)} ${count === 1 ? 'IP' : 'IPs'}`
}

export function formatShare(count: number, total: number): string {
  const share = (100 * count) / total
  if (share < 0.1) {
    return '<0.1%'
  }
  if (share > 99.9 && count < total) {
    return '>99.9%'
  }
  return `${Number(share.toFixed(1))}%`
}

function resolve(values: string[]) {
  return mergeRanges(values.map((value) => addressRange(value)))
}

export function flowSources(
  detail: InspectedRule,
): { value: string; label: string; ranges: Range[] }[] {
  const sources = [
    {
      value: 'all',
      label: detail.from[0]?.values[0] === '*' ? 'Any IPv4' : addressSummary(detail.from),
      ranges: resolve(detail.from.flatMap((part) => part.values)),
    },
  ]
  if (detail.from.length === 1 && detail.from[0]?.values.length === 1) {
    return sources
  }
  if (detail.from.length > 1) {
    for (const [index, part] of detail.from.entries()) {
      if (part.groupId !== undefined) {
        sources.push({ value: `${index}`, label: part.label, ranges: resolve(part.values) })
      }
    }
  }
  const values = new Set(detail.from.flatMap((part) => part.values))
  for (const value of values) {
    sources.push({ value: `ip:${value}`, label: value, ranges: resolve([value]) })
  }
  return sources
}

function severity(branch: FlowBranch) {
  return -branches.indexOf(branch)
}

// Split an axis only where the decision changes, so one choice stands for every value in it.
export function flowChoices(
  flow: TrafficFlow,
  sources: Range[],
  destination?: number,
): FlowChoice[] {
  const axis = destination === undefined ? 'destination' : 'service'
  const parts: { row: FlowRow; branch: FlowBranch; region: Region }[] = []
  const edges = new Map<number, { add: number[]; remove: number[] }>()
  const edge = (point: number) => {
    const entry = edges.get(point) ?? { add: [], remove: [] }
    edges.set(point, entry)
    return entry
  }
  for (const row of [...flow.opposite, ...flow.same, ...flow.unclear, flow.here]) {
    const branch = flowBranch(stepsOf(row), flow.here)
    for (const region of row.regions) {
      const source = intersectRanges(region.source, sources)
      if (
        source.length === 0 ||
        (destination !== undefined && !holds(region.destination, destination))
      ) {
        continue
      }
      const id = parts.length
      parts.push({
        row,
        branch,
        region: { source, destination: [], service: axis === 'service' ? [] : region.service },
      })
      for (const [low, high] of region[axis]) {
        edge(low).add.push(id)
        edge(high + 1).remove.push(id)
      }
    }
  }
  const choices: (FlowChoice & { key: string })[] = []
  const active = new Set<number>()
  const points = [...edges].toSorted(([a], [b]) => a - b)
  for (const [index, [low, { add, remove }]] of points.entries()) {
    for (const id of remove) {
      active.delete(id)
    }
    for (const id of add) {
      active.add(id)
    }
    const high = (points[index + 1]?.[0] ?? low) - 1
    if (active.size === 0) {
      continue
    }
    const current = [...active].flatMap((id) => parts[id] ?? [])
    const key = Array.from(Map.groupBy(current, (part) => part.row).values(), (items) => {
      const first = items[0]
      const steps = first ? stepsOf(first.row) : []
      return JSON.stringify([
        steps.map((step) => [step.ordinal, step.detail.ruleIndex]),
        coalesce(items.map((item) => item.region))
          .map((region) => JSON.stringify(region))
          .toSorted(),
      ])
    })
      .toSorted()
      .join('|')
    const last = choices.at(-1)
    if (last?.key === key && last.range[1] === low - 1) {
      last.range = [last.range[0], high]
      continue
    }
    const worst = current.reduce((a, b) => (severity(b.branch) > severity(a.branch) ? b : a))
    const weight = current
      .filter(({ branch }) => branch === worst.branch)
      .reduce((sum, { region }) => sum + countAddresses(region.source), 0)
    choices.push({ range: [low, high], branch: worst.branch, weight, key })
  }
  return choices
}

export function choiceAt(choices: FlowChoice[], point: number): FlowChoice | undefined {
  return choices.find(({ range }) => range[0] <= point && point <= range[1])
}

function worstChoice(choices: FlowChoice[]) {
  return choices.toSorted(
    (a, b) => severity(b.branch) - severity(a.branch) || b.weight - a.weight,
  )[0]
}

export function initialView(flow: TrafficFlow): FlowView {
  const target = worstChoice(flowChoices(flow, flow.input.source))?.range[0] ?? 0
  const service = worstChoice(flowChoices(flow, flow.input.source, target))?.range[0] ?? 0
  return { source: 'all', destination: target, service, page: 0, paths: {} }
}

// Keep a service that shows a problem in the new scope, otherwise move to the worst one.
export function affectedService(
  flow: TrafficFlow,
  sources: Range[],
  destination: number,
  service: number,
): number {
  const choices = flowChoices(flow, sources, destination)
  const current = choiceAt(choices, service)
  const worst = worstChoice(choices)
  return worst && isAffected(worst.branch) && !(current && isAffected(current.branch))
    ? worst.range[0]
    : service
}

// The rule to blame is the first one that changes the outcome, not an earlier possible match
// with the same outcome.
export function mainStep<T extends Step>(steps: T[], here: Step): T | undefined {
  return steps.find((step) => !sameOutcome(step, here)) ?? steps[0]
}

// A conditional path only reaches the reviewed rule when it ends there.
export function reachesHere(flow: TrafficFlow, rows: FlowRow[]): boolean {
  return rows.some(
    (row) => row.regions.length > 0 && stepsOf(row).at(-1)?.detail === flow.here.detail,
  )
}

// Regions never overlap, so their source counts add up for one destination and service.
export function flowGroups(
  flow: TrafficFlow,
  sources: Range[],
  destination: number,
  service: number,
): FlowGroup[] {
  const groups = new Map<FlowBranch, FlowGroup>()
  for (const row of [...flow.opposite, ...flow.same, ...flow.unclear, flow.here]) {
    const source = mergeRanges(
      row.regions
        .filter(
          (region) => holds(region.destination, destination) && holds(region.service, service),
        )
        .flatMap((region) => intersectRanges(region.source, sources)),
    )
    if (source.length === 0) {
      continue
    }
    const branch = flowBranch(stepsOf(row), flow.here)
    const group = groups.get(branch) ?? { branch, slices: [], count: 0 }
    group.slices.push({ row, source })
    group.count += countAddresses(source)
    groups.set(branch, group)
  }
  return branches.flatMap((branch) => groups.get(branch) ?? [])
}

// Explain why a rule's effective range is smaller than its configured range.
export function decidedBefore(
  flow: TrafficFlow,
  slice: FlowSlice,
  groups: FlowGroup[],
  sources: Range[],
): { step: Step; ranges: Range[] }[] {
  const index = flow.earlier.findIndex((item) => item.step.detail === slice.row.detail)
  const own = flow.earlier[index]
  if (!own || slice.row.alternatives) {
    return []
  }
  const lost = difference(intersectRanges(own.source, sources), slice.source)
  const before = new Set(flow.earlier.slice(0, index).map((item) => item.step.detail))
  return groups
    .flatMap((group) => group.slices)
    .filter(({ row }) => !row.alternatives && before.has(row.detail))
    .map(({ row, source }) => ({ step: row, ranges: intersectRanges(lost, source) }))
    .filter(({ ranges }) => ranges.length > 0)
}

export function flowSegments(groups: FlowGroup[]): { range: Range; branch: FlowBranch }[] {
  const segments: { range: Range; branch: FlowBranch }[] = []
  const parts = groups.flatMap(({ branch, slices }) =>
    slices.flatMap(({ source }) => source.map((range) => ({ range, branch }))),
  )
  for (const part of parts.toSorted((a, b) => a.range[0] - b.range[0])) {
    const last = segments.at(-1)
    if (last?.branch === part.branch && last.range[1] === part.range[0] - 1) {
      last.range = [last.range[0], part.range[1]]
    } else {
      segments.push({ ...part })
    }
  }
  return segments
}

// Step across the closest boundary on either side where the outcome changes.
export function outcomeChanges(
  segments: { range: Range; branch: FlowBranch }[],
  address: number,
): { current?: (typeof segments)[number]; previous?: number; next?: number } {
  const index = segments.findIndex(({ range }) => holds([range], address))
  const current = segments[index]
  if (!current) {
    return {}
  }
  const differs = ({ branch }: { branch: FlowBranch }) => branch !== current.branch
  return {
    current,
    previous: segments.slice(0, index).findLast((item) => differs(item))?.range[1],
    next: segments.slice(index).find((item) => differs(item))?.range[0],
  }
}

// Map a slider over several disjoint ranges to their addresses and back.
export function addressAt(ranges: Range[], offset: number): number {
  let rest = offset
  for (const [low, high] of ranges) {
    if (rest <= high - low) {
      return low + rest
    }
    rest -= high - low + 1
  }
  return ranges.at(-1)?.[1] ?? 0
}

export function addressOffset(ranges: Range[], address: number): number {
  return (
    countAddresses(ranges.filter(([, high]) => high < address)) +
    Math.max(0, address - (ranges.find(([, high]) => high >= address)?.[0] ?? address))
  )
}

interface ChoiceItem {
  value: string
  label: string
  branch: FlowBranch
}

export function targetName(flow: TrafficFlow, range: Range): string {
  return destinationName(flow, range, undefined, 2)
}

export function targetItems(flow: TrafficFlow, choices: FlowChoice[]): ChoiceItem[] {
  return choices.map(({ range, branch }) => ({
    value: String(range[0]),
    label: targetName(flow, range),
    branch,
  }))
}

export function serviceItems(
  choices: FlowChoice[],
  app: boolean,
): { label: string; items: ChoiceItem[] } {
  const protocols = new Set(choices.map(({ range }) => serviceProtocol(range[0], app)))
  const [protocol] = protocols
  const shared = protocols.size === 1 && protocol !== 'ICMP' ? protocol : undefined
  return {
    label: shared === undefined ? 'Protocol / port' : `${shared} port`,
    items: choices.map(({ range, branch }) => {
      const label = formatService(range, app)
      const port = shared === undefined ? label : label.slice(shared.length + 1)
      return {
        value: String(range[0]),
        label: port === 'all ports' ? 'All ports' : port,
        branch,
      }
    }),
  }
}
