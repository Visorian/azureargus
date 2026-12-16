import { ref } from 'vue'
import type { Ref } from 'vue'

export type AnalysisMode = 'real-time-analysis' | 'log-analysis'

interface UseAnalysisModeOptions {
  abortLogAnalysis: () => void
  canUseLogAnalysis: Readonly<Ref<boolean>>
  canUseRealTime: Readonly<Ref<boolean>>
  closeDetail: () => void
  disconnectRealTime: () => Promise<void>
  mode: Ref<AnalysisMode>
  pauseRealTime: () => void
  resetRealTime: () => Promise<void>
}

export interface AnalysisModeState {
  commitLogAnalysis: () => Promise<boolean>
  lastError: Ref<string | null>
  leave: () => Promise<void>
  setMode: (nextMode: AnalysisMode) => Promise<boolean>
  transitioning: Ref<boolean>
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Could not switch analysis mode.'
}

export function useAnalysisMode(options: UseAnalysisModeOptions): AnalysisModeState {
  const transitioning = ref(false)
  const lastError = ref<string | null>(null)
  let logAnalysisCommitted = false

  async function setMode(nextMode: AnalysisMode) {
    if (nextMode === options.mode.value || transitioning.value) {
      return nextMode === options.mode.value
    }
    if (nextMode === 'log-analysis' && !options.canUseLogAnalysis.value) {
      lastError.value = 'Log Analytics is unavailable.'
      return false
    }
    if (nextMode === 'real-time-analysis' && !options.canUseRealTime.value) {
      lastError.value = 'Live Event Hub is unavailable.'
      return false
    }

    transitioning.value = true
    lastError.value = null
    try {
      if (nextMode === 'log-analysis') {
        options.pauseRealTime()
      } else {
        options.abortLogAnalysis()
      }

      options.closeDetail()
      options.mode.value = nextMode
      logAnalysisCommitted = false
      return true
    } catch (error: unknown) {
      lastError.value = getErrorMessage(error)
      return false
    } finally {
      transitioning.value = false
    }
  }

  async function commitLogAnalysis() {
    if (options.mode.value !== 'log-analysis' || logAnalysisCommitted) {
      return false
    }
    transitioning.value = true
    try {
      await options.resetRealTime()
      logAnalysisCommitted = true
      return true
    } catch (error: unknown) {
      lastError.value = getErrorMessage(error)
      return false
    } finally {
      transitioning.value = false
    }
  }

  async function leave() {
    options.abortLogAnalysis()
    try {
      await options.disconnectRealTime()
    } catch {
      // Navigation should not trap the user after teardown was attempted.
    }
  }

  return {
    commitLogAnalysis,
    leave,
    lastError,
    setMode,
    transitioning,
  }
}
