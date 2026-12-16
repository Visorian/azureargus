import { useMediaQuery } from '@vueuse/core'
import type { ComputedRef, Ref, ShallowRef, WritableComputedRef } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'

import type { AzureAccessibleTenant, AzureAccessibleWorkspace } from '#shared/types/azureAccess'
import type {
  DnsDetailQueryRequest,
  DnsDetailQueryResponse,
  DnsFilters,
  DnsListQueryRequest,
  DnsListQueryResponse,
  DnsReadinessResponse,
  DnsSort,
} from '#shared/types/dns'
import type {
  FirewallLogFilters,
  FirewallLogRecord,
  FirewallLogSortKey,
  FirewallLogSortState,
} from '#shared/types/firewall'
import type { LogAnalyticsQueryResponse, LogAnalyticsStorageKind } from '#shared/types/logAnalytics'
import { isValidDnsFilters } from '#shared/utils/dnsLogAnalyticsQuery'
import { hasDnsReadinessData } from '#shared/utils/dnsReadiness'
import { DEFAULT_LOG_ANALYTICS_QUERY_LIMIT } from '#shared/utils/logAnalytics'
import { isValidLogAnalyticsFilters } from '#shared/utils/logAnalyticsQuery'
import type { AnalysisMode } from '~/composables/useAnalysisMode'
import type {
  DnsReadinessTarget,
  UseDnsSourceReadinessReturn,
} from '~/composables/useDnsSourceReadiness'
import type { UseDnsTroubleshootingReturn } from '~/composables/useDnsTroubleshooting'
import type { UseEventHubReceiverReturn } from '~/composables/useEventHubReceiver'
import type { IpCountryLookupClient } from '~/composables/useIpCountryLookup'
import type {
  LogAnalyticsQueryStatus,
  UseLogAnalyticsQueryReturn,
} from '~/composables/useLogAnalyticsQuery'
import {
  createDefaultLogFilters,
  isLogCategoryFilterValueActive,
  isLogFilterValueActive,
  toggleLogCategoryFilterValue,
  toggleLogFilterValue,
} from '~/composables/useLogQuery'
import { createDefaultLogSort } from '~/composables/useLogSorting'
import type { LogHourCycle } from '~/composables/useLogTimeFormat'
import type { TemporaryLogAnalyticsAuth } from '~/composables/useTemporaryLogAnalyticsAuth'
import type { TemporaryAccessStatus } from '~/composables/useTemporaryLogAnalyticsWorkspace'
import type { LogQuickFilterKey, MobileQueryState } from '~/types/logs'
import type { SegmentedControlItem, UiTone } from '~/types/ui'
import type { EventHubConnectionForm } from '~/utils/eventHubConnection'
import { validateEventHubConnectionForm } from '~/utils/eventHubConnection'
import {
  createDefaultLogAnalysisDateRange,
  formatDateTimeUtc,
  formatLogAnalysisRange,
  LOG_ANALYSIS_CATEGORIES,
} from '~/utils/logAnalysis'
import type { LogAnalysisDateRange, LogAnalysisRangePreset } from '~/utils/logAnalysis'
import { logFilterCount, logFilterSummary, logStatusTone } from '~/utils/logFilterPresentation'

function hasQueryError(state: MobileQueryState): boolean {
  return state.error !== null && state.error !== ''
}

export interface LogTableColumn {
  key: FirewallLogSortKey
  label: string
}

export interface LogsEmptyState {
  description: string
  settingsActionLabel?: string
  title: string
}

export type LogsLens = 'all-logs' | 'dns-troubleshooting'

export interface UseLogsWorkspaceReturn {
  actions: ComputedRef<string[]>
  activeFilterCount: ComputedRef<number>
  activeFilters: WritableComputedRef<FirewallLogFilters>
  activeLens: Ref<LogsLens>
  activeSort: WritableComputedRef<FirewallLogSortState>
  allLogsLensActive: ComputedRef<boolean>
  analysisMode: Ref<AnalysisMode>
  appliedFilterSummary: ComputedRef<string[]>
  authorizeTemporaryLogAnalytics: () => Promise<void>
  categories: ComputedRef<string[]>
  changeTemporaryTenant: (tenantId: string) => void
  changeTemporaryWorkspace: (workspaceId: string) => void
  clearActiveResults: () => Promise<void>
  clearClosedDetail: () => void
  clearingLogHistory: Ref<boolean>
  connect: () => Promise<void>
  connectTemporaryLogAnalytics: () => Promise<void>
  connecting: Ref<boolean>
  connectionForm: EventHubConnectionForm
  connectionStringPersistenceError: Ref<string | null>
  countLabel: ComputedRef<string>
  detailOpen: Ref<boolean>
  disconnectEventHub: () => Promise<void>
  disconnectTemporaryLogAnalytics: () => Promise<void>
  dns: UseDnsTroubleshootingReturn
  dnsCountLabel: ComputedRef<string>
  dnsDetailOpen: WritableComputedRef<boolean>
  dnsLensActive: ComputedRef<boolean>
  dnsSourceReadiness: UseDnsSourceReadinessReturn
  dnsView: Readonly<ShallowRef<{ restoreFocus: () => void } | null>>
  emptyState: ComputedRef<LogsEmptyState>
  eventHubConnectionActive: ComputedRef<boolean>
  formatLogTimestamp: (timestamp: string) => string
  ipCountryLookup: IpCountryLookupClient
  isMobile: ComputedRef<boolean>
  isPhone: ComputedRef<boolean>
  isQuickFilterActive: (key: LogQuickFilterKey, value: string | undefined) => boolean
  lensItems: SegmentedControlItem<LogsLens>[]
  logAnalysisActive: ComputedRef<boolean>
  logAnalyticsQueryLimit: Ref<number>
  logAnalyticsStorage: Ref<LogAnalyticsStorageKind>
  logBrowserTimeZone: Ref<string>
  logDraftRange: LogAnalysisDateRange
  logRangePreset: Ref<LogAnalysisRangePreset>
  logHistoryEnabled: ComputedRef<boolean>
  logHistoryError: ComputedRef<string | null>
  logHourCycle: ComputedRef<LogHourCycle>
  logQuery: UseLogAnalyticsQueryReturn
  logQueryStatus: Ref<LogAnalyticsQueryStatus>
  logResultsTruncated: Ref<boolean>
  logTableColumns: ComputedRef<LogTableColumn[]>
  logTimeFormatError: Ref<string | null>
  logTimeZone: ComputedRef<string>
  logToolbar: Readonly<ShallowRef<{ openFilters: () => void; runStarted: () => void } | null>>
  managedMode: ComputedRef<boolean>
  mobileQueryState: ComputedRef<MobileQueryState>
  mobileSortKey: WritableComputedRef<FirewallLogSortKey>
  mobileStatusLabel: ComputedRef<string>
  modeTransitioning: Ref<boolean>
  openSettings: (trigger?: Event | HTMLElement) => void
  protocols: ComputedRef<string[]>
  receiver: UseEventHubReceiverReturn
  refreshTemporaryAzureAccess: () => void
  rememberConnectionString: Ref<boolean>
  resetActiveFilters: () => void
  restoreDnsFocus: (event: Event) => Promise<void>
  restoreSettingsFocus: (event: Event) => void
  runActiveLogAnalysis: () => Promise<void>
  selectLog: (log: FirewallLogRecord) => void
  selectMode: (mode: AnalysisMode) => void
  selectedLog: Ref<FirewallLogRecord | null>
  setLens: (lens: LogsLens) => void
  setSort: (key: FirewallLogSortKey) => void
  settingsOpen: Ref<boolean>
  showRealTimeLag: ComputedRef<boolean>
  sortedLogs: ComputedRef<FirewallLogRecord[]>
  sourceItems: ComputedRef<SegmentedControlItem<AnalysisMode>[]>
  statusTone: ComputedRef<UiTone>
  temporaryAccessError: Ref<string | null>
  temporaryAccessStatus: Ref<TemporaryAccessStatus>
  temporaryAdminConsentUrl: ComputedRef<string | null>
  temporaryAzureUsername: ComputedRef<string>
  temporaryLogAnalyticsAuth: TemporaryLogAnalyticsAuth
  temporaryLogAnalyticsAuthorizing: Ref<boolean>
  temporaryLogAnalyticsMode: ComputedRef<boolean>
  temporaryTenantId: Ref<string>
  temporaryTenants: Ref<AzureAccessibleTenant[]>
  temporaryWorkspaceId: Ref<string>
  temporaryWorkspaces: Ref<AzureAccessibleWorkspace[]>
  toggleMobileSortDirection: () => void
  togglePause: () => void
  toggleQuickFilter: (key: LogQuickFilterKey, value: string | undefined) => void
  updateConnectionForm: (value: EventHubConnectionForm) => void
  updateDnsFilters: (value: DnsFilters) => void
  updateDnsSort: (value: DnsSort) => void
  updateLogDraftRange: (value: LogAnalysisDateRange) => void
  updateLogRetention: (enabled: boolean) => Promise<void>
  use12HourTime: WritableComputedRef<boolean>
  useLocalTime: WritableComputedRef<boolean>
}

export interface LogsConfirmation {
  title: string
  description: string
  confirmLabel: string
}

export function useLogsWorkspace(
  confirmAction: (details: LogsConfirmation) => Promise<boolean>,
): UseLogsWorkspaceReturn {
  const {
    browserTimeZone: logBrowserTimeZone,
    formatTimestamp: formatLogTimestamp,
    hourCycle: logHourCycle,
    lastError: logTimeFormatError,
    timeZone: logTimeZone,
    use12Hour: use12HourTime,
    useLocalTime,
  } = useLogTimeFormat()
  const logTableColumns = computed<LogTableColumn[]>(() => [
    { key: 'timestamp', label: `Date (${logTimeZone.value})` },
    { key: 'category', label: 'Category' },
    { key: 'action', label: 'Action' },
    { key: 'protocol', label: 'Protocol' },
    { key: 'sourceIp', label: 'Source' },
    { key: 'sourcePort', label: 'Src port' },
    { key: 'destinationIp', label: 'Destination' },
    { key: 'destinationPort', label: 'Dst port' },
    { key: 'rule', label: 'Rule' },
  ])
  const runtimeConfig = useRuntimeConfig()
  const deployment = useDeploymentCapabilities()
  const capabilities = computed(() => deployment.capabilities.value)
  const managedMode = computed(() => capabilities.value?.mode === 'managed')
  const eventHubSourceAvailable = computed(
    () =>
      capabilities.value?.temporaryEventHubAvailable === true ||
      capabilities.value?.eventHubAvailable === true,
  )
  const logAnalyticsSourceAvailable = computed(
    () =>
      capabilities.value?.temporaryLogAnalyticsAuthAvailable === true ||
      capabilities.value?.predefinedLogAnalyticsAvailable === true,
  )
  const analysisMode = ref<AnalysisMode>('real-time-analysis')
  const logAnalysisActive = computed(() => analysisMode.value === 'log-analysis')
  const activeLens = ref<LogsLens>('all-logs')
  const isMobile = useMediaQuery('(max-width: 1023px)')
  const isPhone = useMediaQuery('(max-width: 640px)')
  const logToolbar = useTemplateRef<{ openFilters: () => void; runStarted: () => void }>(
    'logToolbar',
  )
  const dnsView = useTemplateRef<{ restoreFocus: () => void }>('dnsView')
  const allLogsLensActive = computed(() => activeLens.value === 'all-logs')
  const receiver = useEventHubReceiver({ uiPublishingEnabled: allLogsLensActive })
  const connectionForm = reactive<EventHubConnectionForm>(
    createInitialEventHubConnectionForm(runtimeConfig.public.defaultLookbackMinutes),
  )
  const { enabled: rememberConnectionString, lastError: connectionStringPersistenceError } =
    useEventHubConnectionPersistence(toRef(connectionForm, 'connectionString'), {
      active: computed(() => capabilities.value?.temporaryEventHubAvailable === true),
    })
  const connecting = ref(false)
  const eventHubConnectionActive = computed(
    () =>
      receiver.status.value === 'connected' ||
      receiver.status.value === 'reconnecting' ||
      receiver.status.value === 'paused',
  )
  const {
    open: settingsOpen,
    show: openSettings,
    restore: restoreSettingsFocus,
  } = useLogsSettingsDrawer()
  const detailOpen = ref(false)
  const selectedLog = ref<FirewallLogRecord | null>(null)
  const toast = useToast()
  const requestFetch = useRequestFetch()
  const {
    temporaryLogAnalyticsAuth,
    temporaryLogAnalyticsClient,
    temporaryTenantId,
    temporaryWorkspaceId,
    temporaryTenants,
    temporaryWorkspaces,
    temporaryAzureUsername,
    temporaryLogAnalyticsAuthorizing,
    temporaryAccessStatus,
    temporaryAccessError,
    temporaryTenantValid,
    temporaryWorkspaceValid,
    temporaryAdminConsentUrl,
    disconnectTemporaryLogAnalytics,
    authorizeTemporaryLogAnalytics,
    connectTemporaryLogAnalytics,
    changeTemporaryTenant,
    changeTemporaryWorkspace,
    refreshTemporaryAzureAccess,
  } = useTemporaryLogAnalyticsWorkspace({
    active: computed(
      () =>
        logAnalysisActive.value && capabilities.value?.temporaryLogAnalyticsAuthAvailable === true,
    ),
    onWorkspaceChange: clearLogAnalyticsWorkspace,
  })
  const logHistory = useLogHistoryPersistence()
  const ipCountryLookup = useIpCountryLookup()
  watch(
    allLogsLensActive,
    (active) => {
      ipCountryLookup.setActive(active)
    },
    { immediate: true },
  )
  const clearingLogHistory = ref(false)
  const logHistoryEnabled = computed(() => logHistory.enabled.value)
  const logHistoryError = computed(() => logHistory.lastError.value)
  watch(
    capabilities,
    (current) => {
      if (current?.mode === 'managed' && !current.eventHubAvailable) {
        analysisMode.value = 'log-analysis'
      }
    },
    { immediate: true, once: true },
  )
  const allLogsRealTimeActive = computed(
    () => !logAnalysisActive.value && activeLens.value === 'all-logs',
  )
  const allLogsLogAnalysisActive = computed(
    () => logAnalysisActive.value && activeLens.value === 'all-logs',
  )
  const dnsLensActive = computed(() => activeLens.value === 'dns-troubleshooting')
  const canUseLogAnalysis = logAnalyticsSourceAvailable
  const logAnalyticsRequirement = computed(() => {
    if (logAnalyticsSourceAvailable.value) {
      return null
    }
    return managedMode.value
      ? 'Log Analytics is not configured.'
      : 'Temporary Log Analytics app registration is not configured.'
  })
  const temporaryLogAnalyticsMode = computed(
    () => capabilities.value?.temporaryLogAnalyticsAuthAvailable === true,
  )
  const canRunLogAnalytics = computed(
    () =>
      managedMode.value ||
      (temporaryLogAnalyticsAuth.connected.value &&
        temporaryLogAnalyticsAuth.authorized.value &&
        temporaryTenantValid.value &&
        temporaryWorkspaceValid.value),
  )
  const dnsReadinessTarget = computed<DnsReadinessTarget | null>(() => {
    if (!import.meta.client) {
      return null
    }
    if (managedMode.value && logAnalyticsSourceAvailable.value) {
      return { mode: 'managed' }
    }
    if (
      temporaryLogAnalyticsMode.value &&
      temporaryLogAnalyticsAuth.connected.value &&
      temporaryLogAnalyticsAuth.authorized.value &&
      temporaryTenantValid.value &&
      temporaryWorkspaceValid.value
    ) {
      return {
        mode: 'delegated',
        tenantId: temporaryTenantId.value.trim(),
        workspaceId: temporaryWorkspaceId.value.trim(),
      }
    }
    return null
  })

  async function requestDnsReadiness(target: DnsReadinessTarget, signal: AbortSignal) {
    if (target.mode === 'managed') {
      return await requestFetch<DnsReadinessResponse>('/api/log-analytics/dns/readiness', {
        signal,
      })
    }
    return await temporaryLogAnalyticsClient.dnsReadiness(
      target.tenantId,
      target.workspaceId,
      signal,
    )
  }

  const dnsSourceReadiness = useDnsSourceReadiness({
    request: requestDnsReadiness,
    target: dnsReadinessTarget,
  })

  function temporaryLogAnalyticsRunRequirement() {
    if (!temporaryLogAnalyticsAuth.connected.value) {
      return 'Connect to Azure before running a query.'
    }
    if (!temporaryTenantValid.value || !temporaryWorkspaceValid.value) {
      return 'Select an accessible workspace before running a query.'
    }
    return 'Grant Log Analytics query permission before running a query.'
  }

  const realTimeQuery = useLogQuery(receiver.logs, {
    active: allLogsRealTimeActive,
    rawSource: {
      getRecords: receiver.getRawLogs,
      version: receiver.snapshotVersion,
    },
    visibleLimit: receiver.visibleLimit,
  })
  const realTimeSorting = useLogSorting(realTimeQuery.filteredLogs)
  const logFilters = reactive(createDefaultLogFilters())
  const logSort = reactive(createDefaultLogSort())
  const logDraftRange = reactive(createDefaultLogAnalysisDateRange())
  const logRangePreset = ref<LogAnalysisRangePreset>('15')
  const logAnalyticsQueryLimit = ref(DEFAULT_LOG_ANALYTICS_QUERY_LIMIT)
  const logAnalyticsStorage = ref<LogAnalyticsStorageKind>('resource-specific')
  watch(
    dnsReadinessTarget,
    () => {
      logAnalyticsStorage.value = 'resource-specific'
    },
    { flush: 'sync' },
  )
  watch([dnsSourceReadiness.readiness, dnsSourceReadiness.status], ([readiness, status]) => {
    if (status !== 'success') {
      return
    }
    const resourceSpecificHasData = hasDnsReadinessData(readiness, 'resource-specific')
    const azureDiagnosticsHasData = hasDnsReadinessData(readiness, 'azure-diagnostics')
    if (azureDiagnosticsHasData && !resourceSpecificHasData) {
      logAnalyticsStorage.value = 'azure-diagnostics'
    } else if (!azureDiagnosticsHasData) {
      logAnalyticsStorage.value = 'resource-specific'
    }
  })
  const logQuery = useLogAnalyticsQuery({
    active: allLogsLogAnalysisActive,
    draftRange: logDraftRange,
    rangePreset: logRangePreset,
    filters: logFilters,
    queryLimit: logAnalyticsQueryLimit,
    onBeforeReplace: closeDetail,
    request: async (body, signal) => {
      if (managedMode.value) {
        return await requestFetch<LogAnalyticsQueryResponse>('/api/log-analytics/query', {
          body,
          method: 'POST',
          signal,
        })
      }

      const tenantId = temporaryTenantId.value.trim()
      const workspaceId = temporaryWorkspaceId.value.trim()
      return await temporaryLogAnalyticsClient.query(tenantId, workspaceId, body, signal)
    },
    sort: logSort,
    storage: logAnalyticsStorage,
  })
  const {
    hasRun: logHasRun,
    appliedRange: logAppliedRange,
    rangeDirty: logRangeDirty,
    rangeError: logRangeError,
    status: logQueryStatus,
    truncated: logResultsTruncated,
  } = logQuery
  const logResultQuery = useLogQuery(logQuery.records, {
    active: allLogsLogAnalysisActive,
    datasetKey: logQuery.datasetVersion,
    filters: logQuery.appliedFilters,
    visibleLimit: logQuery.visibleLimit,
  })
  const logResultSorting = useLogSorting(logResultQuery.filteredLogs, logSort)
  async function requestDnsList(body: DnsListQueryRequest, signal: AbortSignal) {
    if (managedMode.value) {
      return await requestFetch<DnsListQueryResponse>('/api/log-analytics/dns/list', {
        body,
        method: 'POST',
        signal,
      })
    }
    const tenantId = temporaryTenantId.value.trim()
    const workspaceId = temporaryWorkspaceId.value.trim()
    return await temporaryLogAnalyticsClient.dnsList(tenantId, workspaceId, body, signal)
  }

  async function requestDnsDetail(body: DnsDetailQueryRequest, signal: AbortSignal) {
    if (managedMode.value) {
      return await requestFetch<DnsDetailQueryResponse>('/api/log-analytics/dns/detail', {
        body,
        method: 'POST',
        signal,
      })
    }
    const tenantId = temporaryTenantId.value.trim()
    const workspaceId = temporaryWorkspaceId.value.trim()
    return await temporaryLogAnalyticsClient.dnsDetail(tenantId, workspaceId, body, signal)
  }

  const dns = useDnsTroubleshooting({
    active: dnsLensActive,
    draftRange: logDraftRange,
    rangePreset: logRangePreset,
    mode: analysisMode,
    queryLimit: logAnalyticsQueryLimit,
    receiver,
    requestDetail: requestDnsDetail,
    requestList: requestDnsList,
    storage: logAnalyticsStorage,
  })
  function clearLogAnalyticsWorkspace() {
    logQuery.clear()
    dns.clearLogAnalysis()
  }
  const dnsDetailOpen = computed({
    get: () => dns.selectedEntry.value !== null,
    set: (open: boolean) => {
      if (!open) {
        dns.closeDetail()
      }
    },
  })
  const modeState = useAnalysisMode({
    abortLogAnalysis: () => {
      logQuery.abort()
      dns.abort()
    },
    canUseLogAnalysis,
    canUseRealTime: eventHubSourceAvailable,
    closeDetail,
    disconnectRealTime: disconnectEventHub,
    mode: analysisMode,
    pauseRealTime: receiver.pause,
    resetRealTime: resetEventHub,
  })
  const modeTransitioning = modeState.transitioning
  const hasLiveSession = computed(
    () => connecting.value || receiver.status.value !== 'idle' || receiver.receivedCount.value > 0,
  )
  onBeforeRouteLeave(async (to) => {
    if (managedMode.value && to.path === '/firewall-simulator') {
      // The managed page stays mounted. Keep the stream and both views together.
      closeDetail()
      settingsOpen.value = false
      return true
    }
    if (!managedMode.value && hasLiveSession.value) {
      const confirmed = await confirmAction({
        title: 'Leave the temporary Event Hub session?',
        description:
          'Leaving disconnects Event Hub and clears live logs, DNS results and saved records for this session.',
        confirmLabel: 'Disconnect and leave',
      })
      if (!confirmed) {
        return false
      }
    }
    await modeState.leave()
    return true
  })
  onScopeDispose(() => {
    if (managedMode.value && receiver.status.value !== 'idle') {
      void modeState.leave()
    }
  })
  const actionLabels: Record<string, string> = {
    allow: 'Allow',
    deny: 'Deny',
    dnat: 'DNAT',
    snat: 'SNAT',
  }

  const realTimeActions = computed(() => {
    return createCaseInsensitiveFilterOptions(
      receiver.actionOptions.value,
      (value) => actionLabels[value.toLowerCase()] ?? value,
    )
  })
  const realTimeProtocols = computed(() => {
    return createCaseInsensitiveFilterOptions(receiver.protocolOptions.value, (value) =>
      value.toUpperCase(),
    )
  })
  const activeFilters = computed({
    get: () => (logAnalysisActive.value ? logFilters : realTimeQuery.filters),
    set: (value) => {
      Object.assign(logAnalysisActive.value ? logFilters : realTimeQuery.filters, value)
    },
  })
  const sortedLogs = computed(() =>
    logAnalysisActive.value ? logResultSorting.sortedLogs.value : realTimeSorting.sortedLogs.value,
  )
  const activeFilterCount = computed(() => logFilterCount(activeFilters.value))
  const activeSort = computed({
    get: () => (logAnalysisActive.value ? logResultSorting.sort : realTimeSorting.sort),
    set: (value) => {
      Object.assign(logAnalysisActive.value ? logResultSorting.sort : realTimeSorting.sort, value)
    },
  })
  const categories = computed(() =>
    logAnalysisActive.value ? [...LOG_ANALYSIS_CATEGORIES] : receiver.categoryOptions.value,
  )
  const actions = computed(() =>
    logAnalysisActive.value ? logQuery.actionOptions.value : realTimeActions.value,
  )
  const protocols = computed(() =>
    logAnalysisActive.value ? logQuery.protocolOptions.value : realTimeProtocols.value,
  )
  const activeStatus = computed(() => {
    if (!logAnalysisActive.value) {
      return receiver.status.value
    }
    return activeLens.value === 'dns-troubleshooting' ? dns.status.value : logQuery.status.value
  })
  const showRealTimeLag = computed(
    () =>
      !logAnalysisActive.value &&
      (receiver.status.value === 'connected' || receiver.status.value === 'paused') &&
      receiver.latestSourceTimestamp.value !== null,
  )
  const countLabel = computed(() => {
    if (!logAnalysisActive.value) {
      return `${sortedLogs.value.length} visible / ${receiver.receivedCount.value} received`
    }

    const updating = logQuery.status.value === 'refreshing'
    const suffix = logQuery.truncated.value
      ? ` / first ${logQuery.limit.value?.toLocaleString() ?? ''}`
      : ''
    return `${sortedLogs.value.length} visible${suffix}${updating ? ' / updating' : ''}`
  })
  const dnsCountLabel = computed(
    () =>
      `${dns.queriedEntryCount.value} ${dns.queriedEntryCount.value === 1 ? 'entry' : 'entries'}${dns.unidentifiedTransportCount.value ? ` · ${dns.unidentifiedTransportCount.value} unidentified transports` : ''}`,
  )
  const activeQueryStatus = computed(() =>
    activeLens.value === 'dns-troubleshooting' ? dns.status.value : logQueryStatus.value,
  )
  const activeRangeDirty = computed(() =>
    activeLens.value === 'dns-troubleshooting' ? dns.rangeDirty.value : logRangeDirty.value,
  )
  const mobileAppliedRangeLabel = computed(() => {
    const range = dnsLensActive.value ? dns.appliedRange.value : logAppliedRange.value
    if (!range) {
      return ''
    }
    return formatLogAnalysisRange({
      from: formatDateTimeUtc(new Date(range.from)),
      to: formatDateTimeUtc(new Date(range.to)),
    })
  })
  const mobileQueryState = computed<MobileQueryState>(() => ({
    canRun: canRunLogAnalytics.value,
    hasRun: dnsLensActive.value ? dns.appliedRange.value !== null : logHasRun.value,
    dirty:
      activeRangeDirty.value ||
      (dnsLensActive.value ? dns.filtersDirty.value : logQuery.filtersDirty.value),
    status: activeQueryStatus.value,
    rangeError: logRangeError.value,
    pendingMessage: 'Changes not applied.',
    error: dnsLensActive.value ? dns.lastError.value : logQuery.lastError.value,
  }))
  const mobileStatusLabel = computed(() => {
    if (logAnalysisActive.value && hasQueryError(mobileQueryState.value)) {
      return 'Query failed'
    }
    switch (activeStatus.value) {
      case 'idle': {
        return logAnalysisActive.value && canRunLogAnalytics.value
          ? 'Ready to query'
          : 'Not connected'
      }
      case 'connected': {
        return showRealTimeLag.value && !receiver.caughtUp.value ? 'Catching up' : 'Live'
      }
      case 'success': {
        return 'Results ready'
      }
      case 'loading': {
        return 'Running query'
      }
      case 'refreshing': {
        return 'Updating results'
      }
      case 'connecting': {
        return 'Connecting'
      }
      case 'reconnecting': {
        return 'Reconnecting'
      }
      case 'paused': {
        return 'Paused'
      }
      case 'error': {
        return logAnalysisActive.value ? 'Query failed' : 'Connection failed'
      }
      default: {
        return 'Disconnected'
      }
    }
  })
  const mobileSortKey = computed({
    get: () => activeSort.value.key,
    set: (key: FirewallLogSortKey) => {
      activeSort.value = { ...activeSort.value, key }
    },
  })
  function toggleMobileSortDirection() {
    activeSort.value = {
      ...activeSort.value,
      direction: activeSort.value.direction === 'desc' ? 'asc' : 'desc',
    }
  }

  const emptyState = computed<LogsEmptyState>(() => {
    if (!logAnalysisActive.value) {
      let description = 'Connect to an Event Hub with a Listen-only SAS connection string.'
      if (eventHubConnectionActive.value) {
        description = 'Waiting for firewall logs from the connected Event Hub.'
      } else if (managedMode.value) {
        description = 'Connect to configured Event Hub.'
      }
      return receiver.logs.value.length > 0
        ? {
            title: 'No matching logs',
            description: 'Adjust or reset the active filters.',
          }
        : {
            title: 'No logs received',
            description,
            settingsActionLabel:
              receiver.status.value === 'idle' || receiver.status.value === 'error'
                ? 'Open Event Hub settings'
                : undefined,
          }
    }

    if (!logQuery.hasRun.value) {
      return {
        title: 'Explore your firewall logs',
        description: canRunLogAnalytics.value
          ? 'Choose a time range to query your Log Analytics workspace.'
          : 'Connect your Azure workspace, then choose a time range to explore your logs.',
        settingsActionLabel: canRunLogAnalytics.value ? undefined : 'Open Log Analytics settings',
      }
    }
    if (logQuery.status.value === 'refreshing') {
      return {
        title: 'Updating results',
        description: 'Current filters are being applied in Log Analytics.',
      }
    }
    if (activeFilterCount.value || activeFilters.value.search) {
      return {
        title: 'No matching logs',
        description: 'No logs match the applied filters in this time range.',
      }
    }

    return {
      title: 'No logs in range',
      description: 'No Azure Firewall records were returned for applied time range.',
    }
  })

  watch(
    managedMode,
    (managed) => {
      if (managed) {
        connectionForm.connectionString = ''
        connectionForm.eventHubName = ''
        rememberConnectionString.value = false
      }
    },
    { immediate: true },
  )

  let connectionAttempt = 0
  async function connect() {
    if (modeTransitioning.value || logAnalysisActive.value) {
      return
    }

    const attempt = ++connectionAttempt
    connecting.value = true
    try {
      if (!managedMode.value && validateEventHubConnectionForm(connectionForm).length === 0) {
        clearTemporaryEventHubViewState()
      }
      await receiver.connect(connectionForm, managedMode.value ? 'managed' : 'manual')
    } finally {
      if (attempt === connectionAttempt) {
        connecting.value = false
      }
    }
  }

  function updateConnectionForm(value: EventHubConnectionForm) {
    Object.assign(connectionForm, value)
  }

  function updateLogDraftRange(value: LogAnalysisDateRange) {
    Object.assign(logDraftRange, value)
  }

  function updateDnsFilters(value: DnsFilters) {
    Object.assign(dns.filters.value, value)
  }

  function updateDnsSort(value: DnsSort) {
    Object.assign(dns.sort.value, value)
  }

  async function updateLogRetention(enabled: boolean) {
    if (enabled) {
      logHistory.enable()
      return
    }

    clearingLogHistory.value = true
    try {
      await logHistory.disableAndClearHistory()
    } finally {
      clearingLogHistory.value = false
    }
  }

  function closeDetail() {
    detailOpen.value = false
    selectedLog.value = null
    dns.closeDetail()
  }

  function clearTemporaryEventHubViewState() {
    if (analysisMode.value === 'real-time-analysis') {
      closeDetail()
    }
    realTimeQuery.resetFilters()
    dns.resetRealtimeFilters()
  }

  async function disconnectEventHub() {
    connectionAttempt += 1
    const temporarySession = !managedMode.value
    try {
      await receiver.disconnect()
    } finally {
      connecting.value = false
      if (temporarySession) {
        clearTemporaryEventHubViewState()
      }
    }
  }

  async function resetEventHub() {
    const temporarySession = !managedMode.value
    try {
      await receiver.reset()
    } finally {
      if (temporarySession) {
        realTimeQuery.resetFilters()
        dns.resetRealtimeFilters()
      }
    }
  }

  function setLens(lens: LogsLens) {
    if (activeLens.value === lens) {
      return
    }
    closeDetail()
    activeLens.value = lens
  }

  function resetActiveFilters() {
    if (logAnalysisActive.value) {
      Object.assign(logFilters, createDefaultLogFilters())
      return
    }
    realTimeQuery.resetFilters()
  }

  function setSort(key: FirewallLogSortKey) {
    if (logAnalysisActive.value) {
      logResultSorting.setSort(key)
      return
    }
    realTimeSorting.setSort(key)
  }

  function isQuickFilterActive(key: LogQuickFilterKey, value: string | undefined) {
    if (key === 'category') {
      return isLogCategoryFilterValueActive(activeFilters.value.category, value)
    }
    return isLogFilterValueActive(activeFilters.value[key], value)
  }

  function toggleQuickFilter(key: LogQuickFilterKey, value: string | undefined) {
    if (key === 'category') {
      activeFilters.value.category = toggleLogCategoryFilterValue(
        activeFilters.value.category,
        value,
      )
      return
    }
    activeFilters.value[key] = toggleLogFilterValue(activeFilters.value[key], value)
  }

  async function clearActiveResults() {
    if (dnsLensActive.value) {
      if (
        await confirmAction({
          title: 'Clear all DNS results?',
          description:
            'This clears all DNS entries and unidentified transports, including results hidden by filters. Records in All logs stay available.',
          confirmLabel: 'Clear DNS results',
        })
      ) {
        dns.clearActiveDataset()
      }
      return
    }
    if (logAnalysisActive.value) {
      logQuery.clear()
      return
    }
    if (
      await confirmAction({
        title: 'Clear all live logs?',
        description:
          'This clears all live records, including those hidden by filters, and all live DNS results. The connection and filters stay unchanged.',
        confirmLabel: 'Clear all live logs',
      })
    ) {
      receiver.clear()
    }
  }

  async function runActiveLogAnalysis() {
    if (!logAnalysisActive.value || modeTransitioning.value) {
      return
    }
    if (!canRunLogAnalytics.value) {
      toast.add({
        title: temporaryLogAnalyticsRunRequirement(),
        color: 'error',
        icon: 'i-lucide-circle-alert',
      })
      return
    }
    if (
      logRangeError.value !== null ||
      activeQueryStatus.value === 'loading' ||
      activeQueryStatus.value === 'refreshing'
    ) {
      return
    }
    const queryDns = dnsLensActive.value
    const validFilters = queryDns
      ? isValidDnsFilters(dns.filters.value)
      : isValidLogAnalyticsFilters(logFilters)
    if (!validFilters) {
      toast.add({ title: 'Shorten the query filters and try again.', color: 'error' })
      return
    }

    if (hasLiveSession.value) {
      const confirmed = await confirmAction({
        title: 'End the live session and run this query?',
        description: managedMode.value
          ? 'Running the query disconnects Event Hub and clears live logs and DNS results.'
          : 'Running the query disconnects Event Hub and clears live logs, DNS results and saved records for this temporary session.',
        confirmLabel: 'End session and run',
      })
      if (!confirmed) {
        return
      }
      if (!(await modeState.commitLogAnalysis())) {
        toast.add({
          title: modeState.lastError.value ?? 'Could not end the live session.',
          color: 'error',
        })
        return
      }
    }
    if (queryDns) {
      await dns.run()
    } else {
      logToolbar.value?.runStarted()
      await logQuery.run()
    }
  }

  function selectLog(log: FirewallLogRecord) {
    selectedLog.value = { ...log }
    detailOpen.value = true
  }

  function clearClosedDetail() {
    if (!detailOpen.value) {
      selectedLog.value = null
    }
  }

  async function restoreDnsFocus(event: Event) {
    const view = dnsView.value
    if (view) {
      event.preventDefault()
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve()
        })
      })
      await nextTick()
      view.restoreFocus()
    }
  }

  const appliedFilterSummary = computed(() => {
    if (logAnalysisActive.value && !logHasRun.value) {
      const summary = logFilterSummary(logFilters, formatLogAnalysisRange(logDraftRange), false)
      return summary.map((line, index) =>
        index === 0 ? line.replace('Applied ·', 'Query ·') : line,
      )
    }
    return logFilterSummary(
      logAnalysisActive.value ? logQuery.appliedFilters : activeFilters.value,
      logAnalysisActive.value ? mobileAppliedRangeLabel.value : '',
      !logAnalysisActive.value,
    )
  })
  const sourceItems = computed(() => [
    {
      value: 'real-time-analysis' as const,
      label: 'Live Event Hub',
      icon: 'i-lucide-radio',
      disabled: !eventHubSourceAvailable.value || modeTransitioning.value,
      description: eventHubSourceAvailable.value ? undefined : 'Live Event Hub is not configured.',
    },
    {
      value: 'log-analysis' as const,
      label: 'Log Analytics',
      icon: 'i-lucide-chart-no-axes-combined',
      disabled: !canUseLogAnalysis.value || modeTransitioning.value,
      description: logAnalyticsRequirement.value ?? undefined,
    },
  ])
  const lensItems = [
    { value: 'all-logs' as const, label: 'All logs' },
    { value: 'dns-troubleshooting' as const, label: 'DNS troubleshooting' },
  ]
  const statusTone = computed(() => {
    if (logAnalysisActive.value && hasQueryError(mobileQueryState.value)) {
      return 'error'
    }
    if (!logAnalysisActive.value && showRealTimeLag.value && !receiver.caughtUp.value) {
      return 'warning'
    }
    if (
      dnsLensActive.value &&
      (dns.entriesTruncated.value ||
        dns.transportsTruncated.value ||
        dns.sources.value.some((source) => source.availability !== 'available'))
    ) {
      return 'warning'
    }
    return logStatusTone(activeStatus.value)
  })
  function selectMode(mode: AnalysisMode) {
    void modeState.setMode(mode)
  }
  function togglePause() {
    if (receiver.status.value === 'paused') {
      receiver.resume()
    } else {
      receiver.pause()
    }
  }

  return {
    actions,
    activeFilterCount,
    activeFilters,
    activeLens,
    activeSort,
    allLogsLensActive,
    analysisMode,
    appliedFilterSummary,
    authorizeTemporaryLogAnalytics,
    categories,
    changeTemporaryTenant,
    changeTemporaryWorkspace,
    clearActiveResults,
    clearClosedDetail,
    clearingLogHistory,
    connect,
    connectTemporaryLogAnalytics,
    connecting,
    connectionForm,
    connectionStringPersistenceError,
    countLabel,
    detailOpen,
    disconnectEventHub,
    disconnectTemporaryLogAnalytics,
    dns,
    dnsCountLabel,
    dnsDetailOpen,
    dnsLensActive,
    dnsSourceReadiness,
    dnsView,
    emptyState,
    eventHubConnectionActive,
    formatLogTimestamp,
    ipCountryLookup,
    isMobile,
    isPhone,
    isQuickFilterActive,
    lensItems,
    logAnalysisActive,
    logAnalyticsQueryLimit,
    logAnalyticsStorage,
    logBrowserTimeZone,
    logDraftRange,
    logRangePreset,
    logHistoryEnabled,
    logHistoryError,
    logHourCycle,
    logQuery,
    logQueryStatus,
    logResultsTruncated,
    logTableColumns,
    logTimeFormatError,
    logTimeZone,
    logToolbar,
    managedMode,
    mobileQueryState,
    mobileSortKey,
    mobileStatusLabel,
    modeTransitioning,
    openSettings,
    protocols,
    receiver,
    refreshTemporaryAzureAccess,
    rememberConnectionString,
    resetActiveFilters,
    restoreDnsFocus,
    restoreSettingsFocus,
    runActiveLogAnalysis,
    selectLog,
    selectMode,
    selectedLog,
    setLens,
    setSort,
    settingsOpen,
    showRealTimeLag,
    sortedLogs,
    sourceItems,
    statusTone,
    temporaryAccessError,
    temporaryAccessStatus,
    temporaryAdminConsentUrl,
    temporaryAzureUsername,
    temporaryLogAnalyticsAuth,
    temporaryLogAnalyticsAuthorizing,
    temporaryLogAnalyticsMode,
    temporaryTenantId,
    temporaryTenants,
    temporaryWorkspaceId,
    temporaryWorkspaces,
    toggleMobileSortDirection,
    togglePause,
    toggleQuickFilter,
    updateConnectionForm,
    updateDnsFilters,
    updateDnsSort,
    updateLogDraftRange,
    updateLogRetention,
    use12HourTime,
    useLocalTime,
  }
}
