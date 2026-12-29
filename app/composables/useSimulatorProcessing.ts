import type { Ref, ComputedRef } from 'vue'

import type {
  FirewallSimulationResult,
  ProcessingCollection,
  SimulationTraceEntry,
  SimulatorRuleType,
} from '#shared/types/firewallSimulator'
import { addressRange } from '#shared/utils/firewallSimulator'
import { ruleContainsTarget } from '~/utils/simulatorInspection'
import type { PolicyInspection } from '~/utils/simulatorInspection'

type Rows = PolicyInspection['collections']
interface PolicyGroup {
  id: string
  ordinal: number
  first: ProcessingCollection
  rows: Rows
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
    if (previous?.id === id) {
      previous.rows.push(row)
    } else {
      groups.push({ id, ordinal: row.ordinal, first: collection, rows: [row] })
    }
  }
  return groups
}

const termsPattern = /\s+/u
interface SimulatorProcessing {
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
  sections: ComputedRef<{ type: SimulatorRuleType; count: number; groups: PolicyGroup[] }[]>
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
export function useSimulatorProcessing(
  getInspection: () => PolicyInspection,
  getResult: () => FirewallSimulationResult | null,
): SimulatorProcessing {
  const afterCollectionsOpen = ref(false)
  const search = ref('')
  const policy = ref('all')
  const action = ref('all')
  const view = ref('all')
  const openCollections = ref(new Set<string>())
  const types: SimulatorRuleType[] = ['DNAT', 'Network', 'Application']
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
  const visibleCollections = computed(() => {
    return getInspection().collections.flatMap((item) => {
      const { collection } = item
      if (
        (policy.value !== 'all' && policy.value !== collection.policyId) ||
        (action.value !== 'all' && action.value !== collection.action)
      ) {
        return []
      }
      const rules = item.rules.filter((detail) => {
        if (
          !terms.value.every(
            (term) =>
              item.searchText.includes(term) ||
              detail.searchText.includes(term) ||
              ruleContainsTarget(detail, term, includeAny.value),
          )
        ) {
          return false
        }
        const current = view.value
        if (current === 'all') {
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
      return rules.length > 0 || !filtered.value ? [{ ...item, rules }] : []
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
