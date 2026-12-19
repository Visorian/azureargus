import type { JsonObject } from '../utils/json'

export const MANAGED_EVENT_HUB_LOOKBACK_MINUTES = [1, 3, 5, 10, 15] as const

type ManagedEventHubLookbackMinutes = (typeof MANAGED_EVENT_HUB_LOOKBACK_MINUTES)[number]

export interface ManagedEventHubStreamRequest {
  consumerGroup: string
  lookbackMinutes: ManagedEventHubLookbackMinutes
  resumeFrom?: Record<string, number>
}

interface ManagedEventHubEventEnvelope {
  type: 'events'
  events: {
    body: unknown
    enqueuedTimeUtc: string
    partitionId: string
    sequenceNumber: number
    offset?: string
    applicationProperties?: JsonObject
  }[]
}

interface ManagedEventHubErrorEnvelope {
  type: 'error'
  message: 'Event Hub receiver error' | 'Session expired'
}

interface ManagedEventHubHeartbeatEnvelope {
  type: 'heartbeat'
}

interface ManagedEventHubCaughtUpEnvelope {
  type: 'caught-up'
}

export type ManagedEventHubStreamEnvelope =
  | ManagedEventHubEventEnvelope
  | ManagedEventHubErrorEnvelope
  | ManagedEventHubHeartbeatEnvelope
  | ManagedEventHubCaughtUpEnvelope
