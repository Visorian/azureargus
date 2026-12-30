export type FirewallJsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | FirewallJsonValue[]
  | FirewallJsonObject

export interface FirewallJsonObject {
  [field: string]: FirewallJsonValue
}

export type AnalyzerRuleType = 'DNAT' | 'Network' | 'Application'
export type AnalyzerAction = 'Allow' | 'Deny' | 'DNAT'
export type AnalyzerExpectation = AnalyzerAction | 'Any'

export interface AnalyzerRule {
  name: string
  ruleType: AnalyzerRuleType
  properties: FirewallJsonObject
}

export interface AnalyzerRuleCollection {
  name: string
  priority: number
  ruleType: AnalyzerRuleType
  action: AnalyzerAction
  rules: AnalyzerRule[]
}

export interface AnalyzerRuleCollectionGroup {
  name: string
  priority: number
  collections: AnalyzerRuleCollection[]
}

export interface AnalyzerPolicy {
  id: string
  name: string
  basePolicyId?: string
  groups: AnalyzerRuleCollectionGroup[]
  settings: FirewallJsonObject
  groupsComplete: boolean
}

export interface AnalyzerIpGroup {
  id: string
  name: string
  addresses: string[]
}

export interface FirewallSnapshot {
  selectedPolicyId?: string
  policies: AnalyzerPolicy[]
  ipGroups: AnalyzerIpGroup[]
  diagnostics: string[]
}

export interface FirewallExport {
  selectedPolicyId?: string
  resources: FirewallJsonObject[]
}

export interface ProcessingCollection extends AnalyzerRuleCollection {
  id: string
  policyId: string
  policyName: string
  inherited: boolean
  groupName: string
  groupPriority: number
  reason: string
}

export interface FirewallProcessingPlan {
  policyChain: AnalyzerPolicy[]
  collections: ProcessingCollection[]
  warnings: string[]
  incompleteReasons: string[]
  missingIpGroupIds: string[]
  complete: boolean
}

export interface AnalyzerTraffic {
  sourceIp: string
  destinationIp: string
  destinationPort: string
  protocol: 'TCP' | 'UDP' | 'ICMP'
  applicationProtocol: 'None' | 'Http' | 'Https' | 'Mssql'
  targetFqdn: string
  direction: 'outbound' | 'inbound'
}

export interface FirewallTrafficErrors {
  sourceIp?: string
  destinationIp?: string
  destinationPort?: string
  targetFqdn?: string
}

export interface SimulationTraceEntry {
  collectionId: string
  ruleName: string
  ruleIndex: number
  status: 'match' | 'no-match' | 'unknown' | 'skipped'
  reason: string
  checks?: {
    field: 'Source' | 'Destination' | 'Protocol' | 'Port' | 'Application' | 'Host'
    status: SimulationTraceEntry['status']
    reason: string
    condition?: string
  }[]
}

export interface FirewallSimulationResult {
  cause: 'rule-match' | 'incomplete-policy' | 'unresolved-rule' | 'infrastructure' | 'default-deny'
  verdict: AnalyzerAction | 'Indeterminate'
  summary: string
  trace: SimulationTraceEntry[]
  warnings: string[]
  translation?: string
  laterMatch?: Pick<SimulationTraceEntry, 'collectionId' | 'ruleName' | 'ruleIndex'> & {
    unresolved?: { condition?: string; reason: string }
  }
}
