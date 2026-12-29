import type {
  FirewallSimulationResult,
  SimulationTraceEntry,
  SimulatorIpGroup,
  SimulatorRule,
} from '#shared/types/firewallSimulator'
import { firewallResourceKey } from '#shared/utils/firewallSimulator'

export function resourceName(id: string): string {
  return id.split('/').findLast((part) => part.length > 0) ?? id
}
export function verificationTone(
  verification: string,
  defaultTone: 'success' | 'warning' | 'error',
): 'success' | 'warning' | 'error' {
  if (verification === 'Pass') {
    return 'success'
  }
  if (verification === 'Fail') {
    return 'error'
  }
  return defaultTone
}

export function simulatorReason(reason: string, missingGroupIds: readonly string[]): string {
  return missingGroupIds.reduce((text, id) => text.replaceAll(id, resourceName(id)), reason)
}

export function simulatorResultPresentation(result: FirewallSimulationResult | null): {
  tone: 'warning' | 'error' | 'success'
  label: string
} {
  if (result?.verdict === 'Indeterminate') {
    return {
      tone: 'warning',
      label: result.cause === 'infrastructure' ? 'No configured rule matched' : 'Indeterminate',
    } as const
  }
  if (result?.verdict === 'Deny') {
    if (result.cause === 'unresolved-rule') {
      return { tone: 'error', label: 'Deny' }
    }
    const label = result.trace.some((entry) => entry.status === 'match')
      ? 'Deny by configured rules'
      : 'Deny (default)'
    return { tone: 'error', label } as const
  }
  return {
    tone: 'success',
    label: result?.verdict === 'DNAT' ? 'Allow and translate (DNAT)' : 'Allow by configured rules',
  } as const
}

export function simulatorCollectionState(
  entries: readonly SimulationTraceEntry[] | undefined,
): string {
  if (entries?.some((entry) => entry.status === 'unknown') === true) {
    return 'Unresolved'
  }
  if (entries?.some((entry) => entry.status === 'match') === true) {
    return 'Matching rule'
  }
  if (
    entries !== undefined &&
    entries.length > 0 &&
    entries.every((entry) => entry.status === 'skipped')
  ) {
    return 'Skipped'
  }
  return (entries?.length ?? 0) > 0 ? 'No match' : 'Not reached'
}

export const SIMULATOR_TRACE_LABELS = {
  match: 'Match',
  'no-match': 'No match',
  unknown: 'Unresolved',
  skipped: 'Skipped',
}

function simulatorDisplayValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => simulatorDisplayValue(item)).join(', ')
  }
  if (value === undefined || value === null || value === '') {
    return '—'
  }
  if (typeof value === 'object') {
    return JSON.stringify(value)
  }
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return `${value}`
  }
  return JSON.stringify(value)
}

export interface AddressPart {
  label: string
  values: string[]
  groupId?: string
  missing?: boolean
}

export function simulatorAddresses(
  rule: SimulatorRule,
  groupsById: ReadonlyMap<string, SimulatorIpGroup>,
  side: 'source' | 'destination',
): AddressPart[] {
  const fields = rule.properties
  const parts: AddressPart[] = []
  function add(key: string, label: string) {
    const values = fields[key]
    if (Array.isArray(values) && values.length > 0) {
      parts.push({ label, values: values.map((value) => simulatorDisplayValue(value)) })
    }
  }
  add(`${side}Addresses`, '')
  const groups = fields[`${side}IpGroups`]
  if (Array.isArray(groups)) {
    for (const id of groups) {
      if (typeof id !== 'string') {
        continue
      }
      const group = groupsById.get(firewallResourceKey(id))
      parts.push({
        groupId: id,
        label: group?.name ?? resourceName(id),
        values: group?.addresses ?? [],
        missing: !group,
      })
    }
  }
  if (side === 'destination') {
    add('destinationFqdns', 'Destination FQDNs')
    add('targetFqdns', 'Target FQDNs')
    add('targetUrls', 'Target URLs')
    add('fqdnTags', 'FQDN tags')
    add('webCategories', 'Web categories')
  } else {
    add('sourceKubeSelectorGroups', 'Kubernetes selectors')
  }
  add(`${side}GeoLocations`, 'Geolocations')
  return parts
}

export function addressSummary(parts: AddressPart[]): string {
  const first = parts[0]
  if (!first) {
    return '—'
  }
  const { label, groupId, values, missing } = first
  const count = values.length
  const suffix = parts.length > 1 ? ` (+${parts.length - 1} more)` : ''
  if (groupId !== undefined) {
    const status = missing === true ? 'missing' : 'empty'
    const size = count > 0 ? `${count} ${count === 1 ? 'address' : 'addresses'}` : status
    return `${label} · ${size}${suffix}`
  }
  const preview = count > 2 ? `${values[0]} (+${count - 1} more)` : values.join(', ')
  return `${label ? `${label}: ` : ''}${preview}${suffix}`
}

export function simulatorProtocols(rule: SimulatorRule): string {
  const application = rule.properties['protocols']
  if (rule.ruleType !== 'Application' || !Array.isArray(application)) {
    return `${simulatorDisplayValue(rule.properties['ipProtocols'] ?? application)} / ${simulatorDisplayValue(
      rule.properties['destinationPorts'],
    )}`
  }
  return application
    .map((protocol: unknown) => {
      if (typeof protocol !== 'object' || protocol === null) {
        return simulatorDisplayValue(protocol)
      }
      const type =
        'protocolType' in protocol
          ? simulatorDisplayValue(protocol.protocolType).toUpperCase()
          : '?'
      const port = 'port' in protocol ? simulatorDisplayValue(protocol.port) : '?'
      return `${type}:${port}`
    })
    .join(', ')
}
