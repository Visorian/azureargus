<script setup lang="ts">
import type { FirewallSimulationResult, SimulationTraceEntry } from '#shared/types/firewallAnalyzer'
import type { InspectedRule, PolicyInspection } from '~/utils/analyzerInspection'
import { needsReview } from '~/utils/analyzerInspection'
import { addressSummary, analyzerReason, ANALYZER_TRACE_LABELS } from '~/utils/analyzerPresentation'
import type { ComparisonTable } from '~/utils/firewallComparison'
import type { RulePointer } from '~/utils/firewallCoverage'
import type { FlowOrigin } from '~/utils/trafficView'

const props = defineProps<{
  detail: InspectedRule
  comparison?: ComparisonTable
  flowOrigin?: FlowOrigin
  collections: PolicyInspection['byId']
  entry?: SimulationTraceEntry
  result: FirewallSimulationResult | null
  missingIds: string[]
  compact: boolean
  complete: boolean
}>()
defineEmits<{ inspect: [target: RulePointer, origin?: FlowOrigin] }>()
const summaryId = useId()
const change = computed(() => props.comparison?.ruleChanges.get(props.detail.rule))
const expanded = ref(false)
const jsonOpen = ref(false)
const leftJsonOpen = ref(false)
const previous = computed(() => props.comparison?.previousRules.get(props.detail.rule))
const impacts = computed(() => props.comparison?.groupImpacts.get(props.detail.rule))
const currentSide = computed(() => (change.value?.status === 'Removed' ? 'Left' : 'Right'))
const mainFinding = computed(
  () => props.detail.issues.find((issue) => needsReview(issue)) ?? props.detail.issues[0],
)
const endpoints = computed(() => ({ Source: props.detail.from, Destination: props.detail.to }))
const wouldMatch = computed(
  () =>
    props.result?.laterMatch?.collectionId === props.detail.collectionId &&
    !props.result.laterMatch.unresolved &&
    props.result.laterMatch.ruleIndex === props.detail.ruleIndex,
)
const traceTone = computed(() => {
  if (props.entry?.status === 'unknown') {
    return 'warning'
  }
  if (props.entry?.status === 'match') {
    return props.result?.verdict === 'Indeterminate' ? 'warning' : 'success'
  }
  return 'neutral'
})
</script>
<template>
  <li
    tabindex="-1"
    :aria-label="detail.rule.name"
    :data-rule-index="detail.ruleIndex"
    :data-change="change?.status"
    class="processing-rule wrap-anywhere"
  >
    <div v-if="compact" class="rule-summary">
      <button
        type="button"
        class="rule-toggle"
        :aria-expanded="expanded"
        :aria-describedby="expanded ? undefined : summaryId"
        @click="expanded = !expanded"
      >
        <UIcon
          :name="expanded ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
          class="size-4 text-muted"
        />
        <span class="text-xs text-muted"
          ><template v-if="change?.status === 'Removed'">−</template
          ><template v-else>{{ detail.ruleIndex + 1 }}.</template></span
        >
        <strong :class="expanded ? 'col-start-3 col-end-[-1]' : 'truncate'">
          {{ detail.rule.name }}
          <FirewallChangeLabel v-if="change && expanded" class="ml-2" :status="change.status" />
        </strong>
      </button>
      <span v-if="!expanded" :id="summaryId" class="rule-fields">
        <span
          v-for="(parts, label) in endpoints"
          :key="label"
          class="flex min-w-0 items-center gap-1 text-xs"
        >
          <span class="sr-only">{{ label }}</span>
          <span v-if="label === 'Destination'" aria-hidden="true">→</span>
          <FirewallAddressLink v-if="parts[0]?.groupId" :parts="parts">
            <span class="truncate underline decoration-dotted underline-offset-2">{{
              addressSummary(parts)
            }}</span>
          </FirewallAddressLink>
          <span v-else class="truncate">{{ addressSummary(parts) }}</span>
        </span>
        <span class="truncate font-mono text-xs">{{ detail.service }}</span>
        <span v-if="change || impacts" class="flex flex-col items-start text-xs">
          <FirewallChangeLabel v-if="change" :status="change.status" />
          <span v-if="impacts" class="flex items-center gap-1 font-medium text-primary"
            ><UIcon name="i-lucide-boxes" class="size-3.5" />IP group changed</span
          >
          <span v-else-if="change?.status === 'Changed'" class="font-normal text-muted">
            {{ change.fields[0]?.label
            }}<template v-if="change.fields.length > 1"> +{{ change.fields.length - 1 }}</template>
          </span>
        </span>
        <span
          v-else-if="result || mainFinding || detail.limit"
          class="grid gap-1 text-xs text-muted"
        >
          <FirewallFindingLabel v-if="mainFinding" :finding="mainFinding" />
          <span v-else-if="detail.limit">{{ detail.limit.label }} </span>
          <AppStatusLabel
            v-if="entry && traceTone !== 'neutral'"
            :label="ANALYZER_TRACE_LABELS[entry.status]"
            :tone="traceTone"
          />
          <span v-else-if="result">{{
            entry ? ANALYZER_TRACE_LABELS[entry.status] : 'Not reached'
          }}</span>
        </span>
      </span>
    </div>
    <div v-if="!compact || expanded" class="space-y-2 py-3">
      <div v-if="!compact || result" class="flex flex-wrap items-center gap-2">
        <span v-if="!compact" class="text-xs text-muted">{{ detail.ruleIndex + 1 }}.</span>
        <strong v-if="!compact" class="text-sm">{{ detail.rule.name }}</strong>
        <FirewallTrafficFlowModal
          v-if="flowOrigin"
          :detail="flowOrigin.detail"
          :collections="collections"
          :complete="complete"
          :back="flowOrigin"
          @inspect="(target, origin) => $emit('inspect', target, origin)"
        />
        <span v-if="entry" class="inline-flex flex-wrap items-center gap-2 text-xs">
          <AppStatusLabel :label="ANALYZER_TRACE_LABELS[entry.status]" :tone="traceTone" />
          {{ analyzerReason(entry.reason, missingIds) }}
        </span>
        <span v-else-if="result" class="text-xs text-muted">
          Not reached{{ wouldMatch ? ' · Would match after the deciding rule' : '' }}
        </span>
      </div>
      <div
        v-for="issue in detail.issues"
        :key="issue.reason"
        class="grid min-w-0 items-center gap-x-4 text-sm lg:grid-cols-[minmax(0,1fr)_fit-content(48%)]"
      >
        <div>
          <FirewallFindingLabel :finding="issue" />
          <p class="mt-0.5 max-w-prose text-[13px] text-muted">{{ issue.reason }}</p>
        </div>
        <div v-if="issue.earlier?.length" class="flex flex-wrap items-center gap-x-4">
          <FirewallTrafficFlowModal
            :detail="detail"
            :collections="collections"
            :complete="complete"
            @inspect="(target, origin) => $emit('inspect', target, origin)"
          />
          <FirewallContributingRules
            :rules="issue.earlier"
            :collections="collections"
            @inspect="$emit('inspect', $event)"
          />
        </div>
      </div>
      <p v-if="detail.limit" class="text-xs text-muted">
        <strong>{{ detail.limit.label }}</strong>
        <span v-if="!detail.issues.some((issue) => issue.reason === detail.limit?.reason)">
          · {{ detail.limit.reason }}</span
        >
      </p>
      <FirewallComparisonFields
        v-if="comparison && change?.status === 'Changed'"
        :change="change"
        :groups="comparison.groups"
      />
      <template v-if="comparison">
        <div v-for="group in impacts" :key="group.key">
          <p class="mb-1 flex flex-wrap items-center gap-1 text-xs text-primary">
            <UIcon name="i-lucide-boxes" class="size-4" />IP group changed · {{ group.name }}
          </p>
          <FirewallComparisonFields :change="group" :groups="comparison.groups" />
        </div>
        <p class="text-xs font-medium text-muted">{{ currentSide }} configuration</p>
      </template>
      <dl
        class="grid gap-3 border-t border-default pt-2 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.65fr)]"
      >
        <div v-for="(parts, label) in endpoints" :key="label" class="min-w-0">
          <dt class="mb-1 text-xs font-medium text-muted">{{ label }}</dt>
          <dd class="space-y-2">
            <div v-for="(part, index) in parts.slice(0, 3)" :key="index">
              <FirewallAddressLink v-if="part.groupId || part.values.length > 2" :parts="[part]">
                <UIcon v-if="part.groupId" name="i-lucide-boxes" class="size-4 shrink-0" />
                <span
                  v-if="part.label"
                  class="min-w-0 font-medium wrap-anywhere underline decoration-dotted underline-offset-2"
                  >{{ part.label }}</span
                >
                <span
                  v-if="part.values.length > 2"
                  class="shrink-0 text-xs"
                  :class="{ 'text-muted': part.label }"
                >
                  <span v-if="!part.label" class="sr-only">{{ label }} </span>
                  {{ part.values.length }}
                  {{ part.groupId || !part.label ? 'addresses' : 'entries' }}
                </span>
              </FirewallAddressLink>
              <span v-else-if="part.label" class="text-sm font-medium">{{ part.label }}</span>
              <span v-if="part.missing || !part.values.length" class="text-xs text-warning">
                {{ part.missing ? 'Missing IP group' : 'Empty group · Rule skipped' }}
              </span>
              <ul
                v-else-if="part.values.length <= 2"
                class="grid gap-1 font-mono text-[13px] tabular-nums"
              >
                <li v-for="(value, i) in part.values" :key="i">{{ value }}</li>
              </ul>
            </div>
            <FirewallAddressLink v-if="parts.length > 3" :parts="parts.slice(3)">
              <span class="text-xs"
                >+{{ parts.length - 3 }} more<span class="sr-only">
                  {{ label.toLowerCase() }} entries</span
                ></span
              >
            </FirewallAddressLink>
            <span v-if="!parts.length" class="text-muted">—</span>
          </dd>
        </div>
        <div class="min-w-0">
          <dt class="mb-1 text-xs font-medium text-muted">Protocol / port</dt>
          <dd class="max-h-24 overflow-y-auto font-mono text-[13px]">{{ detail.service }}</dd>
          <template v-if="detail.translation">
            <dt class="mt-2 mb-1 text-xs font-medium text-muted">Translated destination</dt>
            <dd class="font-mono text-[13px]">{{ detail.translation }}</dd>
          </template>
        </div>
      </dl>
      <AppDisclosure
        v-if="previous && change?.status === 'Changed'"
        v-model:open="leftJsonOpen"
        class="compact-disclosure"
        title="Left rule JSON"
      >
        <AppRawRecord
          v-if="leftJsonOpen"
          :label="previous.rule.name"
          :value="JSON.stringify(previous.rule.properties, null, 2)"
        />
      </AppDisclosure>
      <AppDisclosure
        v-model:open="jsonOpen"
        class="compact-disclosure"
        :title="comparison ? `${currentSide} rule JSON` : 'Rule JSON'"
        ><AppRawRecord
          v-if="jsonOpen"
          :label="detail.rule.name"
          :value="JSON.stringify(detail.rule.properties, null, 2)"
      /></AppDisclosure>
    </div>
  </li>
</template>
