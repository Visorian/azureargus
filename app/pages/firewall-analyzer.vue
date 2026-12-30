<script setup lang="ts">
import { useMediaQuery } from '@vueuse/core'

import type { FirewallSnapshot, AnalyzerTraffic } from '#shared/types/firewallAnalyzer'
import { buildFirewallProcessingPlan } from '#shared/utils/firewallAnalyzer'
import type { GroupPath } from '~/utils/analyzerGroups'
import { inspectPolicy } from '~/utils/analyzerInspection'
import { compareConfigurations } from '~/utils/firewallComparison'
import type { ComparisonPair, ComparisonSource } from '~/utils/firewallComparison'
import type { RulePointer } from '~/utils/firewallCoverage'

defineOptions({ name: 'FirewallAnalyzerPage' })
definePageMeta({ layout: 'application' })
useHead({ title: 'Rule analyzer | Azure Argus' })

const {
  snapshot,
  sourceLabel,
  sourceOpen,
  policyId,
  result,
  groupResult,
  example,
  groupOptions,
  endpoint,
  resultTraffic,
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
  recent,
  expected,
  rerunAll,
  rerunSummary,
  comparison,
  compare,
  loadSnapshot: setSnapshot,
  simulate: evaluate,
  downloadSnapshot,
} = useFirewallAnalyzer()
const activeSource = computed<ComparisonSource | undefined>(() =>
  snapshot.value ? { name: sourceLabel.value, snapshot: snapshot.value } : undefined,
)
const pair = shallowRef<ComparisonPair>()
const configComparison = computed(() =>
  pair.value
    ? compareConfigurations(pair.value.left.snapshot, pair.value.right.snapshot)
    : undefined,
)
const selectedPolicy = computed(() =>
  policyOptions.value.find(({ value }) => value === policyId.value),
)
const { copy: copyPolicyId } = useClipboardFeedback()
const policySummaries = computed(() => {
  const data = snapshot.value
  if (!data || selectedPolicy.value) {
    return []
  }
  return policyOptions.value.map(({ label, value }) => {
    const chain = buildFirewallProcessingPlan(data, value)
    const { priorityCount, redundantCount, total } = inspectPolicy(chain, data)
    return { label, value, priorityCount, redundantCount, total, complete: chain.complete }
  })
})
const inspection = computed(() =>
  plan.value && snapshot.value ? inspectPolicy(plan.value, snapshot.value) : null,
)
const phases = computed(() =>
  ['DNAT', 'Network', 'Application'].map((type) => {
    const rows =
      inspection.value?.collections.filter((item) => item.collection.ruleType === type) ?? []
    return { type, count: rows.reduce((total, row) => total + row.rules.length, 0) }
  }),
)
const policyBreakdown = computed(() =>
  plan.value?.policyChain.map(({ id, name }) => ({
    id,
    name,
    count:
      inspection.value?.collections
        .filter(({ collection }) => collection.policyId === id)
        .reduce((total, row) => total + row.rules.length, 0) ?? 0,
  })),
)
const previous = computed(() => recent.value[0])
const phone = useMediaQuery('(max-width: 639px)')
const minimized = ref(false)
const hasResult = computed(() => Boolean(result.value || groupResult.value))
const hideForm = computed(() => minimized.value && phone.value && hasResult.value)
const historyOpen = ref(false)
const comparisonPanel = useTemplateRef<HTMLElement>('comparisonPanel')
async function toggleComparison() {
  if (comparison.value.length > 0) {
    comparison.value = []
    return
  }
  compare()
  await nextTick()
  comparisonPanel.value?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
}
const policyName = (id: string) => policyOptions.value.find((option) => option.value === id)?.label
const policyMenuOpen = ref(false)
const resourceOpen = ref(false)
const protocolMenuOpen = ref(false)
const applicationMenuOpen = ref(false)
const directionMenuOpen = ref(false)
onDeactivated(() => {
  for (const menu of [
    resourceOpen,
    policyMenuOpen,
    protocolMenuOpen,
    applicationMenuOpen,
    directionMenuOpen,
  ]) {
    menu.value = false
  }
})
const connectionForm = useTemplateRef<HTMLFormElement>('connectionForm')
const connectionHeading = useTemplateRef<HTMLHeadingElement>('connectionHeading')
const resultPanel = useTemplateRef<{ focus: () => void }>('resultPanel')
const incompleteHeading = useTemplateRef<HTMLHeadingElement>('incompleteHeading')
const configurationToggle = useTemplateRef<{ $el: HTMLButtonElement }>('configurationToggle')
const viewport = useTemplateRef<HTMLDivElement>('viewport')
function setPair(value?: ComparisonPair) {
  pair.value = value
  viewport.value?.scrollTo({ top: 0, behavior: 'instant' })
}
let savedScrollTop = 0
onBeforeRouteLeave(() => {
  savedScrollTop = viewport.value?.scrollTop ?? 0
})
onActivated(async () => {
  await nextTick()
  viewport.value?.scrollTo({ top: savedScrollTop, behavior: 'instant' })
})
const sourceComponent = useTemplateRef<{ focusImport: () => Promise<void> }>('sourceComponent')
const processingList = useTemplateRef<{
  focusDecision: (target?: RulePointer) => Promise<void>
  showRules: (filter: string) => Promise<void>
}>('processingList')

function inspect(target?: RulePointer) {
  void processingList.value?.focusDecision(target)
}
function backToTest() {
  minimized.value = false
  connectionHeading.value?.focus({ preventScroll: true })
  viewport.value?.scrollTo({ top: 0, behavior: 'instant' })
}
async function loadSnapshot(value: FirewallSnapshot, label: string, preset?: AnalyzerTraffic) {
  pair.value = undefined
  setSnapshot(value, label, preset)
  historyOpen.value = recent.value.length > 0
  await nextTick()
  if (configurationIssues.value.length > 0) {
    incompleteHeading.value?.focus()
  } else {
    connectionHeading.value?.focus()
  }
}

const groupOffset = ref(0)
watch([groupResult, expected], () => {
  groupOffset.value = 0
})
async function traceExample(path: GroupPath | null) {
  example.value = path
  await nextTick()
  resultPanel.value?.focus()
}

async function simulate() {
  splitEndpoint()
  normalizeHost()
  await nextTick()
  evaluate()
  minimized.value = phone.value && hasResult.value
  await nextTick()
  if (Object.keys(fieldErrors.value).length > 0) {
    connectionForm.value?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus()
  } else if (hasResult.value) {
    resultPanel.value?.focus()
  }
}

async function restore(test: (typeof recent.value)[number]) {
  expected.value = test.expected
  Object.assign(traffic, test.traffic)
  policyId.value = test.policyId
  await nextTick()
  await simulate()
}
const endpointPattern = /^([\d.]+):(\d+)$/u
const hostPattern = /^(?:https?:\/\/)?([^\s/?#@:]+)(?::\d+)?(?:[/?#].*)?$/iu
function normalizeHost() {
  if (!applicationRequest.value) {
    return
  }
  const host = hostPattern.exec(traffic.targetFqdn.trim())?.[1]
  if (host) {
    traffic.targetFqdn = host
  }
}
function splitEndpoint() {
  if (traffic.destinationGroup) {
    return
  }
  const match = traffic.destinationIp.trim().match(endpointPattern)
  if (match?.[1] && match[2] && traffic.protocol !== 'ICMP') {
    traffic.destinationIp = match[1]
    traffic.destinationPort = match[2]
  }
}

async function reviewConfiguration() {
  sourceOpen.value = true
  await nextTick()
  await sourceComponent.value?.focusImport()
}

async function hideImportOptions() {
  sourceOpen.value = false
  await nextTick()
  configurationToggle.value?.$el.focus()
}
</script>

<template>
  <div
    ref="viewport"
    class="firewall-analyzer touch-fields relative h-full overflow-y-auto bg-default text-default"
  >
    <div class="analyzer-page" :class="{ 'import-open': sourceOpen && !snapshot && !pair }">
      <header class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0 flex-1">
          <h1 class="text-xl font-semibold tracking-tight">Rule analyzer</h1>
          <div
            v-if="pair"
            class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm wrap-anywhere"
            aria-label="Comparison order"
            role="group"
          >
            <span class="min-w-0"
              ><span class="text-xs text-muted">Left · </span>{{ pair.left.name }}</span
            >
            <UIcon name="i-lucide-arrow-right" class="size-4 shrink-0 text-muted max-sm:hidden" />
            <span class="min-w-0"
              ><span class="text-xs text-muted">Right · </span>{{ pair.right.name }}</span
            >
          </div>
          <p v-else-if="snapshot" class="mt-0.5 text-sm wrap-anywhere text-muted">
            {{ sourceLabel }}
          </p>
          <p v-else class="mt-1 text-sm text-muted">
            Azure Firewall · Offline simulation · No traffic sent
          </p>
        </div>
        <div class="flex flex-wrap gap-2 max-sm:w-full max-sm:[&>*]:grow">
          <FirewallComparisonModal :active="activeSource" :pair="pair" @apply="setPair" />
          <UButton
            v-if="pair"
            color="neutral"
            variant="outline"
            icon="i-lucide-x"
            class="justify-center"
            aria-label="Exit comparison"
            @click="setPair()"
            >Exit<span class="max-sm:hidden"> comparison</span></UButton
          >
          <UButton
            v-if="snapshot && !pair"
            ref="configurationToggle"
            class="max-sm:justify-center"
            color="neutral"
            variant="outline"
            :icon="sourceOpen ? 'i-lucide-chevron-up' : 'i-lucide-upload'"
            :aria-expanded="sourceOpen"
            :aria-label="sourceOpen ? 'Hide import options' : 'Import another configuration'"
            aria-controls="analyzer-source"
            @click="sourceOpen ? hideImportOptions() : reviewConfiguration()"
          >
            <span class="sm:hidden">{{ sourceOpen ? 'Hide import' : 'Import' }}</span>
            <span class="hidden sm:inline">{{
              sourceOpen ? 'Hide import options' : 'Import configuration'
            }}</span>
          </UButton>
          <UButton
            v-if="snapshot && !pair"
            class="max-sm:justify-center"
            icon="i-lucide-download"
            variant="ghost"
            color="neutral"
            @click="downloadSnapshot"
          >
            <span class="max-sm:sr-only">Download snapshot</span>
          </UButton>
        </div>
      </header>

      <section v-show="sourceOpen && !pair" class="analyzer-import" aria-label="Configuration">
        <h2 class="analyzer-section-title">
          {{ snapshot ? 'Change configuration' : 'Load a configuration' }}
        </h2>
        <div id="analyzer-source" class="analyzer-source-body">
          <FirewallAnalyzerSource
            ref="sourceComponent"
            :has-configuration="Boolean(snapshot)"
            @load="loadSnapshot"
          />
        </div>
      </section>
      <template v-if="snapshot && !pair">
        <section
          v-if="configurationIssues.length"
          aria-labelledby="incomplete-heading"
          class="status-panel space-y-3"
          data-tone="warning"
        >
          <h2
            id="incomplete-heading"
            ref="incompleteHeading"
            tabindex="-1"
            class="status-heading flex items-center gap-2 text-lg font-semibold"
          >
            <UIcon name="i-lucide-triangle-alert" class="size-5 shrink-0" />
            Configuration is incomplete
          </h2>
          <ul class="list-disc space-y-2 pl-5 text-sm">
            <li v-for="reason in configurationIssues" :key="reason">{{ reason }}</li>
          </ul>
        </section>

        <section aria-labelledby="connection-heading" class="analyzer-workspace">
          <div class="min-w-0 space-y-3 p-4">
            <h2
              id="connection-heading"
              ref="connectionHeading"
              tabindex="-1"
              class="analyzer-section-title flex items-center gap-2"
            >
              <UIcon name="i-lucide-network" class="size-5 text-muted" />Test a connection
            </h2>
            <UButton
              v-if="hideForm"
              color="neutral"
              variant="outline"
              icon="i-lucide-pencil"
              @click="backToTest"
              >Edit connection</UButton
            >
            <div v-show="!hideForm" class="space-y-3">
              <div class="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
                <UFormField label="Evaluate policy" name="analyzer-policy">
                  <USelect
                    id="analyzer-policy"
                    v-model:open="policyMenuOpen"
                    v-model="policyId"
                    :items="policyOptions"
                    placeholder="Select a policy"
                    class="w-full lg:h-auto!"
                    :ui="{
                      value: 'text-left whitespace-normal wrap-anywhere',
                      itemLabel: 'whitespace-normal wrap-anywhere',
                    }"
                  />
                </UFormField>
                <UPopover
                  v-if="selectedPolicy"
                  v-model:open="resourceOpen"
                  :content="{ align: 'end' }"
                  :ui="{ content: 'flex w-96 max-w-[calc(100vw-2rem)] items-start gap-2 p-3' }"
                >
                  <UButton
                    aria-label="Policy resource ID"
                    icon="i-lucide-fingerprint"
                    color="neutral"
                    variant="ghost"
                    >ID</UButton
                  >
                  <template #content>
                    <code class="min-w-0 text-xs wrap-anywhere">{{ selectedPolicy.value }}</code>
                    <UButton
                      aria-label="Copy policy resource ID"
                      icon="i-lucide-copy"
                      color="neutral"
                      variant="ghost"
                      @click="copyPolicyId(selectedPolicy.value)"
                    />
                  </template>
                </UPopover>
              </div>
              <form
                v-if="plan"
                ref="connectionForm"
                novalidate
                class="space-y-3"
                @submit.prevent="simulate"
              >
                <div class="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-6">
                  <FirewallConnectionEndpoint
                    v-model="traffic.sourceIp"
                    v-model:group="traffic.sourceGroup"
                    side="source"
                    :groups="groupOptions"
                    :error="fieldErrors.sourceIp"
                  />
                  <FirewallConnectionEndpoint
                    v-model="traffic.destinationIp"
                    v-model:group="traffic.destinationGroup"
                    side="destination"
                    :groups="groupOptions"
                    :error="fieldErrors.destinationIp"
                    @blur="splitEndpoint"
                  />
                  <UFormField class="sm:col-span-2" label="IP protocol" name="analyzer-protocol">
                    <USelect
                      id="analyzer-protocol"
                      v-model:open="protocolMenuOpen"
                      v-model="traffic.protocol"
                      :items="['TCP', 'UDP', 'ICMP']"
                      class="w-full"
                    />
                  </UFormField>
                  <UFormField
                    class="sm:col-span-2"
                    label="Destination port"
                    name="destinationPort"
                    :error="fieldErrors.destinationPort"
                    :required="traffic.protocol !== 'ICMP'"
                  >
                    <UInput
                      id="analyzer-port"
                      v-model.trim="portValue"
                      :placeholder="traffic.protocol === 'ICMP' ? 'Not used' : undefined"
                      inputmode="numeric"
                      :disabled="traffic.protocol === 'ICMP'"
                      :required="traffic.protocol !== 'ICMP'"
                      class="analyzer-identifiers w-full"
                    />
                  </UFormField>
                  <UFormField class="col-span-2" label="Direction" name="analyzer-direction">
                    <USelect
                      id="analyzer-direction"
                      v-model:open="directionMenuOpen"
                      v-model="traffic.direction"
                      :ui="{ itemDescription: 'whitespace-normal' }"
                      :items="[
                        {
                          label: 'Outbound',
                          description: 'Includes east-west traffic',
                          value: 'outbound',
                        },
                        { label: 'Inbound', value: 'inbound' },
                      ]"
                      class="w-full"
                    />
                  </UFormField>
                  <UFormField
                    class="col-span-2 sm:col-span-3"
                    label="Application protocol"
                    name="analyzer-application"
                    :help="
                      traffic.direction === 'inbound'
                        ? 'Outbound only'
                        : traffic.protocol !== 'TCP'
                          ? 'Requires TCP'
                          : undefined
                    "
                  >
                    <USelect
                      id="analyzer-application"
                      v-model:open="applicationMenuOpen"
                      v-model="traffic.applicationProtocol"
                      :disabled="traffic.protocol !== 'TCP' || traffic.direction === 'inbound'"
                      :items="[
                        { label: 'None (network rules only)', value: 'None' },
                        { label: 'HTTP', value: 'Http' },
                        { label: 'HTTPS', value: 'Https' },
                        { label: 'MSSQL', value: 'Mssql' },
                      ]"
                      class="w-full"
                    />
                  </UFormField>
                  <UFormField
                    v-if="applicationRequest"
                    label="Host / SNI"
                    name="targetFqdn"
                    :error="fieldErrors.targetFqdn"
                    class="col-span-2 sm:col-span-3"
                    required
                  >
                    <UInput
                      id="analyzer-host"
                      v-model.trim="traffic.targetFqdn"
                      required
                      placeholder="Hostname or URL"
                      :spellcheck="false"
                      autocapitalize="off"
                      autocomplete="off"
                      class="analyzer-identifiers w-full"
                      @blur="normalizeHost"
                    />
                  </UFormField>
                  <UFormField
                    label="Expected outcome"
                    name="analyzer-expected"
                    class="col-span-2 sm:col-span-3"
                  >
                    <USelect
                      id="analyzer-expected"
                      v-model="expected"
                      :items="[
                        { label: 'No expectation', value: 'Any' },
                        { label: 'Allow', value: 'Allow' },
                        { label: 'Deny', value: 'Deny' },
                        { label: 'DNAT', value: 'DNAT' },
                      ]"
                      class="w-full"
                    />
                  </UFormField>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <UButton type="submit" icon="i-lucide-play" class="w-full sm:w-auto">
                    Simulate connection
                  </UButton>
                  <UButton
                    v-if="
                      traffic.protocol === 'TCP' &&
                      traffic.direction === 'outbound' &&
                      traffic.applicationProtocol === 'None' &&
                      traffic.destinationPort === '443'
                    "
                    type="button"
                    color="neutral"
                    variant="ghost"
                    icon="i-lucide-globe"
                    @click="traffic.applicationProtocol = 'Https'"
                    >Test HTTPS with a host</UButton
                  >
                  <p
                    aria-live="polite"
                    aria-atomic="true"
                    class="text-sm text-muted"
                    :class="{ 'sr-only': !resultNeedsUpdate }"
                  >
                    {{ resultNeedsUpdate ? 'Inputs changed · Run again' : '' }}
                  </p>
                </div>
              </form>
            </div>
            <AppNotice
              v-if="lastError"
              tone="error"
              title="Simulation failed"
              :description="lastError"
            />

            <p v-if="resultNeedsUpdate && previous" class="text-xs wrap-anywhere text-muted">
              Previous result · {{ previous.label }} for
              {{ endpoint(previous.traffic, 'source') }} →
              {{ endpoint(previous.traffic, 'destination') }} ({{ policyName(previous.policyId) }})
            </p>
            <div v-if="recent.length || hasResult" class="space-y-2 border-t border-default pt-2">
              <div class="flex flex-wrap items-start gap-2">
                <AppDisclosure
                  v-if="recent.length"
                  v-model:open="historyOpen"
                  :title="`Recent tests (${recent.length})`"
                  class="compact-disclosure min-w-0 flex-1"
                >
                  <div class="flex flex-wrap items-center gap-2">
                    <UButton
                      color="neutral"
                      variant="outline"
                      icon="i-lucide-refresh-cw"
                      @click="rerunAll"
                      >Rerun all</UButton
                    >
                    <UButton
                      color="neutral"
                      variant="ghost"
                      @click="
                        recent = [];
                        comparison = []
                      "
                      >Clear history</UButton
                    >
                  </div>
                  <p aria-live="polite" class="my-1 text-sm font-medium">{{ rerunSummary }}</p>
                  <div class="max-h-72 overflow-y-auto">
                    <button
                      v-for="(test, index) in recent"
                      :key="index"
                      type="button"
                      class="analyzer-history"
                      @click="restore(test)"
                    >
                      <span class="sr-only">Restore </span>
                      <AppStatusIcon
                        :tone="test.tone"
                        :data-tone="test.tone"
                        class="size-4 shrink-0 text-(--status-color)"
                      />
                      <span>
                        {{ test.label }} · {{ policyName(test.policyId) }}<br />
                        <strong v-if="test.stale" class="block text-warning"
                          >Previous configuration · rerun to verify</strong
                        >
                        <span v-if="test.error" class="block text-warning">{{ test.error }}</span>
                        <span v-else-if="test.previous" class="block">{{
                          test.previous === test.label ? 'Unchanged' : `Previously ${test.previous}`
                        }}</span>
                        <strong
                          v-if="test.verification"
                          :data-tone="test.tone"
                          class="block text-(--status-color)"
                          >{{ test.verification }} · expected {{ test.expected }}</strong
                        >
                        <code
                          >{{ endpoint(test.traffic, 'source') }} →
                          {{ endpoint(test.traffic, 'destination')
                          }}{{
                            test.traffic.protocol === 'ICMP'
                              ? ''
                              : `:${test.traffic.destinationPort}`
                          }}</code
                        >
                        {{ test.traffic.protocol }} {{ test.traffic.direction }}
                        {{
                          test.traffic.applicationProtocol === 'None'
                            ? ''
                            : `${test.traffic.applicationProtocol.toUpperCase()} ${test.traffic.targetFqdn}`
                        }}
                      </span>
                    </button>
                  </div>
                </AppDisclosure>
                <UButton
                  v-if="hasResult && policyOptions.length > 1"
                  variant="outline"
                  color="neutral"
                  icon="i-lucide-git-compare"
                  :aria-expanded="comparison.length > 0"
                  @click="toggleComparison"
                  >{{ comparison.length ? 'Hide comparison' : 'Compare policies' }}</UButton
                >
              </div>
              <section
                v-if="comparison.length"
                ref="comparisonPanel"
                aria-label="Policy comparison"
                class="max-h-72 overflow-y-auto"
              >
                <button
                  v-for="test in comparison"
                  :key="test.policyId"
                  class="analyzer-history"
                  type="button"
                  :aria-current="test.policyId === policyId"
                  @click="restore(test)"
                >
                  <AppStatusIcon
                    :tone="test.tone"
                    :data-tone="test.tone"
                    class="size-4 shrink-0 text-(--status-color)"
                  />
                  <span
                    class="flex min-w-0 flex-1 flex-col gap-x-3 gap-y-0.5 sm:flex-row sm:items-center"
                  >
                    <span class="flex-1">
                      {{ policyName(test.policyId) }}
                      <span v-if="test.error" class="block text-warning">{{ test.error }}</span>
                    </span>
                    <span class="tabular-nums">{{ test.label }}</span>
                  </span>
                  <strong
                    v-if="test.verification"
                    :data-tone="test.tone"
                    class="text-(--status-color)"
                    >{{ test.verification }}</strong
                  >
                </button>
              </section>
            </div>
          </div>

          <div class="analyzer-verdict">
            <UButton
              v-if="example"
              icon="i-lucide-arrow-left"
              class="mb-2"
              color="neutral"
              variant="ghost"
              @click="traceExample(null)"
              >Back to group results</UButton
            >
            <FirewallGroupResult
              v-if="groupResult && !example"
              ref="resultPanel"
              v-model:offset="groupOffset"
              :result="groupResult"
              :source="endpoint(traffic, 'source')"
              :destination="endpoint(traffic, 'destination')"
              :expected="expected"
              :traffic="traffic"
              @trace="traceExample"
            />
            <FirewallAnalyzerResult
              v-else-if="result && inspection && selectedPolicy"
              ref="resultPanel"
              :key="policyId"
              :policy="selectedPolicy"
              :traffic="resultTraffic"
              :expected="expected"
              :inspection="inspection"
              :result="result"
              :summary="resultSummary"
              :needs-configuration="resultNeedsConfiguration"
              :notes="resultNotes"
              @inspect="inspect"
              @review="reviewConfiguration"
            />
            <template v-else-if="inspection && plan">
              <h2 class="analyzer-section-title">Policy overview</h2>
              <p class="mt-1 text-sm text-muted">
                {{ inspection.total }} {{ inspection.total === 1 ? 'rule' : 'rules' }} in
                {{ inspection.collections.length }}
                {{ inspection.collections.length === 1 ? 'collection' : 'collections' }} ·
                {{ snapshot.ipGroups.length }}
                {{ snapshot.ipGroups.length === 1 ? 'IP group' : 'IP groups' }} loaded
              </p>
              <ol class="analyzer-phases" aria-label="Rule processing stages">
                <li v-for="phase in phases" :key="phase.type">
                  <span>{{ phase.type }}</span>
                  <strong class="mt-1 block text-lg font-semibold"
                    >{{ phase.count }}
                    <span class="text-xs font-normal text-muted">{{
                      phase.count === 1 ? 'rule' : 'rules'
                    }}</span></strong
                  >
                </li>
              </ol>
              <dl class="space-y-2 text-sm" aria-label="Rules by policy">
                <div
                  v-for="policy in policyBreakdown"
                  :key="policy.id"
                  class="flex items-center gap-2"
                >
                  <UIcon name="i-lucide-layers" class="size-4 shrink-0 text-muted" />
                  <dt class="min-w-0 flex-1 wrap-anywhere">
                    {{ policy.name }}
                    <span v-if="policy.id !== policyId" class="text-xs text-muted">
                      · Inherited</span
                    >
                  </dt>
                  <dd class="tabular-nums">
                    {{ policy.count }} {{ policy.count === 1 ? 'rule' : 'rules' }}
                  </dd>
                </div>
              </dl>
            </template>
            <template v-else>
              <h2 class="analyzer-section-title">{{ policyOptions.length }} policies loaded</h2>
              <button
                v-for="summary in policySummaries"
                :key="summary.value"
                type="button"
                class="analyzer-history border-b border-default"
                @click="policyId = summary.value"
              >
                <strong class="flex-1">{{ summary.label }}</strong>
                <span>{{ summary.total }} rules</span>
                <span
                  :class="
                    summary.priorityCount || !summary.complete ? 'text-warning' : 'text-muted'
                  "
                  >{{ summary.complete ? `${summary.priorityCount} to review` : 'Incomplete' }}
                  <span v-if="summary.redundantCount" class="block text-xs text-muted"
                    >{{ summary.redundantCount }} redundant</span
                  ></span
                >
                <UIcon name="i-lucide-chevron-right" />
              </button>
            </template>
            <div
              class="mt-3 flex flex-wrap items-center gap-x-4 border-t border-default pt-2 text-xs text-muted"
            >
              <span class="flex items-center gap-1"
                ><UIcon name="i-lucide-unplug" class="size-4" /> Configuration only · No live
                traffic</span
              >
              <AppDisclosure
                v-if="warnings.length"
                class="compact-disclosure"
                :title="`Simulation limits (${warnings.length})`"
              >
                <ul class="list-disc space-y-1 pl-4">
                  <li v-for="warning in warnings" :key="warning">{{ warning }}</li>
                </ul>
              </AppDisclosure>
            </div>
          </div>
        </section>

        <FirewallConfigurationChecks
          v-if="plan && inspection"
          :inspection="inspection"
          :incomplete="configurationIssues.length > 0"
          @inspect="inspect"
          @filter="processingList?.showRules($event)"
        />
      </template>
      <section
        v-if="configComparison || (plan && inspection)"
        :aria-label="pair ? 'Configuration comparison' : 'Effective processing order'"
        class="analyzer-section min-w-0 space-y-3"
      >
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="analyzer-section-title">Rules</h2>
          <span v-if="configComparison" class="text-xs text-muted"
            >{{ configComparison.policies.length }}
            {{ configComparison.policies.length === 1 ? 'policy' : 'policies' }} · Left →
            Right</span
          >
          <template v-else>
            <FirewallProcessingHelp />
            <FirewallIpGroups v-if="snapshot?.ipGroups.length" :groups="snapshot.ipGroups" />
          </template>
        </div>
        <template v-if="configComparison">
          <AppNotice
            v-if="configComparison.unrelated"
            tone="warning"
            title="No matching policy IDs"
            description="Policies in different Azure resources appear as removals and additions."
          />
          <AppNotice
            v-if="configComparison.gaps.length"
            tone="warning"
            title="Incomplete configuration"
            description="Missing resources can appear as additions or removals."
          >
            <AppDisclosure
              v-for="gap in configComparison.gaps"
              :key="gap.side"
              class="compact-disclosure wrap-anywhere"
              :title="`${gap.side} · ${gap.reasons.length} ${gap.reasons.length === 1 ? 'issue' : 'issues'}`"
            >
              <ul class="space-y-1">
                <li v-for="reason in gap.reasons" :key="reason">{{ reason }}</li>
              </ul>
            </AppDisclosure>
          </AppNotice>
          <FirewallProcessingList :inspection="configComparison" :result="null" />
        </template>
        <FirewallProcessingList
          v-else-if="plan && inspection"
          ref="processingList"
          :inspection="inspection"
          :plan="plan"
          :result="result"
          @back="backToTest"
        />
      </section>
    </div>
  </div>
</template>
