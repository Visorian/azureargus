<script setup lang="ts">
import { useElementSize } from '@vueuse/core'

import type {
  FirewallProcessingPlan,
  FirewallSimulationResult,
} from '#shared/types/firewallSimulator'
import type { RulePointer } from '~/utils/firewallCoverage'
import type { PolicyInspection } from '~/utils/simulatorInspection'
import { simulatorCollectionState } from '~/utils/simulatorPresentation'
import type { FlowOrigin } from '~/utils/trafficView'

const props = defineProps<{
  plan: FirewallProcessingPlan
  inspection: PolicyInspection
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
} = useSimulatorProcessing(
  () => props.inspection,
  () => props.result,
)
const filtersOpen = ref(false)
onDeactivated(() => {
  filtersOpen.value = false
})
const actions = computed(() => [
  { label: 'All actions', value: 'all' },
  ...Array.from(new Set(props.plan.collections.map((row) => row.action)), (value) => ({
    label: value,
    value,
  })),
])
const views = computed(() => {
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
  ...props.plan.policyChain.map((p) => ({ label: p.name, value: p.id })),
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
  return simulatorCollectionState(traceByCollection.value.get(id))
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
          placeholder="Search rules"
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
          class="max-sm:hidden"
          color="neutral"
          variant="ghost"
          icon="i-lucide-arrow-up"
          @click="$emit('back')"
          >Back to test</UButton
        >
      </div>
      <div class="mt-2 flex flex-wrap items-center gap-x-3 text-xs text-muted">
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
    <div class="sticky top-0 z-3 flex justify-end border-b border-default bg-default sm:hidden">
      <UButton color="neutral" variant="ghost" icon="i-lucide-arrow-up" @click="$emit('back')"
        >Back to test</UButton
      >
    </div>
    <p v-if="!visibleCollections.length" class="rounded-md border border-default p-4 text-sm">
      {{ filtered ? 'No matching rules.' : 'No rules in this policy chain.' }}
    </p>
    <section
      v-for="section in sections"
      :key="section.type"
      :aria-label="`${section.type} collections`"
      class="processing-stage"
    >
      <h3 class="flex items-center gap-3 py-1 text-base font-semibold">
        {{ section.type }}
        <span class="text-xs font-normal text-muted"
          >{{ section.count }} {{ section.count === 1 ? 'collection' : 'collections' }}</span
        >
      </h3>
      <div v-for="{ id, ordinal, first, rows } in section.groups" :key="id">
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
            <span
              class="group-scope"
              :title="first.inherited ? 'Inherited policy' : 'Selected policy'"
            >
              <UIcon
                :name="first.inherited ? 'i-lucide-globe' : 'i-lucide-network'"
                class="size-4"
              />
              {{ first.inherited ? 'Global' : 'Local' }}
            </span>
            <span class="group-title">
              <strong>{{ first.policyName }}</strong>
              <span aria-hidden="true" class="max-sm:hidden">/</span>
              <span>{{ first.groupName }}</span>
            </span>
            <span class="group-counts">
              <span>Group priority {{ first.groupPriority }}</span>
              <span>{{ rows.length }} {{ rows.length === 1 ? 'collection' : 'collections' }}</span>
            </span>
          </button>
        </h4>
        <ol v-show="isGroupOpen(id)" :id="`${listId}-group-${ordinal}`">
          <li v-for="row in rows" :key="row.collection.id" :value="row.ordinal">
            <AppDisclosure
              :data-collection-id="row.collection.id"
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
                    ><span class="sr-only">Processing position </span>#{{ row.ordinal }}</span
                  >
                  <span class="font-semibold wrap-anywhere">{{ row.collection.name }}</span>
                  <span class="font-medium text-(--status-color)">{{ row.collection.action }}</span>
                  <span class="text-xs font-normal text-muted"
                    >Priority {{ row.collection.priority }}</span
                  >
                  <span class="text-xs font-normal text-muted"
                    >{{ row.rules.length }} {{ row.rules.length === 1 ? 'rule' : 'rules' }}</span
                  >
                  <span class="flex flex-wrap items-center gap-1 text-xs">
                    <span
                      v-if="row.rules.some((rule) => rule.priority)"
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
                <ol class="divide-y divide-default">
                  <FirewallProcessingRule
                    v-for="detail in rulesFor(row)"
                    :key="detail.ruleIndex"
                    :detail="detail"
                    :flow-origin="
                      focused?.collectionId === detail.collectionId &&
                      focused.ruleIndex === detail.ruleIndex
                        ? focused.origin
                        : undefined
                    "
                    :collections="inspection.byId"
                    :complete="plan.complete"
                    :entry="traceFor(detail.collectionId, detail.ruleIndex)"
                    :result="result"
                    :missing-ids="plan.missingIpGroupIds"
                    :aria-current="
                      selectedIndex(row) === detail.ruleIndex &&
                      (!focused || focused.collectionId === detail.collectionId)
                        ? 'true'
                        : undefined
                    "
                    :compact="
                      row.rules.length > 1 &&
                      (!detail.priority || row.rules.length > 10) &&
                      view !== 'limited' &&
                      selectedIndex(row) !== detail.ruleIndex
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
