<script setup lang="ts">
import type {
  FirewallSimulationResult,
  SimulatorExpectation,
  SimulatorTraffic,
} from '#shared/types/firewallSimulator'
import { verifyFirewallOutcome } from '#shared/utils/firewallSimulator'
import type { RulePointer } from '~/utils/firewallCoverage'
import { closestRules, ruleEvidence } from '~/utils/simulatorInspection'
import type { PolicyInspection } from '~/utils/simulatorInspection'
import {
  simulatorResultPresentation,
  SIMULATOR_TRACE_LABELS,
  verificationTone,
} from '~/utils/simulatorPresentation'

const props = defineProps<{
  result: FirewallSimulationResult
  traffic: SimulatorTraffic
  inspection: PolicyInspection
  policy: { label: string; value: string }
  summary: string
  notes: string[]
  needsConfiguration: boolean
  expected: SimulatorExpectation
}>()
defineEmits<{ inspect: [target?: RulePointer]; review: [] }>()
const heading = useTemplateRef<HTMLHeadingElement>('heading')
const panel = useTemplateRef<HTMLElement>('panel')
const presentation = computed(() => simulatorResultPresentation(props.result))
const verification = computed(() =>
  verifyFirewallOutcome(props.result.verdict, props.expected, props.result.cause),
)
const outcomeTone = computed(() => verificationTone(verification.value, presentation.value.tone))
const later = computed(() =>
  props.result.laterMatch
    ? props.inspection.byId.get(props.result.laterMatch.collectionId)
    : undefined,
)
const laterExplanation = computed(() => {
  const action = later.value?.collection.action
  const unresolved = props.result.laterMatch?.unresolved
  if (!unresolved) {
    return `would also match (${action}).`
  }
  return unresolved.condition
    ? `(${action}) would match if ${unresolved.condition}.`
    : `(${action}) has an unresolved target. ${unresolved.reason}`
})
const evidence = computed(() => {
  if (props.result.cause === 'incomplete-policy') {
    return
  }
  const entry = props.result.trace.find(
    (step) => step.status === 'unknown' || step.status === 'match',
  )
  return entry ? ruleEvidence(props.inspection, entry, props.traffic) : undefined
})
const alternatives = computed(() => {
  if (props.result.cause !== 'unresolved-rule') {
    return []
  }
  return props.result.trace
    .filter((entry) => entry.status === 'unknown' || entry.status === 'match')
    .map((entry) => {
      const row = props.inspection.byId.get(entry.collectionId)
      const unknown = entry.checks?.filter((check) => check.status === 'unknown') ?? []
      const condition = unknown.length === 1 ? unknown[0]?.condition : undefined
      const detail = row?.rules[entry.ruleIndex]
      return {
        entry,
        detail,
        action: row?.collection.action,
        label: `#${row?.ordinal} ${row?.collection.name} / ${entry.ruleName}`,
        checks:
          entry.status === 'match'
            ? ruleEvidence(props.inspection, entry, props.traffic)?.checks
            : undefined,
        condition,
        reason: condition ? '' : unknown.map((check) => check.reason).join(' '),
      }
    })
})
const expandedPaths = ref(false)
const expandedSuggestions = ref(false)
watch(
  () => props.result.trace,
  () => {
    expandedPaths.value = false
    expandedSuggestions.value = false
  },
)
const middlePaths = computed(() =>
  alternatives.value.length > 4 ? alternatives.value.slice(1, -1) : [],
)
const middleActions = computed(() =>
  [...new Set(middlePaths.value.map((path) => path.action))].join(', '),
)
const visiblePaths = computed(() => {
  const paths = alternatives.value
  return expandedPaths.value || middlePaths.value.length === 0
    ? paths
    : paths.filter((_, index) => index === 0 || index === paths.length - 1)
})
const closest = computed(() =>
  props.result.cause === 'default-deny' ||
  props.result.cause === 'infrastructure' ||
  (props.result.cause === 'unresolved-rule' && props.result.trace.at(-1)?.status !== 'match')
    ? closestRules(props.inspection, props.result, props.traffic, props.expected)
    : [],
)
const deferSuggestions = computed(
  () =>
    props.result.verdict === 'Indeterminate' &&
    props.expected === 'Any' &&
    closest.value.length > 0 &&
    closest.value.every((row) => row.collection.action === 'Deny'),
)
const skipped = computed(
  () => props.result.trace.filter((entry) => entry.status === 'skipped').length,
)
function focus() {
  heading.value?.focus({ preventScroll: true })
  const element = panel.value
  if (element) {
    element.scrollIntoView({
      block: element.clientHeight > window.innerHeight - 110 ? 'start' : 'nearest',
      behavior: 'instant',
    })
  }
}
defineExpose({ focus })
</script>
<template>
  <section
    ref="panel"
    role="status"
    aria-live="off"
    aria-labelledby="simulation-result"
    class="simulator-result min-w-0 space-y-3 wrap-anywhere"
    :data-tone="outcomeTone"
  >
    <div>
      <h2
        id="simulation-result"
        ref="heading"
        tabindex="-1"
        class="flex items-center gap-2 text-xl font-semibold"
        :class="verification ? 'text-default' : 'text-(--status-color)'"
      >
        <AppStatusIcon v-if="!verification" :tone="presentation.tone" class="size-6 shrink-0" />
        {{ presentation.label }}
      </h2>
      <p
        v-if="verification"
        class="mt-1 flex items-center gap-1 font-semibold text-(--status-color)"
      >
        <AppStatusIcon :tone="outcomeTone" class="size-5 shrink-0" />
        {{ verification }} · expected {{ expected }}
      </p>
      <p class="mt-1 text-sm text-muted">
        {{ traffic.direction === 'inbound' ? 'Inbound' : 'Outbound' }} {{ traffic.protocol }}
        <code>{{ traffic.sourceIp }}</code> →
        <code
          >{{ traffic.destinationIp
          }}{{ traffic.protocol === 'ICMP' ? '' : `:${traffic.destinationPort}` }}</code
        >
        <span v-if="traffic.applicationProtocol !== 'None'">
          · {{ traffic.applicationProtocol.toUpperCase() }} {{ traffic.targetFqdn }}</span
        >
      </p>
    </div>
    <template v-if="evidence">
      <div v-if="alternatives.length" class="space-y-1 text-sm">
        <p v-if="result.verdict !== 'Indeterminate'" class="font-medium">
          Every path gives the same outcome. Only the deciding rule is uncertain.
        </p>
        <h3 v-else class="font-semibold">Possible outcomes in processing order</h3>
        <ol class="divide-y divide-default">
          <template
            v-for="(path, index) in visiblePaths"
            :key="`${path.entry.collectionId}:${path.entry.ruleIndex}`"
          >
            <li class="py-1">
              <p>
                <span v-if="index > 0">Otherwise </span><strong>{{ path.action }}</strong>
                <span v-if="path.detail?.translation"> → {{ path.detail.translation }}</span>
                <template v-if="path.entry.status === 'unknown'">
                  if {{ path.condition ?? 'this rule matches' }}</template
                >
                <span class="max-sm:hidden"> · </span>
                <button
                  type="button"
                  class="cursor-pointer text-left font-medium underline underline-offset-2 max-sm:block max-sm:min-h-11"
                  @click="$emit('inspect', path.entry)"
                >
                  {{ path.label }}
                </button>
              </p>
              <p v-if="path.reason" class="text-xs text-muted">{{ path.reason }}</p>
              <div
                v-if="path.checks"
                class="flex flex-wrap gap-x-3 gap-y-1 py-1 text-xs text-muted"
              >
                <span v-for="check in path.checks" :key="check.field">
                  {{ check.field }} <code class="text-default">{{ check.expected }}</code>
                </span>
              </div>
              <FirewallRuleWarnings v-if="path.detail" :detail="path.detail" />
            </li>
            <li v-if="index === 0 && middlePaths.length">
              <UButton
                color="neutral"
                variant="link"
                :aria-expanded="expandedPaths"
                class="max-w-full whitespace-normal"
                :icon="expandedPaths ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
                @click="expandedPaths = !expandedPaths"
              >
                {{
                  expandedPaths
                    ? 'Collapse intermediate rules'
                    : `Show ${middlePaths.length} more rules (${middleActions})`
                }}
              </UButton>
            </li>
          </template>
        </ol>
        <p v-if="alternatives.at(-1)?.entry.status !== 'match'">
          Otherwise <strong>Deny by default</strong
          ><span
            v-if="
              traffic.direction === 'outbound' &&
              traffic.protocol === 'TCP' &&
              traffic.applicationProtocol !== 'None'
            "
          >
            unless Azure allows this platform host</span
          >.
        </p>
      </div>
      <div v-else>
        <p class="font-semibold">
          {{ evidence.collection.name }} / {{ evidence.detail.rule.name }}
        </p>
        <p class="text-sm text-muted">
          #{{ evidence.ordinal }} {{ evidence.collection.ruleType }} ·
          {{ evidence.collection.policyName
          }}{{ evidence.collection.inherited ? ' (inherited)' : '' }} /
          {{ evidence.collection.groupName }}
        </p>
      </div>
      <p v-if="result.laterMatch && later" class="text-sm">
        <button
          type="button"
          class="cursor-pointer text-left font-semibold underline max-sm:block max-sm:min-h-11"
          @click="$emit('inspect', result.laterMatch)"
        >
          #{{ later.ordinal }} {{ later.collection.name }} / {{ result.laterMatch.ruleName }}
        </button>
        {{ laterExplanation }}
        {{
          alternatives.length
            ? 'Every path stops before this rule.'
            : `#${evidence.ordinal} ${evidence.detail.rule.name} decides first.`
        }}
      </p>
      <FirewallRuleWarnings v-if="!alternatives.length" :detail="evidence.detail" />
      <p v-if="result.translation && !alternatives.length" class="text-sm font-semibold">
        Translated endpoint <code>{{ result.translation }}</code>
      </p>
      <table class="evidence-table">
        <caption v-if="alternatives.length" class="pb-1 text-left text-xs font-medium text-muted">
          First unresolved rule ·
          {{ evidence.detail.rule.name }}
        </caption>
        <caption v-else class="sr-only">
          Connection compared with the rule
        </caption>
        <thead>
          <tr>
            <th>Condition</th>
            <th>Tested</th>
            <th>Rule value</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="check in evidence.checks" :key="check.field">
            <th scope="row">
              <span class="flex items-center gap-1">
                <AppStatusIcon
                  :tone="check.status === 'match' ? 'success' : 'warning'"
                  :class="check.status === 'match' ? 'text-success' : 'text-warning'"
                  class="size-4 shrink-0"
                />
                <span class="sr-only">{{ SIMULATOR_TRACE_LABELS[check.status] }}</span
                >{{ check.field }}
              </span>
            </th>
            <td>{{ check.tested }}</td>
            <td>{{ check.expected }}</td>
          </tr>
        </tbody>
      </table>
    </template>
    <template v-else>
      <p v-if="result.cause === 'infrastructure'" class="font-medium">
        Default deny applies unless Azure allows this platform host.
      </p>
      <p class="text-sm">
        {{
          result.cause === 'infrastructure'
            ? 'Platform match indeterminate · Azure’s built-in infrastructure collection is unavailable offline.'
            : result.cause === 'incomplete-policy'
              ? 'The incomplete configuration above prevents a conclusive result.'
              : summary
        }}
      </p>
    </template>
    <UButton
      v-if="deferSuggestions"
      color="neutral"
      variant="link"
      :aria-expanded="expandedSuggestions"
      :icon="expandedSuggestions ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
      @click="expandedSuggestions = !expandedSuggestions"
    >
      {{ expandedSuggestions ? 'Hide closest rules' : `Show closest rules (${closest.length})` }}
    </UButton>
    <div v-if="closest.length && (!deferSuggestions || expandedSuggestions)">
      <h3 class="text-sm font-semibold">Closest rules</h3>
      <p v-if="expected !== 'Any'" class="text-xs text-muted">Expected {{ expected }}</p>
      <ul class="mt-1 divide-y divide-default">
        <li v-for="row in closest" :key="`${row.ordinal}-${row.entry.ruleIndex}`">
          <button
            type="button"
            class="w-full cursor-pointer py-1.5 text-left text-sm hover:bg-muted"
            @click="$emit('inspect', row.entry)"
          >
            <span class="font-medium underline">{{ row.entry.ruleName }}</span> ·
            {{ row.collection.action }}
            <span v-for="check in row.misses" :key="check.field" class="block text-xs text-muted">
              {{ check.field }} mismatch · tested {{ check.tested }}, rule expects
              {{
                check.expected.length > 100 ? `${check.expected.slice(0, 100)}…` : check.expected
              }}
            </span>
          </button>
        </li>
      </ul>
    </div>
    <ul v-if="notes.length" class="list-disc space-y-1 pl-4 text-sm">
      <li v-for="note in notes" :key="note">{{ note }}</li>
    </ul>
    <p class="text-xs text-muted">
      {{ result.trace.length - skipped }} checked · {{ skipped }} skipped ·
      {{ inspection.total - result.trace.length }} not reached
    </p>
    <div class="flex flex-wrap gap-2">
      <UButton
        v-if="result.cause !== 'incomplete-policy'"
        color="neutral"
        variant="outline"
        icon="i-lucide-list-filter"
        @click="$emit('inspect')"
        >Inspect evaluation</UButton
      >
      <UButton
        v-if="needsConfiguration"
        color="neutral"
        variant="outline"
        icon="i-lucide-folder-open"
        @click="$emit('review')"
        >Review configuration</UButton
      >
    </div>
    <AppDisclosure :title="`Evaluated policy · ${policy.label}`" class="compact-disclosure"
      ><code class="text-xs">{{ policy.value }}</code></AppDisclosure
    >
  </section>
</template>
