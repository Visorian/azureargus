import type { Ref, ComputedRef } from 'vue'

import type {
  FirewallSimulationResult,
  ProcessingCollection,
  SimulationTraceEntry,
  AnalyzerRuleType,
} from '#shared/types/firewallAnalyzer'
import { addressRange, firewallResourceKey } from '#shared/utils/firewallAnalyzer'
import { ruleContainsTarget } from '~/utils/analyzerInspection'
import type { PolicyInspection } from '~/utils/analyzerInspection'
import type { ComparisonTable, ConfigurationChange } from '~/utils/firewallComparison'

type Rows = (PolicyInspection['collections'][number] & {
  change?: ConfigurationChange
  groupChange?: ConfigurationChange
  ruleChanges: number
  totalRules: number
})[]
interface PolicyGroup {
  id: string
  ordinal: number
  first: ProcessingCollection
  rows: Rows
  change?: ConfigurationChange
  nestedChanges: number
}

function groupId(collection: ProcessingCollection) {
  return `${collection.ruleType}:${collection.policyId}/ruleCollectionGroups/${collection.groupName}`
}

function policyGroups(rows: Rows) {
  const groups: PolicyGroup[] = []
  for (const row of rows) {
    const { collection } = row
    const id = groupId(collection)
    const previous = groups.at(-1)
    const nestedChanges = row.ruleChanges + Number(Boolean(row.change))
    if (previous?.id === id) {
      previous.rows.push(row)
      previous.nestedChanges += nestedChanges
    } else {
      groups.push({
        id,
        ordinal: row.ordinal,
        first: collection,
        rows: [row],
        change: row.groupChange,
        nestedChanges,
      })
    }
  }
  return groups
}

const termsPattern = /\s+/u
interface AnalyzerProcessing {
  afterCollectionsOpen: Ref<boolean>
  search: Ref<string>
  includeAny: Ref<boolean>
  addressQuery: ComputedRef<boolean>
  policy: Ref<string>
  action: Ref<string>
  view: Ref<string>
  filtered: ComputedRef<boolean>
  ruleCount: ComputedRef<number>
  visibleCollections: ComputedRef<Rows>
  resources: ComputedRef<ConfigurationChange[]>
  sections: ComputedRef<{ type: AnalyzerRuleType; count: number; groups: PolicyGroup[] }[]>
  groupsExpanded: ComputedRef<boolean>
  isGroupOpen: (id: string) => boolean
  toggleGroup: (id: string) => void
  toggleAllGroups: () => void
  decisionEntry: ComputedRef<SimulationTraceEntry | undefined>
  traceByCollection: ComputedRef<Map<string, SimulationTraceEntry[]>>
  traceFor: (id: string, index: number) => SimulationTraceEntry | undefined
  clearFilters: () => void
  isOpen: (id: string) => boolean
  setCollectionOpen: (id: string, open: boolean) => void
}
export function useAnalyzerProcessing(
  getInspection: () => PolicyInspection | ComparisonTable,
  getResult: () => FirewallSimulationResult | null,
): AnalyzerProcessing {
  const afterCollectionsOpen = ref(false)
  const search = ref('')
  const policy = ref('all')
  const action = ref('all')
  const view = ref('all')
  const openCollections = ref(new Set<string>())
  const types: AnalyzerRuleType[] = ['DNAT', 'Network', 'Application']
  const normalizedSearch = computed(() => search.value.trim().toLowerCase())
  const terms = computed(() => normalizedSearch.value.split(termsPattern))
  const addressQuery = computed(() =>
    terms.value.some((term) => term.includes('.') && addressRange(term) !== undefined),
  )
  const includeAny = ref(false)
  const filtered = computed(() =>
    Boolean(
      normalizedSearch.value ||
      policy.value !== 'all' ||
      action.value !== 'all' ||
      view.value !== 'all',
    ),
  )
  const traceByCollection = computed(() => {
    const trace = new Map<string, SimulationTraceEntry[]>()
    for (const entry of getResult()?.trace ?? []) {
      const entries = trace.get(entry.collectionId) ?? []
      entries.push(entry)
      trace.set(entry.collectionId, entries)
    }
    return trace
  })

  function traceFor(id: string, index: number) {
    return traceByCollection.value.get(id)?.[index]
  }
  const comparison = computed(() => {
    const table = getInspection()
    return 'changes' in table ? table : undefined
  })
  function matchesStatus(change?: ConfigurationChange) {
    return (
      view.value === 'all' ||
      change?.status === view.value ||
      (view.value === 'changes' && Boolean(change))
    )
  }
  const resources = computed(
    () =>
      comparison.value?.resources.filter((change) => {
        if (
          !matchesStatus(change) ||
          action.value !== 'all' ||
          (policy.value !== 'all' &&
            firewallResourceKey(policy.value) !== firewallResourceKey(change.resourceId))
        ) {
          return false
        }
        const text = [
          change.name,
          ...change.path,
          change.resourceId,
          change.kind,
          ...change.fields.flatMap((f) => [f.label].concat(f.before, f.after, f.common ?? [])),
        ]
          .join('\n')
          .toLowerCase()
        return terms.value.every((term) => text.includes(term))
      }) ?? [],
  )
  const visibleCollections = computed(() => {
    return getInspection().collections.flatMap((item) => {
      const { collection } = item
      const diff = comparison.value
      const collectionChange = diff?.collectionChanges.get(collection.id)
      const groupChange = diff?.groupChanges.get(collection.id)
      if (
        (policy.value !== 'all' &&
          firewallResourceKey(policy.value) !== firewallResourceKey(collection.policyId)) ||
        (action.value !== 'all' &&
          action.value !== collection.action &&
          action.value !== collectionChange?.previousAction)
      ) {
        return []
      }
      const rules = item.rules.filter((detail) => {
        if (
          diff &&
          !matchesStatus(diff.ruleChanges.get(detail.rule)) &&
          !(view.value === 'changes' && diff.groupImpacts.has(detail.rule))
        ) {
          return false
        }
        const previous = diff?.previousRules.get(detail.rule)
        if (
          !terms.value.every(
            (term) =>
              item.searchText.includes(term) ||
              detail.searchText.includes(term) ||
              ruleContainsTarget(detail, term, includeAny.value) ||
              (previous !== undefined && ruleContainsTarget(previous, term, includeAny.value)),
          )
        ) {
          return false
        }
        const current = view.value
        if (diff || current === 'all') {
          return true
        }
        if (current === 'review') {
          return detail.priority
        }
        if (current === 'limited') {
          return Boolean(detail.limit)
        }
        if (current.startsWith('issue:')) {
          return detail.issues.some((issue) => issue.title === current.slice(6))
        }
        const entry = traceFor(collection.id, detail.ruleIndex)
        if (current === 'reached') {
          return Boolean(entry)
        }
        if (current === 'unreached') {
          return !entry
        }
        return entry?.status === current
      })
      const parentMatch =
        diff !== undefined &&
        (matchesStatus(collectionChange) || matchesStatus(groupChange)) &&
        terms.value.every((term) => item.searchText.includes(term)) &&
        (view.value !== 'all' || item.rules.length === 0)
      if (rules.length === 0 && filtered.value && !parentMatch) {
        return []
      }
      const ruleChanges = diff
        ? rules.filter(({ rule }) => diff.ruleChanges.has(rule) || diff.groupImpacts.has(rule))
            .length
        : 0
      return [
        {
          ...item,
          rules,
          totalRules: item.rules.length,
          change: collectionChange,
          groupChange,
          ruleChanges,
        },
      ]
    })
  })
  const sections = computed(() =>
    types.flatMap((type) => {
      const rows = visibleCollections.value.filter((item) => item.collection.ruleType === type)
      return rows.length > 0 ? [{ type, count: rows.length, groups: policyGroups(rows) }] : []
    }),
  )
  const collapsedGroups = ref(new Set<string>())
  const collapsedMatches = ref(new Set<string>())
  const hiddenGroups = computed(() =>
    filtered.value ? collapsedMatches.value : collapsedGroups.value,
  )
  const groupsExpanded = computed(() => hiddenGroups.value.size === 0)

  function isGroupOpen(id: string) {
    return !hiddenGroups.value.has(id)
  }
  function toggleGroup(id: string) {
    if (!hiddenGroups.value.delete(id)) {
      hiddenGroups.value.add(id)
    }
  }
  function toggleAllGroups() {
    if (!groupsExpanded.value) {
      hiddenGroups.value.clear()
      return
    }
    for (const section of sections.value) {
      for (const group of section.groups) {
        hiddenGroups.value.add(group.id)
      }
    }
  }
  function revealGroup(collectionId: string) {
    const row = getInspection().byId.get(collectionId)
    if (row) {
      hiddenGroups.value.delete(groupId(row.collection))
    }
  }
  const decisionEntry = computed(() =>
    getResult()?.trace.find((entry) => entry.status === 'unknown' || entry.status === 'match'),
  )
  const ruleCount = computed(() =>
    visibleCollections.value.reduce((sum, row) => sum + row.rules.length, 0),
  )
  const compactMatches = computed(() => filtered.value && ruleCount.value > 15)
  const collapsed = ref(new Set<string>())

  function setCollectionOpen(id: string, open: boolean) {
    if (open) {
      revealGroup(id)
    }
    if (isOpen(id) === open) {
      return
    }
    if (open) {
      openCollections.value.add(id)
      collapsed.value.delete(id)
    } else {
      openCollections.value.delete(id)
      collapsed.value.add(id)
    }
  }
  function isOpen(id: string) {
    if (collapsed.value.has(id)) {
      return false
    }
    const diff = comparison.value
    if (diff && !filtered.value) {
      const row = diff.byId.get(id)
      if (
        row &&
        row.rules.length <= 15 &&
        row.rules.some(({ rule }) => diff.ruleChanges.has(rule) || diff.groupImpacts.has(rule))
      ) {
        return true
      }
    }
    if (filtered.value && !compactMatches.value) {
      return true
    }
    return (
      openCollections.value.has(id) || (!filtered.value && decisionEntry.value?.collectionId === id)
    )
  }
  function clearFilters() {
    search.value = ''
    includeAny.value = false
    policy.value = 'all'
    action.value = 'all'
    view.value = 'all'
  }
  watch([normalizedSearch, policy, action, view, includeAny], () => {
    collapsedMatches.value.clear()
    collapsed.value.clear()
    openCollections.value.clear()
  })
  watch(getInspection, () => {
    collapsedGroups.value.clear()
    collapsedMatches.value.clear()
    clearFilters()
    collapsed.value.clear()
    openCollections.value.clear()
    afterCollectionsOpen.value = false
  })
  watch(
    getResult,
    () => {
      if (
        view.value !== 'all' &&
        view.value !== 'review' &&
        view.value !== 'limited' &&
        !view.value.startsWith('issue:')
      ) {
        view.value = 'all'
      }
      if (decisionEntry.value) {
        revealGroup(decisionEntry.value.collectionId)
      }
      openCollections.value.clear()
      collapsed.value.clear()
      afterCollectionsOpen.value = false
    },
    { immediate: true },
  )
  return {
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
  }
}
