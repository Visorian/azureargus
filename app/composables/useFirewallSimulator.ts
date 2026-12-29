import type { ComputedRef, Ref, ShallowRef } from 'vue'

import type {
  FirewallProcessingPlan,
  FirewallSimulationResult,
  FirewallSnapshot,
  FirewallTrafficErrors,
  SimulatorExpectation,
  SimulatorTraffic,
} from '#shared/types/firewallSimulator'
import {
  buildFirewallProcessingPlan,
  exportFirewallSnapshot,
  firewallResourceKey,
  laterMatch,
  simulateFirewallTraffic,
} from '#shared/utils/firewallSimulator'
import type {
  ConnectionInput,
  ConnectionResult,
  GroupOption,
  GroupPath,
  GroupResult,
} from '~/utils/simulatorGroups'
import {
  connectionErrors,
  exampleConnection,
  groupProblem,
  simulateConnection,
  verification,
} from '~/utils/simulatorGroups'
import {
  resourceName,
  simulatorReason,
  simulatorResultPresentation,
  verificationTone,
} from '~/utils/simulatorPresentation'

interface ConnectionTest {
  policyId: string
  traffic: ConnectionInput
  label: string
  tone: 'success' | 'warning' | 'error'
  expected: SimulatorExpectation
  verification: string
  previous?: string
  stale?: boolean
  error?: string
}

interface FirewallSimulatorState {
  rerunSummary: ComputedRef<string>
  recent: ShallowRef<ConnectionTest[]>
  expected: Ref<ConnectionTest['expected']>
  rerunAll: () => void
  comparison: ShallowRef<ConnectionTest[]>
  compare: () => void
  snapshot: ShallowRef<FirewallSnapshot | null>
  sourceLabel: Ref<string>
  sourceOpen: Ref<boolean>
  policyId: Ref<string>
  result: ComputedRef<FirewallSimulationResult | null>
  groupResult: ComputedRef<GroupResult | null>
  example: ShallowRef<GroupPath | null>
  resultTraffic: ComputedRef<SimulatorTraffic>
  groupOptions: ComputedRef<GroupOption[]>
  endpoint: (input: ConnectionInput, side: 'source' | 'destination') => string
  lastError: Ref<string | null>
  resultNeedsUpdate: Ref<boolean>
  traffic: ConnectionInput
  portValue: Ref<string>
  fieldErrors: ComputedRef<FirewallTrafficErrors>
  policyOptions: ComputedRef<{ label: string; value: string }[]>
  plan: ComputedRef<FirewallProcessingPlan | null>
  configurationIssues: ComputedRef<string[]>
  warnings: ComputedRef<string[]>
  resultNotes: ComputedRef<string[]>
  resultSummary: ComputedRef<string>
  applicationRequest: ComputedRef<boolean>
  resultNeedsConfiguration: ComputedRef<boolean>
  loadSnapshot: (value: FirewallSnapshot, label: string, preset?: SimulatorTraffic) => void
  simulate: () => void
  downloadSnapshot: () => void
}

const collator = new Intl.Collator()
function resourceOptions(resources: { id: string; name: string }[]) {
  return resources.map((resource) => {
    const duplicate = resources.some(
      (other) =>
        other.id !== resource.id && other.name.toLowerCase() === resource.name.toLowerCase(),
    )
    const parts = resource.id.split('/')
    const sameGroup = resources.some(
      (other) =>
        other.id !== resource.id &&
        other.name.toLowerCase() === resource.name.toLowerCase() &&
        other.id.split('/')[4]?.toLowerCase() === parts[4]?.toLowerCase(),
    )
    const context =
      parts[4] === undefined ? resource.id : `${parts[4]}${sameGroup ? `, ${parts[2]}` : ''}`
    return {
      label: duplicate ? `${resource.name} (${context})` : resource.name,
      value: resource.id,
    }
  })
}

export function useFirewallSimulator(): FirewallSimulatorState {
  const snapshot = shallowRef<FirewallSnapshot | null>(null)
  const sourceLabel = ref('')
  const sourceOpen = ref(true)
  const policyId = ref('')
  const evaluation = shallowRef<ConnectionResult | null>(null)
  const example = shallowRef<GroupPath | null>(null)
  watch(
    evaluation,
    () => {
      example.value = null
    },
    { flush: 'sync' },
  )
  const recent = shallowRef<ConnectionTest[]>([])
  const rerunSummary = computed(() => {
    const reruns = recent.value
    if (reruns.length === 0 || reruns.some((test) => test.previous === undefined)) {
      return ''
    }
    const passed = reruns.filter((test) => test.verification === 'Pass').length
    const failed = reruns.filter((test) => test.verification === 'Fail').length
    const unverified = reruns.filter((test) => test.verification === 'Unverified').length
    const conditional = reruns.filter((test) => test.verification === 'Conditional').length
    const errors = reruns.filter((test) => test.error !== undefined).length
    const changed = reruns.filter(
      (test) => test.error === undefined && test.previous !== test.label,
    ).length
    const parts = [
      `${reruns.length} rerun`,
      `${passed} passed`,
      `${failed} failed`,
      `${changed} changed`,
    ]
    if (conditional) {
      parts.push(`${conditional} conditional`)
    }
    if (unverified) {
      parts.push(`${unverified} unverified`)
    }
    if (errors) {
      parts.push(`${errors} not evaluated`)
    }
    return parts.join(' · ')
  })
  const expected = ref<ConnectionTest['expected']>('Any')
  const comparison = shallowRef<ConnectionTest[]>([])
  const lastError = ref<string | null>(null)
  const validationAttempted = ref(false)
  const resultNeedsUpdate = ref(false)
  const defaultTraffic: ConnectionInput = {
    sourceGroup: '',
    destinationGroup: '',
    sourceIp: '',
    destinationIp: '',
    destinationPort: '443',
    protocol: 'TCP',
    applicationProtocol: 'None',
    targetFqdn: '',
    direction: 'outbound',
  }
  const traffic = reactive<ConnectionInput>({ ...defaultTraffic })
  const portValue = computed({
    get: () => (traffic.protocol === 'ICMP' ? '' : traffic.destinationPort),
    set: (value: string) => {
      traffic.destinationPort = value
    },
  })
  const fieldErrors = computed<FirewallTrafficErrors>(() =>
    validationAttempted.value && snapshot.value ? connectionErrors(snapshot.value, traffic) : {},
  )
  const policyOptions = computed(() => resourceOptions(snapshot.value?.policies ?? []))
  const groupOptions = computed(() => {
    const groups = snapshot.value?.ipGroups ?? []
    const labels = resourceOptions(groups)
    return groups
      .map((group, index) => {
        const problem = groupProblem(group)
        const extra = group.addresses.length - 2
        return {
          label: labels[index]?.label ?? group.name,
          value: group.id,
          addresses: group.addresses,
          description:
            problem ?? group.addresses.slice(0, 2).join(', ') + (extra > 0 ? ` +${extra}` : ''),
          disabled: Boolean(problem),
        }
      })
      .toSorted((a, b) => collator.compare(a.label, b.label))
  })
  function endpoint(input: ConnectionInput, side: 'source' | 'destination') {
    const id = input[`${side}Group`]
    return id
      ? (groupOptions.value.find((item) => item.value === id)?.label ?? resourceName(id))
      : input[`${side}Ip`]
  }
  const plan = computed(() =>
    snapshot.value && policyId.value.length > 0
      ? buildFirewallProcessingPlan(snapshot.value, policyId.value)
      : null,
  )
  const groupResult = computed(() =>
    evaluation.value && 'paths' in evaluation.value ? evaluation.value : null,
  )
  const resultTraffic = computed(() =>
    example.value ? exampleConnection(traffic, example.value) : traffic,
  )
  const result = computed(() => {
    const decision = evaluation.value
    if (!decision || !plan.value || !snapshot.value) {
      return null
    }
    const current =
      'paths' in decision
        ? example.value && simulateFirewallTraffic(snapshot.value, plan.value, resultTraffic.value)
        : decision
    if (!current) {
      return null
    }
    return {
      ...current,
      laterMatch: laterMatch(
        plan.value.collections,
        current,
        resultTraffic.value,
        snapshot.value.ipGroups,
        expected.value,
      ),
    }
  })
  const configurationIssues = computed(() => [
    ...(plan.value?.incompleteReasons ?? []),
    ...(plan.value?.missingIpGroupIds.map(
      (id) =>
        `IP group ${resourceName(id)} is missing. Include referenced IP groups in the export.`,
    ) ?? []),
  ])
  const warnings = computed(() =>
    [...new Set([...(plan.value?.warnings ?? []), ...(evaluation.value?.warnings ?? [])])]
      .filter((warning) => plan.value?.incompleteReasons.includes(warning) !== true)
      .map((warning) => simulatorReason(warning, plan.value?.missingIpGroupIds ?? [])),
  )
  const resultNotes = computed(() => {
    if (result.value?.cause === 'incomplete-policy') {
      return plan.value?.incompleteReasons.slice(1) ?? []
    }
    return []
  })
  const resultSummary = computed(() =>
    simulatorReason(result.value?.summary ?? '', plan.value?.missingIpGroupIds ?? []),
  )
  const applicationRequest = computed(
    () => traffic.protocol === 'TCP' && traffic.applicationProtocol !== 'None',
  )
  const resultNeedsConfiguration = computed(
    () =>
      result.value?.cause === 'incomplete-policy' ||
      (result.value?.cause === 'unresolved-rule' &&
        (plan.value?.missingIpGroupIds.length ?? 0) > 0),
  )
  function loadSnapshot(value: FirewallSnapshot, label: string, preset?: SimulatorTraffic) {
    const policyIds = new Map(value.policies.map((policy) => [policy.id.toLowerCase(), policy.id]))
    const previousPolicy = policyIds.get(policyId.value.toLowerCase())
    const retain = !preset && previousPolicy !== undefined
    snapshot.value = value
    const available = new Map(
      groupOptions.value
        .filter((option) => !option.disabled)
        .map(({ value: id }) => [firewallResourceKey(id), id]),
    )
    function refreshGroups(connection: ConnectionInput) {
      let valid = true
      for (const side of ['source', 'destination'] as const) {
        const key = `${side}Group` as const
        if (connection[key]) {
          const id = available.get(firewallResourceKey(connection[key]))
          if (id === undefined) {
            connection[`${side}Ip`] = ''
            valid = false
          }
          connection[key] = id ?? ''
        }
      }
      return valid
    }
    recent.value = preset
      ? []
      : recent.value.flatMap((test) => {
          const id = policyIds.get(test.policyId.toLowerCase())
          const connection = { ...test.traffic }
          return id === undefined || !refreshGroups(connection)
            ? []
            : [{ ...test, traffic: connection, policyId: id, stale: true, previous: undefined }]
        })
    comparison.value = []
    sourceLabel.value = label
    const onlyPolicy = value.policies.length === 1 ? value.policies[0] : undefined
    policyId.value = value.selectedPolicyId ?? previousPolicy ?? onlyPolicy?.id ?? ''
    evaluation.value = null
    lastError.value = null
    validationAttempted.value = false
    resultNeedsUpdate.value = retain && recent.value.length > 0
    sourceOpen.value = false
    if (retain) {
      refreshGroups(traffic)
    } else {
      Object.assign(traffic, defaultTraffic, preset)
      expected.value = 'Any'
    }
  }

  watch(traffic, () => {
    comparison.value = []
  })
  watch([policyId, traffic], () => {
    if (evaluation.value) {
      resultNeedsUpdate.value = true
    }
    evaluation.value = null
    lastError.value = null
  })
  watch(expected, () => {
    const current = evaluation.value
    if (!current) {
      comparison.value = []
      return
    }
    recent.value = recent.value.map((test) => {
      if (!matchesForm(test)) {
        return test
      }
      const updated = recordTest(test.policyId, test.traffic, expected.value, current)
      updated.previous = test.previous
      return updated
    })
    if (comparison.value.length > 0) {
      compare()
    }
  })
  watch(
    () => [traffic.protocol, traffic.direction],
    ([protocol, direction]) => {
      if (protocol !== 'TCP' || direction === 'inbound') {
        traffic.applicationProtocol = 'None'
      }
    },
  )

  function matchesForm(test: ConnectionTest) {
    const saved = test.traffic
    return (
      test.policyId === policyId.value &&
      saved.sourceGroup === traffic.sourceGroup &&
      (traffic.sourceGroup.length > 0 || saved.sourceIp === traffic.sourceIp) &&
      saved.destinationGroup === traffic.destinationGroup &&
      (traffic.destinationGroup.length > 0 || saved.destinationIp === traffic.destinationIp) &&
      saved.protocol === traffic.protocol &&
      saved.destinationPort === traffic.destinationPort &&
      saved.direction === traffic.direction &&
      saved.applicationProtocol === traffic.applicationProtocol &&
      saved.targetFqdn === traffic.targetFqdn
    )
  }
  function recordTest(
    id: string,
    connection: ConnectionInput,
    expectation: ConnectionTest['expected'],
    decision: ConnectionResult,
  ): ConnectionTest {
    const check = verification(decision, expectation)
    const { label, tone } = 'paths' in decision ? decision : simulatorResultPresentation(decision)
    return {
      policyId: id,
      traffic: { ...connection },
      expected: expectation,
      verification: check,
      label:
        'paths' in decision && decision.totals.size > 1
          ? Array.from(
              decision.totals,
              ([verdict, count]) => `${verdict} ${count.toLocaleString('en-US')}`,
            ).join(' · ')
          : label,
      tone: verificationTone(check, tone),
    }
  }
  function runTest(
    data: FirewallSnapshot,
    id: string,
    connection: ConnectionInput,
    expectation: SimulatorExpectation,
    active: boolean,
  ): ConnectionTest {
    if (active) {
      lastError.value = null
      resultNeedsUpdate.value = false
    }
    try {
      const currentPlan =
        id === policyId.value && plan.value ? plan.value : buildFirewallProcessingPlan(data, id)
      const decision = simulateConnection(data, currentPlan, connection)
      if (active) {
        evaluation.value = decision
      }
      return recordTest(id, connection, expectation, decision)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Could not simulate this connection.'
      if (active) {
        evaluation.value = null
        lastError.value = message
      }
      return {
        policyId: id,
        traffic: { ...connection },
        expected: expectation,
        verification: '',
        label: 'Not evaluated',
        tone: 'warning',
        error: message,
      }
    }
  }
  function rerunAll() {
    const data = snapshot.value
    if (!data) {
      return
    }
    recent.value = recent.value.map((test) => {
      const active = matchesForm(test)
      const updated = runTest(
        data,
        test.policyId,
        test.traffic,
        active ? expected.value : test.expected,
        active,
      )
      updated.previous = test.label
      return updated
    })
  }
  function compare() {
    const data = snapshot.value
    const current = evaluation.value
    if (!data || !current) {
      return
    }
    comparison.value = data.policies.map(({ id }) =>
      id === policyId.value
        ? recordTest(id, traffic, expected.value, current)
        : runTest(data, id, traffic, expected.value, false),
    )
  }
  function simulate() {
    const data = snapshot.value
    if (!data || !plan.value) {
      return
    }
    validationAttempted.value = true
    if (Object.keys(fieldErrors.value).length > 0) {
      return
    }
    const test = runTest(data, policyId.value, traffic, expected.value, true)
    if (test.error === undefined) {
      recent.value = [test, ...recent.value.filter((previous) => !matchesForm(previous))].slice(
        0,
        25,
      )
    }
  }

  function downloadSnapshot() {
    if (!snapshot.value) {
      return
    }
    const data = exportFirewallSnapshot({
      ...snapshot.value,
      selectedPolicyId: policyId.value || undefined,
    })
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = 'firewall-configuration.json'
    link.click()
    URL.revokeObjectURL(url)
  }

  return {
    recent,
    rerunSummary,
    expected,
    rerunAll,
    comparison,
    compare,
    snapshot,
    sourceLabel,
    sourceOpen,
    policyId,
    result,
    example,
    groupResult,
    resultTraffic,
    groupOptions,
    endpoint,
    lastError,
    resultNeedsUpdate,
    traffic,
    portValue,
    fieldErrors,
    policyOptions,
    plan,
    configurationIssues,
    warnings,
    resultNotes,
    resultSummary,
    applicationRequest,
    resultNeedsConfiguration,
    loadSnapshot,
    simulate,
    downloadSnapshot,
  }
}
