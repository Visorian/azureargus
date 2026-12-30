<script setup lang="ts">
import { useElementSize } from '@vueuse/core'

import type {
  FirewallProcessingPlan,
  FirewallSimulationResult,
} from '#shared/types/firewallAnalyzer'
import type { PolicyInspection } from '~/utils/analyzerInspection'
import { analyzerCollectionState } from '~/utils/analyzerPresentation'
import type { ComparisonTable, ConfigurationChange } from '~/utils/firewallComparison'
import type { RulePointer } from '~/utils/firewallCoverage'
import type { FlowOrigin } from '~/utils/trafficView'

const props = defineProps<{
  plan?: FirewallProcessingPlan
  inspection: PolicyInspection | ComparisonTable
  result: FirewallSimulationResult | null
}>()
defineEmits<{ back: [] }>()
const listId = useId()
const root = useTemplateRef<HTMLElement>('root')
const afterCollections = useTemplateRef<{ $el: HTMLDetailsElement }>('afterCollections')
const {
  afterCollectionsOpen,
  search,
  includeAny,
  addressQuery,
  policy,
  action,
  view,
  filtered,
  ruleCount,
  visibleCollections,
  resources,
  sections,
  groupsExpanded,
  isGroupOpen,
  toggleGroup,
  toggleAllGroups,
  decisionEntry,
  traceByCollection,
  traceFor,
  clearFilters,
  isOpen,
  setCollectionOpen,
} = useAnalyzerProcessing(
  () => props.inspection,
  () => props.result,
)
const comparison = computed(() => ('changes' in props.inspection ? props.inspection : undefined))
const countsByStatus = computed(() => {
  const counts = {
    Added: { rules: 0, other: 0 },
    Changed: { rules: 0, other: 0 },
    Removed: { rules: 0, other: 0 },
  }
  for (const change of comparison.value?.changes ?? []) {
    counts[change.status][change.kind === 'Rule' ? 'rules' : 'other'] += 1
  }
  return counts
})
function previousPriority(change?: ConfigurationChange) {
  if (change?.status !== 'Changed') {
    return
  }
  return change.fields.find((field) => field.label === 'Priority')?.before[0]
}
const resourcesOpen = ref(false)
const filtersOpen = ref(false)
onDeactivated(() => {
  filtersOpen.value = false
})
const actions = computed(() => [
  { label: 'All actions', value: 'all' },
  ...Array.from(
    new Set([
      ...props.inspection.collections.map((row) => row.collection.action),
      ...(comparison.value?.changes.flatMap((change) =>
        change.previousAction ? [change.previousAction] : [],
      ) ?? []),
    ]),
    (value) => ({
      label: value,
      value,
    }),
  ),
])
const views = computed(() => {
  if ('changes' in props.inspection) {
    return []
  }
  const { counts, checked, total, priorityCount } = props.inspection
  const trace = props.result?.trace ?? []
  const states = [
    { label: 'Match', value: 'match' },
    { label: 'No match', value: 'no-match' },
    { label: 'Unresolved', value: 'unknown' },
    { label: 'Skipped', value: 'skipped' },
  ]
  return [
    { label: 'All rules', value: 'all' },
    ...(priorityCount ? [{ label: 'Needs review', value: 'review' }] : []),
    ...(checked < total ? [{ label: 'Needs more data', value: 'limited' }] : []),
    ...Array.from(counts.keys(), (label) => ({ label, value: `issue:${label}` })),
    ...(trace.length > 0 && trace.length < total
      ? [
          { label: 'Reached', value: 'reached' },
          { label: 'Not reached', value: 'unreached' },
        ]
      : []),
    ...states.filter((option) => trace.some((entry) => entry.status === option.value)),
  ]
})
const policies = computed(() => [
  { label: 'All policies', value: 'all' },
  ...(comparison.value?.policies ?? props.plan?.policyChain ?? []).map((p) => ({
    label: p.name,
    value: p.id,
  })),
])
const activeFilters = computed(() =>
  [
    policy.value !== 'all' && policies.value.find((item) => item.value === policy.value)?.label,
    action.value !== 'all' && action.value,
    view.value !== 'all' && views.value.find((item) => item.value === view.value)?.label,
  ].filter(Boolean),
)
const focused = shallowRef<RulePointer & { origin?: FlowOrigin }>()
const showAll = ref(new Set<string>())
const toolbar = useTemplateRef<HTMLElement>('toolbar')
const { height: toolbarHeight } = useElementSize(toolbar, undefined, { box: 'border-box' })
watch([() => props.result, () => props.inspection, search, policy, action, view], () => {
  resourcesOpen.value = false
  focused.value = undefined
  showAll.value.clear()
})
type Row = PolicyInspection['collections'][number]
function selectedIndex(row: Row): number | undefined {
  if (filtered.value) {
    return undefined
  }
  const target =
    focused.value?.collectionId === row.collection.id ? focused.value : decisionEntry.value
  return target?.collectionId === row.collection.id ? target.ruleIndex : undefined
}
function rulesFor(row: Row) {
  const index = selectedIndex(row)
  return index === undefined || showAll.value.has(row.collection.id)
    ? row.rules
    : row.rules.filter((rule) => rule.ruleIndex === index)
}

function toggleAll(id: string) {
  if (showAll.value.has(id)) {
    showAll.value.delete(id)
  } else {
    showAll.value.add(id)
  }
}
function state(id: string) {
  return analyzerCollectionState(traceByCollection.value.get(id))
}
function clearSearch() {
  search.value = ''
  root.value?.querySelector<HTMLInputElement>('#firewall-collection-search')?.focus()
}

function focusElement(element?: HTMLElement | null) {
  element?.focus({ preventScroll: true })
  const collection =
    element?.matches('.processing-rule:first-child') && matchMedia('(width < 40rem)').matches
      ? element.closest('[data-collection-id]')
      : null
  const target = collection ?? element
  target?.scrollIntoView({ behavior: 'instant', block: collection ? 'start' : 'center' })
}
async function focusDecision(target?: RulePointer, origin?: FlowOrigin) {
  clearFilters()
  await nextTick()
  const entry = target ?? decisionEntry.value
  if (!entry) {
    afterCollectionsOpen.value = true
    await nextTick()
    focusElement(afterCollections.value?.$el.querySelector<HTMLElement>('summary'))
    return
  }
  focused.value = { collectionId: entry.collectionId, ruleIndex: entry.ruleIndex, origin }
  setCollectionOpen(entry.collectionId, true)
  await nextTick()
  const selector = `[data-collection-id="${CSS.escape(entry.collectionId)}"] [data-rule-index="${entry.ruleIndex}"]`
  focusElement(root.value?.querySelector<HTMLElement>(selector))
}

async function showRules(filter: string) {
  clearFilters()
  view.value = filter
  await nextTick()
  const first = visibleCollections.value[0]
  if (first) {
    setCollectionOpen(first.collection.id, true)
    await nextTick()
  }
  focusElement(root.value?.querySelector<HTMLElement>('[data-rule-index]'))
}
defineExpose({ focusDecision, showRules })
</script>
<template>
  <div ref="root" class="min-w-0 space-y-3" :style="{ '--toolbar-height': `${toolbarHeight}px` }">
    <div ref="toolbar" class="processing-toolbar">
      <div class="flex flex-wrap items-center gap-2">
        <UInput
          id="firewall-collection-search"
          v-model="search"
          type="text"
          icon="i-lucide-search"
          :placeholder="comparison ? 'Search rules and changes' : 'Search rules'"
          :ui="{ base: search ? 'pe-14!' : undefined, trailing: 'pe-0' }"
          aria-label="Find a collection or rule"
          :spellcheck="false"
          class="min-w-0 flex-1 max-sm:basis-full"
        >
          <template v-if="search" #trailing>
            <UButton
              icon="i-lucide-x"
              aria-label="Clear search"
              color="neutral"
              variant="ghost"
              @click="clearSearch"
            />
          </template>
        </UInput>
        <UPopover
          v-if="policies.length > 2 || actions.length > 2 || views.length > 1"
          v-model:open="filtersOpen"
          :content="{ align: 'end' }"
          :ui="{ content: 'touch-fields w-76 max-w-[calc(100vw-2rem)] space-y-3 p-4' }"
        >
          <UButton
            icon="i-lucide-list-filter"
            variant="outline"
            color="neutral"
            aria-label="Rule filters"
          >
            Filters<span v-if="activeFilters.length">({{ activeFilters.length }})</span>
          </UButton>
          <template #content>
            <UFormField v-if="policies.length > 2" label="Policy">
              <USelect
                v-model="policy"
                aria-label="Filter by policy"
                :items="policies"
                class="w-full"
              />
            </UFormField>
            <UFormField v-if="actions.length > 2" label="Action">
              <USelect
                v-model="action"
                aria-label="Filter by action"
                :items="actions"
                class="w-full"
              />
            </UFormField>
            <UFormField v-if="views.length > 1" label="Checks and evaluation">
              <USelect
                v-model="view"
                aria-label="Filter by evaluation"
                :items="views"
                class="w-full"
                :ui="{ itemLabel: 'whitespace-normal' }"
              />
            </UFormField>
            <UButton class="w-full justify-center" @click="filtersOpen = false">Done</UButton>
          </template>
        </UPopover>
        <UButton
          v-if="inspection.collections.length"
          :disabled="!sections.length"
          :icon="groupsExpanded ? 'i-lucide-fold-vertical' : 'i-lucide-unfold-vertical'"
          variant="outline"
          color="neutral"
          class="w-34 justify-center"
          @click="toggleAllGroups"
        >
          {{ groupsExpanded ? 'Collapse all' : 'Expand all' }}
          <span class="sr-only">policy groups</span>
        </UButton>
        <UButton
          v-if="!comparison"
          class="max-sm:hidden"
          color="neutral"
          variant="ghost"
          icon="i-lucide-arrow-up"
          @click="$emit('back')"
          >Back to test</UButton
        >
      </div>
      <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <div
          v-if="comparison?.changes.length"
          role="group"
          aria-label="Filter changes"
          class="flex flex-wrap items-center gap-1"
        >
          <button
            type="button"
            class="compare-filter"
            :aria-pressed="view === 'all'"
            @click="view = 'all'"
          >
            All
          </button>
          <button
            type="button"
            class="compare-filter"
            :aria-pressed="view === 'changes'"
            @click="view = 'changes'"
          >
            Changes only
          </button>
          <button
            v-for="(count, status) in countsByStatus"
            :key="status"
            type="button"
            class="compare-filter"
            :disabled="!count.rules && !count.other"
            :aria-pressed="view === status"
            @click="view = status"
          >
            <FirewallChangeLabel :status="status" />
            <span class="tabular-nums"
              >{{ count.rules }} {{ count.rules === 1 ? 'rule' : 'rules'
              }}<template v-if="count.other"> · {{ count.other }} other</template></span
            >
          </button>
        </div>
        <span
          v-else-if="comparison"
          role="status"
          class="flex items-center gap-1 font-medium"
          :class="comparison.gaps.length ? 'text-muted' : 'text-success'"
        >
          <UIcon
            :name="comparison.gaps.length ? 'i-lucide-info' : 'i-lucide-circle-check'"
            class="size-4"
          />
          {{
            comparison.gaps.length
              ? 'No differences in the available data'
              : 'No configuration changes'
          }}
        </span>
        <p aria-live="polite">
          <span v-if="filtered">{{ ruleCount }} of </span>{{ inspection.total }}
          {{ inspection.total === 1 ? 'rule' : 'rules' }} · {{ visibleCollections.length }}
          {{ visibleCollections.length === 1 ? 'collection' : 'collections' }}
        </p>
        <span v-if="activeFilters.length" class="font-medium wrap-anywhere text-default">{{
          activeFilters.join(' · ')
        }}</span>
        <label
          v-if="addressQuery"
          class="inline-flex cursor-pointer items-center gap-2 max-lg:min-h-11"
        >
          <input v-model="includeAny" type="checkbox" />Include wildcard addresses (*)
        </label>
        <button
          v-if="filtered"
          type="button"
          class="inline-flex cursor-pointer items-center gap-1 font-medium text-primary hover:underline max-lg:min-h-11"
          @click="clearFilters"
        >
          <UIcon name="i-lucide-x" />Clear filters
        </button>
      </div>
    </div>
    <div
      v-if="!comparison"
      class="sticky top-0 z-3 flex justify-end border-b border-default bg-default sm:hidden"
    >
      <UButton color="neutral" variant="ghost" icon="i-lucide-arrow-up" @click="$emit('back')"
        >Back to test</UButton
      >
    </div>
    <div
      v-if="comparison && resources.length"
      class="divide-y divide-default border-y border-default"
      aria-label="Configuration changes"
      role="region"
    >
      <UButton
        v-if="resources.length > 3"
        color="neutral"
        variant="ghost"
        class="w-full justify-start"
        :icon="resourcesOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
        :aria-expanded="resourcesOpen"
        @click="resourcesOpen = !resourcesOpen"
      >
        Policy and resource changes ({{ resources.length }})
      </UButton>
      <AppDisclosure
        v-for="resource in resources.length > 3 && !resourcesOpen ? [] : resources"
        :key="resource.key"
        class="compact-disclosure"
      >
        <template #summary>
          <span class="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-xs">
            <FirewallChangeLabel :status="resource.status" />
            <span class="font-medium">{{ resource.kind }}</span>
            <strong class="text-sm text-default">{{ resource.name }}</strong>
            <span class="font-normal">{{ resource.fields[0]?.label }}</span>
          </span>
        </template>
        <FirewallComparisonFields :change="resource" :groups="comparison.groups" />
        <code class="block pt-2 text-xs text-muted">{{ resource.resourceId }}</code>
      </AppDisclosure>
    </div>
    <p
      v-if="!visibleCollections.length && !resources.length"
      class="rounded-md border border-default p-4 text-sm"
    >
      <template v-if="comparison">{{
        filtered ? 'No matching rules or changes.' : 'Neither file contains rules.'
      }}</template>
      <template v-else>{{
        filtered ? 'No matching rules.' : 'No rules in this policy chain.'
      }}</template>
    </p>
    <section
      v-for="section in sections"
      :key="section.type"
      :aria-label="`${section.type} collections`"
      class="processing-stage"
      :class="{ 'processing-comparison': comparison }"
    >
      <h3 class="flex items-center gap-3 py-1 text-base font-semibold">
        {{ section.type }}
        <span class="text-xs font-normal text-muted"
          >{{ section.count }} {{ section.count === 1 ? 'collection' : 'collections' }}</span
        >
      </h3>
      <div v-for="{ id, ordinal, first, rows, change, nestedChanges } in section.groups" :key="id">
        <h4>
          <button
            type="button"
            class="processing-group"
            :class="{ 'is-inherited': first.inherited }"
            :aria-expanded="isGroupOpen(id)"
            :aria-controls="`${listId}-group-${ordinal}`"
            @click="toggleGroup(id)"
          >
            <UIcon
              :name="isGroupOpen(id) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
              class="size-4 shrink-0"
            />
            <span class="group-scope" :title="first.inherited ? 'Base policy' : 'Local policy'">
              <UIcon
                :name="first.inherited ? 'i-lucide-globe' : 'i-lucide-network'"
                class="size-4"
              />
              {{ first.inherited ? 'Global' : 'Local' }}
            </span>
            <span class="group-title">
              <strong>{{ first.policyName }}</strong>
              <span aria-hidden="true" class="max-sm:hidden">/</span>
              <span
                ><template v-if="change?.fields[0]?.label === 'Name'"
                  >{{ change.fields[0].before[0] }} → </template
                >{{ first.groupName }}</span
              >
            </span>
            <span class="group-counts">
              <FirewallChangeLabel v-if="change" :status="change.status" />
              <span v-if="comparison && !isGroupOpen(id) && nestedChanges" class="text-primary"
                >{{ nestedChanges }}
                {{ nestedChanges === 1 ? 'nested change' : 'nested changes' }}</span
              >
              <span
                >Group priority
                <template v-if="previousPriority(change)"
                  >{{ previousPriority(change) }} → </template
                >{{ first.groupPriority }}</span
              >
              <span>{{ rows.length }} {{ rows.length === 1 ? 'collection' : 'collections' }}</span>
            </span>
          </button>
        </h4>
        <ol v-show="isGroupOpen(id)" :id="`${listId}-group-${ordinal}`">
          <li v-for="row in rows" :key="row.collection.id" :value="row.ordinal">
            <AppDisclosure
              :data-collection-id="row.collection.id"
              :data-change="row.change?.status"
              class="max-sm:scroll-mt-12"
              :data-state="result ? state(row.collection.id) : undefined"
              :data-tone="
                state(row.collection.id) === 'Unresolved'
                  ? 'warning'
                  : row.collection.action === 'Deny'
                    ? 'error'
                    : 'success'
              "
              :open="isOpen(row.collection.id)"
              :title="row.collection.name"
              @update:open="setCollectionOpen(row.collection.id, $event)"
            >
              <template #summary>
                <span class="processing-collection">
                  <span class="text-xs font-normal text-muted tabular-nums"
                    ><UIcon v-if="comparison" name="i-lucide-folder" class="size-4" /><template
                      v-else
                      ><span class="sr-only">Processing position </span>#{{ row.ordinal }}</template
                    ></span
                  >
                  <span class="font-semibold wrap-anywhere">{{ row.collection.name }}</span>
                  <span class="font-medium text-(--status-color)"
                    ><span v-if="row.change?.previousAction" class="text-muted"
                      >{{ row.change.previousAction }} → </span
                    >{{ row.collection.action }}</span
                  >
                  <span class="text-xs font-normal text-muted"
                    >Priority
                    <template v-if="previousPriority(row.change)"
                      >{{ previousPriority(row.change) }} → </template
                    >{{ row.collection.priority }}</span
                  >
                  <span class="text-xs font-normal text-muted">
                    <template v-if="row.rules.length < row.totalRules"
                      >{{ row.rules.length }} of
                    </template>
                    {{ row.totalRules }} {{ row.totalRules === 1 ? 'rule' : 'rules' }}
                  </span>
                  <span class="flex flex-wrap items-center gap-1 text-xs">
                    <FirewallChangeLabel v-if="row.change" :status="row.change.status" />
                    <span v-if="comparison && row.ruleChanges" class="text-primary"
                      >{{ row.ruleChanges }}
                      {{ row.ruleChanges === 1 ? 'affected rule' : 'affected rules' }}</span
                    >
                    <span
                      v-else-if="row.rules.some((rule) => rule.priority)"
                      class="inline-flex items-center gap-1 text-warning"
                      ><UIcon name="i-lucide-triangle-alert" />Review</span
                    >
                    <span
                      v-else-if="row.rules.some((rule) => rule.issues.length)"
                      class="font-normal text-muted"
                      >Redundant</span
                    >
                    <span
                      v-if="result"
                      :class="
                        state(row.collection.id) === 'Matching rule' ||
                        state(row.collection.id) === 'Unresolved'
                          ? 'text-(--status-color)'
                          : 'font-normal text-muted'
                      "
                      >{{ state(row.collection.id) }}</span
                    >
                  </span>
                </span>
              </template>
              <div v-if="isOpen(row.collection.id)" class="space-y-2">
                <div
                  v-if="selectedIndex(row) !== undefined && row.rules.length > 1"
                  class="flex flex-wrap items-center gap-2 text-xs text-muted"
                >
                  <span
                    >{{ selectedIndex(row) }} earlier ·
                    {{ row.rules.length - (selectedIndex(row) ?? 0) - 1 }} later in this
                    collection</span
                  >
                  <UButton
                    variant="outline"
                    color="neutral"
                    :aria-expanded="showAll.has(row.collection.id)"
                    @click="toggleAll(row.collection.id)"
                  >
                    {{
                      showAll.has(row.collection.id)
                        ? 'Show selected rule only'
                        : `Show all ${row.rules.length} rules`
                    }}
                  </UButton>
                </div>
                <FirewallComparisonFields
                  v-if="
                    comparison &&
                    row.change?.status === 'Changed' &&
                    (!row.rules.length ||
                      row.change.fields.some((f) => f.label === 'Rule type' || f.label === 'Name'))
                  "
                  :change="row.change"
                  :groups="comparison.groups"
                />
                <p
                  v-if="comparison && !row.rules.length && !row.change"
                  class="py-2 text-sm text-muted"
                >
                  {{ row.collection.rules.length ? 'No rule changes' : 'Empty collection' }}
                </p>
                <ol class="divide-y divide-default">
                  <FirewallProcessingRule
                    v-for="detail in rulesFor(row)"
                    :key="
                      comparison
                        ? (comparison.ruleChanges.get(detail.rule)?.key ?? detail.ruleIndex)
                        : detail.ruleIndex
                    "
                    :detail="detail"
                    :comparison="comparison"
                    :flow-origin="
                      focused?.collectionId === detail.collectionId &&
                      focused.ruleIndex === detail.ruleIndex
                        ? focused.origin
                        : undefined
                    "
                    :collections="inspection.byId"
                    :complete="plan?.complete ?? false"
                    :entry="traceFor(detail.collectionId, detail.ruleIndex)"
                    :result="result"
                    :missing-ids="plan?.missingIpGroupIds ?? []"
                    :aria-current="
                      selectedIndex(row) === detail.ruleIndex &&
                      (!focused || focused.collectionId === detail.collectionId)
                        ? 'true'
                        : undefined
                    "
                    :compact="
                      Boolean(comparison) ||
                      (row.rules.length > 1 &&
                        (!detail.priority || row.rules.length > 10) &&
                        view !== 'limited' &&
                        selectedIndex(row) !== detail.ruleIndex)
                    "
                    @inspect="focusDecision"
                  />
                </ol>
              </div>
            </AppDisclosure>
          </li>
        </ol>
      </div>
    </section>
    <AppDisclosure
      v-if="!comparison"
      ref="afterCollections"
      v-model:open="afterCollectionsOpen"
      title="After collections: infrastructure and default deny"
    >
      <p class="text-sm text-muted">
        Unmatched outbound application traffic can reach Azure's built-in infrastructure collection.
        The snapshot cannot confirm that match. Otherwise the default action is deny.
      </p>
    </AppDisclosure>
  </div>
</template>
