import type { FirewallLogRecord } from '#shared/types/firewall'
import { parseDnsObservation } from '#shared/utils/dns'
import { isJsonObject } from '#shared/utils/json'
import type { JsonObject } from '#shared/utils/json'

const DEFAULT_ACTION_REASON_PATTERN = /\bdefault action\b/iu
const LEGACY_RULE_COLLECTION_PATTERN = /\bRule Collection\s*:\s*(.*?)(?=\.\s*Rule\s*:|$)/iu
const LEGACY_RULE_PATTERN = /\bRule\s*:\s*(.*?)\.?\s*$/iu
const LEGACY_ENDPOINTS_PATTERN = /\bfrom\s+(?<source>\S+)\s+to\s+(?<destination>\S+)/iu
const ENDPOINT_PORT_PATTERN = /^(?<address>.+):(?<port>\d{1,5})$/u
const TRAILING_ENDPOINT_PUNCTUATION_PATTERN = /[.,;]+$/u
const DNS_REQUEST_MESSAGE_PATTERN = /^\s*DNS Request\s*:/iu
const ACTION_FIELD_PATTERN = /\b(action|decision)\s*[:=]\s*(allow|deny|dnat|snat)\b/iu
const ACTION_KEYWORD_PATTERN = /\b(allow|allowed|deny|denied|dnat|snat)\b/iu
const PROTOCOL_FIELD_PATTERN = /\bprotocol\s*[:=]\s*([a-z0-9-]+)\b/iu
const PROTOCOL_KEYWORD_PATTERN = /\b(tcp|udp|icmp|http|https)\b/iu
const LEGACY_POLICY_PATTERN =
  /\bPolicy\s*:\s*(.*?)(?=\.\s*(?:Rule Collection Group|Rule Collection|Rule)\s*:|$)/iu
const LEGACY_RULE_COLLECTION_GROUP_PATTERN =
  /\bRule Collection Group\s*:\s*(.*?)(?=\.\s*(?:Rule Collection|Rule)\s*:|$)/iu
const ESCAPED_MESSAGE_PROPERTIES_PATTERN =
  /"properties"\s*:\s*\{\\"msg\\":\\"((?:\\.|[^"\\])*)\\"\}/gu
const utf8Decoder = new TextDecoder()

export interface FirewallLogInput {
  raw: unknown
  enqueuedTimeUtc?: Date | string
  partitionId?: string
  sequenceNumber?: number | string
  offset?: number | string
  index?: number
  eventRecordIndex?: number
  applicationProperties?: FirewallLogRecord['applicationProperties']
}

function readString(source: JsonObject | null, keys: string[]): string | undefined {
  if (source === null) {
    return undefined
  }

  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim()
    }
    if (typeof value === 'number') {
      return String(value)
    }
  }

  return undefined
}

function normalizeTimestamp(value: string | Date | undefined) {
  if (value instanceof Date) {
    return value.toISOString()
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString()
    }
  }

  return new Date(0).toISOString()
}

function extractActionFallback(message: string, category: string) {
  const normalizedCategory = category.toLowerCase()
  if (
    normalizedCategory === 'azfwdnsquery' ||
    (normalizedCategory === 'azurefirewalldnsproxy' && DNS_REQUEST_MESSAGE_PATTERN.test(message))
  ) {
    return 'DNS query'
  }

  const actionMatch = ACTION_FIELD_PATTERN.exec(message)
  const explicitAction = actionMatch?.[2]
  if (explicitAction !== undefined) {
    return explicitAction.toUpperCase()
  }

  const keywordMatch = ACTION_KEYWORD_PATTERN.exec(message)
  const keyword = keywordMatch?.[1]
  if (keyword === undefined) {
    return 'Unknown'
  }

  const value = keyword.toLowerCase()
  if (value === 'allowed') {
    return 'ALLOW'
  }
  if (value === 'denied') {
    return 'DENY'
  }

  return value.toUpperCase()
}

function extractLegacyProtocol(message: string) {
  const explicitMatch = PROTOCOL_FIELD_PATTERN.exec(message)
  const explicitProtocol = explicitMatch?.[1]
  if (explicitProtocol !== undefined) {
    return explicitProtocol.toUpperCase()
  }

  const keywordMatch = PROTOCOL_KEYWORD_PATTERN.exec(message)
  return keywordMatch?.[1]?.toUpperCase() ?? 'Unknown'
}

function extractLegacyPolicy(message: string) {
  return LEGACY_POLICY_PATTERN.exec(message)?.[1]?.trim()
}

function extractLegacyRuleCollectionGroup(message: string) {
  return LEGACY_RULE_COLLECTION_GROUP_PATTERN.exec(message)?.[1]?.trim()
}

function extractLegacyRuleCollection(message: string) {
  return LEGACY_RULE_COLLECTION_PATTERN.exec(message)?.[1]?.trim()
}

function extractLegacyRule(message: string) {
  return LEGACY_RULE_PATTERN.exec(message)?.[1]?.trim()
}

function parseEndpoint(value: string) {
  const endpoint = value.replace(TRAILING_ENDPOINT_PUNCTUATION_PATTERN, '')
  const match = ENDPOINT_PORT_PATTERN.exec(endpoint)
  const address = match?.groups?.['address'] ?? endpoint
  return {
    address: address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address,
    port: match?.groups?.['port'],
  }
}

function extractIpPorts(message: string) {
  const endpoints = LEGACY_ENDPOINTS_PATTERN.exec(message)?.groups
  const sourceEndpoint = endpoints?.['source']
  const destinationEndpoint = endpoints?.['destination']
  if (sourceEndpoint !== undefined && destinationEndpoint !== undefined) {
    const source = parseEndpoint(sourceEndpoint)
    const destination = parseEndpoint(destinationEndpoint)
    return {
      sourceIp: source.address,
      sourcePort: source.port,
      destinationIp: destination.address,
      destinationPort: destination.port,
    }
  }

  const matches = [
    ...message.matchAll(/\b(?<ip>(?:\d{1,3}\.){3}\d{1,3})(?::(?<port>\d{1,5}))?\b/gu),
  ]
  const first = matches[0]?.groups
  const second = matches[1]?.groups

  return {
    sourceIp: first?.['ip'],
    sourcePort: first?.['port'],
    destinationIp: second?.['ip'],
    destinationPort: second?.['port'],
  }
}

function safeJson(value: unknown) {
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}

function repairEscapedMessageProperties(value: string) {
  let repairedCount = 0
  const repaired = value.replaceAll(
    ESCAPED_MESSAGE_PROPERTIES_PATTERN,
    (match, escapedMessage: string) => {
      let message: unknown
      try {
        message = JSON.parse(`"${escapedMessage}"`)
      } catch {
        return match
      }
      if (typeof message !== 'string') {
        return match
      }

      repairedCount += 1
      return `"properties":{"msg":${JSON.stringify(message)}}`
    },
  )

  return repairedCount > 0 ? repaired : undefined
}

function decodeEventHubBody(body: unknown): string | undefined {
  if (typeof body === 'string') {
    return body
  }
  if (body instanceof Uint8Array) {
    return utf8Decoder.decode(body)
  }
  return undefined
}

function parseEventHubBody(body: unknown): unknown {
  const encoded = decodeEventHubBody(body)
  if (encoded === undefined) {
    return undefined
  }

  try {
    return JSON.parse(encoded)
  } catch {
    const repaired = repairEscapedMessageProperties(encoded)
    if (repaired === undefined) {
      return undefined
    }
    try {
      return JSON.parse(repaired)
    } catch {
      return undefined
    }
  }
}

export function expandAzureMonitorRecords(body: unknown): unknown[] {
  const parsedBody = parseEventHubBody(body)
  const expandedBody = parsedBody === undefined ? body : parsedBody

  if (Array.isArray(expandedBody)) {
    return expandedBody
  }

  if (isJsonObject(expandedBody) && Array.isArray(expandedBody['records'])) {
    return expandedBody['records']
  }

  return [expandedBody]
}

export function normalizeFirewallLogRecord(input: FirewallLogInput): FirewallLogRecord {
  const rawRecord = isJsonObject(input.raw) ? input.raw : null
  const properties =
    rawRecord !== null && isJsonObject(rawRecord['properties']) ? rawRecord['properties'] : null
  const message =
    readString(properties, ['msg', 'message', 'Message']) ??
    readString(rawRecord, ['msg', 'message', 'Message']) ??
    safeJson(input.raw)

  const legacyAddressParts = extractIpPorts(message)
  const timestamp = normalizeTimestamp(
    readString(rawRecord, ['time', 'TimeGenerated', 'timestamp']) ??
      readString(properties, ['time', 'TimeGenerated', 'timestamp']) ??
      input.enqueuedTimeUtc,
  )
  const category =
    readString(rawRecord, ['category', 'Category']) ??
    readString(properties, ['category', 'Category']) ??
    'Unknown'
  const action =
    readString(properties, ['action', 'Action']) ??
    readString(rawRecord, ['action', 'Action']) ??
    extractActionFallback(message, category)
  const protocol =
    readString(properties, ['protocol', 'Protocol']) ??
    readString(rawRecord, ['protocol', 'Protocol']) ??
    extractLegacyProtocol(message)
  const sourceIp =
    readString(properties, ['sourceIp', 'sourceIP', 'SourceIp', 'SourceIP']) ??
    readString(rawRecord, ['sourceIp', 'sourceIP', 'SourceIp', 'SourceIP']) ??
    legacyAddressParts.sourceIp
  const destinationIp =
    readString(properties, [
      'destinationIp',
      'destinationIP',
      'DestinationIp',
      'DestinationIP',
      'fqdn',
      'Fqdn',
      'FQDN',
      'destinationFqdn',
      'DestinationFqdn',
    ]) ??
    readString(rawRecord, [
      'destinationIp',
      'destinationIP',
      'DestinationIp',
      'DestinationIP',
      'fqdn',
      'Fqdn',
      'FQDN',
      'destinationFqdn',
      'DestinationFqdn',
    ]) ??
    legacyAddressParts.destinationIp
  const sourcePort =
    readString(properties, ['sourcePort', 'SourcePort']) ??
    readString(rawRecord, ['sourcePort', 'SourcePort']) ??
    legacyAddressParts.sourcePort
  const destinationPort =
    readString(properties, ['destinationPort', 'DestinationPort']) ??
    readString(rawRecord, ['destinationPort', 'DestinationPort']) ??
    legacyAddressParts.destinationPort
  const policy =
    readString(properties, ['policy', 'Policy', 'policyName']) ??
    readString(rawRecord, ['policy', 'Policy', 'policyName']) ??
    extractLegacyPolicy(message)
  const ruleCollectionGroup =
    readString(properties, [
      'ruleCollectionGroup',
      'RuleCollectionGroup',
      'ruleCollectionGroupName',
    ]) ??
    readString(rawRecord, [
      'ruleCollectionGroup',
      'RuleCollectionGroup',
      'ruleCollectionGroupName',
    ]) ??
    extractLegacyRuleCollectionGroup(message)
  const ruleCollection =
    readString(properties, ['ruleCollection', 'RuleCollection', 'ruleCollectionName']) ??
    readString(rawRecord, ['ruleCollection', 'RuleCollection', 'ruleCollectionName']) ??
    extractLegacyRuleCollection(message)
  const explicitRule =
    readString(properties, ['rule', 'Rule', 'ruleName']) ??
    readString(rawRecord, ['rule', 'Rule', 'ruleName']) ??
    extractLegacyRule(message)
  const actionReason =
    readString(properties, ['actionReason', 'ActionReason']) ??
    readString(rawRecord, ['actionReason', 'ActionReason'])
  const usesDefaultAction =
    DEFAULT_ACTION_REASON_PATTERN.test(actionReason ?? '') ||
    DEFAULT_ACTION_REASON_PATTERN.test(message)
  const rule = explicitRule ?? (usesDefaultAction ? 'Default' : undefined)
  const sequenceNumber =
    input.sequenceNumber === undefined ? undefined : String(input.sequenceNumber)
  const offset = input.offset === undefined ? undefined : String(input.offset)
  const enqueuedTimeUtc =
    input.enqueuedTimeUtc === undefined ? undefined : normalizeTimestamp(input.enqueuedTimeUtc)
  const eventRecordIndex = input.eventRecordIndex ?? input.index ?? 0
  const resourceId =
    readString(rawRecord, ['resourceId', 'ResourceId', '_ResourceId']) ??
    readString(properties, ['resourceId', 'ResourceId', '_ResourceId'])
  const id = [
    input.partitionId ?? 'partition',
    offset ?? sequenceNumber ?? `index-${input.index ?? 0}`,
    eventRecordIndex,
    timestamp,
    resourceId?.toLowerCase() ?? 'resource',
    category.toLowerCase(),
  ].join(':')
  const searchableText = [
    timestamp,
    category,
    action,
    protocol,
    sourceIp,
    sourcePort,
    destinationIp,
    destinationPort,
    policy,
    ruleCollectionGroup,
    ruleCollection,
    rule,
    message,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()

  return {
    id,
    timestamp,
    category,
    action,
    protocol,
    sourceIp,
    sourcePort,
    destinationIp,
    destinationPort,
    policy,
    ruleCollectionGroup,
    ruleCollection,
    rule,
    resourceId,
    message,
    raw: input.raw,
    partitionId: input.partitionId,
    sequenceNumber,
    offset,
    eventRecordIndex,
    enqueuedTimeUtc,
    applicationProperties: input.applicationProperties,
    dns: parseDnsObservation({
      id,
      timestamp,
      enqueuedTimeUtc,
      category,
      action,
      protocol,
      sourceIp,
      sourcePort,
      destinationIp,
      destinationPort,
      policy,
      ruleCollectionGroup,
      ruleCollection,
      rule,
      resourceId,
      message,
      raw: input.raw,
      origin: 'event-hub',
    }),
    searchableText,
  }
}
