import type { Mock } from 'vitest'
import { computed, shallowRef } from 'vue'
import type { Ref } from 'vue'

import { eventsToFirewallLogs } from '../../app/composables/useEventHubReceiver'
import type {
  CreateEventHubReceiverClient,
  EventHubLogEvent,
  EventHubReceiverClient,
} from '../../app/composables/useEventHubReceiver'
import { createInitialEventHubConnectionForm } from '../../app/utils/eventHubConnection'
import type { EventHubConnectionForm } from '../../app/utils/eventHubConnection'
import type { FirewallLogRecord } from '../../shared/types/firewall'

type ReceiverHandlers = Parameters<EventHubReceiverClient['subscribe']>[0]

const anyDate: unknown = expect.any(Date)
const networkRuleDnsMatcher: unknown = expect.objectContaining({
  source: 'network-rule',
  protocol: 'TCP',
  clientIp: '10.0.0.4',
  serverIp: '168.63.129.16',
  policy: 'hub-policy',
  ruleCollectionGroup: 'hub-group',
  ruleCollection: 'dns-rules',
  rule: 'allow-dns',
})

function requestBody(init: RequestInit | undefined) {
  if (typeof init?.body !== 'string') {
    throw new TypeError('Expected string request body')
  }
  return init.body
}

function createDeferred<T>() {
  let resolvePromise!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve
  })

  return {
    promise,
    resolve: resolvePromise,
  }
}

function createValidForm(): EventHubConnectionForm {
  const form = createInitialEventHubConnectionForm()
  form.connectionString =
    'Endpoint=sb://example.servicebus.windows.net/;SharedAccessKeyName=Listen;SharedAccessKey=secret;EntityPath=fw-logs'
  return form
}

const duplicateResourceId =
  '/subscriptions/test/resourceGroups/rg/providers/Microsoft.Network/azureFirewalls/fw'

function createDuplicateNetworkRuleBodies() {
  const time = '2026-07-16T13:24:59.993509+00:00'
  return {
    legacy: {
      time,
      resourceId: duplicateResourceId,
      properties: {
        msg: 'UDP request from 10.176.207.6:59805 to 10.140.17.5:53. Action: Deny.. Policy: policy. Rule Collection Group: group. Rule Collection: collection. Rule: rule',
      },
      category: 'AzureFirewallNetworkRule',
    },
    structured: {
      time,
      resourceId: duplicateResourceId,
      properties: {
        Protocol: 'UDP',
        SourceIp: '10.176.207.6',
        SourcePort: 59_805,
        DestinationIp: '10.140.17.5',
        DestinationPort: 53,
        Action: 'Deny',
        Policy: 'policy',
        RuleCollectionGroup: 'group',
        RuleCollection: 'collection',
        Rule: 'rule',
      },
      category: 'AZFWNetworkRule',
    },
  }
}

function installNuxtMocks(order: string[] = [], stateCache?: Map<string, Ref<unknown>>) {
  const logs = shallowRef<FirewallLogRecord[]>([])
  const snapshotVersion = shallowRef(0)
  const pushMany = vi.fn<(records: readonly FirewallLogRecord[]) => void>((records) => {
    order.push('batch-flush')
    logs.value = [...records, ...logs.value]
  })
  const historyFlush = vi.fn<() => Promise<void>>(async () => {
    order.push('history-flush')
  })
  const historyClear = vi.fn<() => Promise<boolean>>(async () => {
    order.push('history-clear')
    return true
  })
  const queueRecords = vi.fn<(records: readonly FirewallLogRecord[]) => void>()

  vi.stubGlobal('useState', (key: string, initializer: () => unknown): Ref<unknown> => {
    const existing = stateCache?.get(key)
    if (existing) {
      return existing
    }

    const state = shallowRef(initializer())
    stateCache?.set(key, state)
    return state
  })
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('useBoundedLogBuffer', () => ({
    items: logs,
    pushMany,
    flush: vi.fn<() => void>(),
    getRawItems: () => logs.value,
    version: snapshotVersion,
    clear: () => {
      logs.value = []
      snapshotVersion.value += 1
    },
  }))
  vi.stubGlobal('useLogHistoryPersistence', () => ({
    clearHistory: historyClear,
    clearQueueIfDisabled: vi.fn<() => void>(),
    flush: historyFlush,
    queueRecords,
  }))

  return {
    historyClear,
    historyFlush,
    logs,
    pushMany,
    queueRecords,
  }
}

async function failPausedStream() {
  vi.useFakeTimers()
  installNuxtMocks()
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const managedFetch = vi.fn<typeof fetch>(
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller
          },
        }),
      ),
  )
  const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
  const receiver = useEventHubReceiver({ managedFetch })
  const form = createInitialEventHubConnectionForm()
  await receiver.connect(form, 'managed')
  receiver.pause()
  stream.error(new Error('stream interrupted'))
  await vi.waitFor(() => {
    expect(receiver.errors.value).toContain('stream interrupted')
  })
  return { managedFetch, receiver, form }
}

async function connectExpiringSession(sessionRecovered: boolean) {
  vi.useFakeTimers()
  installNuxtMocks()
  const encoder = new TextEncoder()
  let streamController!: ReadableStreamDefaultController<Uint8Array>
  const managedFetch = vi.fn<typeof fetch>(async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
      },
    })
    return new Response(body, { status: 200 })
  })
  const revalidateManagedSession = vi.fn<() => Promise<boolean>>(async () => sessionRecovered)
  const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
  const receiver = useEventHubReceiver({ managedFetch, revalidateManagedSession })
  await receiver.connect(createInitialEventHubConnectionForm(), 'managed')

  function expire() {
    streamController.enqueue(encoder.encode('{"type":"error","message":"Session expired"}\n'))
  }
  return { expire, managedFetch, receiver, revalidateManagedSession }
}

function requireHandlers(handlers: ReceiverHandlers | undefined) {
  if (!handlers) {
    throw new Error('Receiver handlers were not registered.')
  }

  return handlers
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('Event Hub receiver helpers', () => {
  it('connects managed mode with only receiver settings and reports stream EOF', async () => {
    installNuxtMocks()
    const encoder = new TextEncoder()
    let stream!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller
        controller.enqueue(encoder.encode('{"type":"heartbeat"}\n'))
      },
    })
    const managedFetch = vi.fn<typeof fetch>(async () => new Response(body, { status: 200 }))
    const loadClientFactory = vi.fn<() => Promise<CreateEventHubReceiverClient>>()
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory, managedFetch })
    const form = createInitialEventHubConnectionForm()
    form.consumerGroup = '  managed-consumer  '
    form.lookbackMinutes = 3

    await expect(receiver.connect(form, 'managed')).resolves.toBe(true)
    expect(managedFetch).toHaveBeenCalledOnce()
    const [url, options] = managedFetch.mock.calls[0] ?? []
    expect(url).toBe('/api/event-hub/stream')
    expect(options).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        accept: 'application/x-ndjson',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ consumerGroup: 'managed-consumer', lookbackMinutes: 3 }),
    })
    expect(requestBody(options)).not.toContain('connectionString')
    expect(requestBody(options)).not.toContain('eventHubName')
    expect(loadClientFactory).not.toHaveBeenCalled()
    expect(receiver.status.value).toBe('connected')

    receiver.pause()
    expect(receiver.status.value).toBe('paused')
    const pauseStart = receiver.lastPause.value?.start
    expect(pauseStart).toBeTypeOf('number')
    receiver.clear()
    expect(receiver.lastPause.value).toStrictEqual({ start: pauseStart })
    receiver.resume()
    expect(receiver.status.value).toBe('connected')
    expect(receiver.lastPause.value?.end).toBeTypeOf('number')
    receiver.clear()
    expect(receiver.lastPause.value).toBeNull()

    stream.enqueue(
      encoder.encode(
        '{"type":"events","events":[{"body":{"msg":"resumed"},"enqueuedTimeUtc":"2026-07-12T12:00:00.000Z","partitionId":"0","sequenceNumber":1}]}\n',
      ),
    )
    await vi.waitFor(() => {
      expect(receiver.receivedCount.value).toBe(1)
    })
    expect(managedFetch).toHaveBeenCalledOnce()
    stream.close()
    await vi.waitFor(() => {
      expect(receiver.status.value).toBe('reconnecting')
    })
    expect(receiver.errors.value).toContain('Managed Event Hub stream ended')
    await receiver.disconnect()
  })

  it('clears managed state even when reset teardown fails', async () => {
    const mocks = installNuxtMocks()
    const encoder = new TextEncoder()
    let streamController!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
      },
    })
    const managedFetch = vi.fn<typeof fetch>(async () => new Response(body, { status: 200 }))
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ managedFetch })
    const onClear = vi.fn<() => void>()
    receiver.addNormalizedBatchSink({
      onClear,
      onRecords: vi.fn<(records: readonly FirewallLogRecord[]) => void>(),
    })

    await receiver.connect(createInitialEventHubConnectionForm(), 'managed')
    streamController.enqueue(
      encoder.encode(
        '{"type":"events","events":[{"body":{"msg":"managed"},"enqueuedTimeUtc":"2026-07-12T12:00:00.000Z","partitionId":"0","sequenceNumber":1}]}\n',
      ),
    )
    await vi.waitFor(() => {
      expect(receiver.receivedCount.value).toBe(1)
    })
    mocks.historyFlush.mockRejectedValueOnce(new Error('history flush failed'))

    await expect(receiver.reset()).rejects.toThrow('history flush failed')

    expect(mocks.logs.value).toStrictEqual([])
    expect(receiver.receivedCount.value).toBe(0)
    expect(receiver.categoryOptions.value).toStrictEqual([])
    expect(receiver.actionOptions.value).toStrictEqual([])
    expect(receiver.protocolOptions.value).toStrictEqual([])
    expect(onClear).toHaveBeenCalledOnce()
    expect(receiver.status.value).toBe('idle')
    expect(receiver.errors.value).toStrictEqual(['history flush failed'])
  })

  it('reconnects managed streams with resume positions and resets backoff on recovery', async () => {
    vi.useFakeTimers()
    installNuxtMocks()
    const encoder = new TextEncoder()
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = []
    const managedFetch = vi.fn<typeof fetch>(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controllers.push(controller)
        },
      })
      return new Response(body, { status: 200 })
    })
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ managedFetch })

    await receiver.connect(createInitialEventHubConnectionForm(), 'managed')
    controllers[0]!.enqueue(
      encoder.encode(
        '{"type":"events","events":[{"body":{"msg":"first"},"enqueuedTimeUtc":"2026-07-12T12:00:00.000Z","partitionId":"0","sequenceNumber":42}]}\n',
      ),
    )
    await vi.waitFor(() => {
      expect(receiver.getResumeFrom()).toStrictEqual({ '0': 42 })
    })

    receiver.pause()
    controllers[0]!.close()
    await vi.waitFor(() => {
      expect(receiver.errors.value).toContain('Managed Event Hub stream ended')
    })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(managedFetch).toHaveBeenCalledOnce()
    expect(receiver.status.value).toBe('paused')
    receiver.resume()
    receiver.resume()
    expect(receiver.status.value).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => {
      expect(managedFetch).toHaveBeenCalledTimes(2)
    })
    expect(receiver.status.value).toBe('connected')
    expect(receiver.errors.value).toStrictEqual([])
    expect(JSON.parse(requestBody(managedFetch.mock.calls[1]?.[1]))).toStrictEqual({
      consumerGroup: '$Default',
      lookbackMinutes: 15,
      resumeFrom: { '0': 42 },
    })

    controllers[1]!.enqueue(encoder.encode('{"type":"heartbeat"}\n'))
    controllers[1]!.enqueue(
      encoder.encode(
        '{"type":"events","events":[{"body":{"msg":"duplicate"},"enqueuedTimeUtc":"2026-07-12T12:00:01.000Z","partitionId":"0","sequenceNumber":42},{"body":{"msg":"fresh"},"enqueuedTimeUtc":"2026-07-12T12:00:02.000Z","partitionId":"0","sequenceNumber":43}]}\n',
      ),
    )
    await vi.waitFor(() => {
      expect(receiver.getResumeFrom()).toStrictEqual({ '0': 43 })
      expect(receiver.receivedCount.value).toBe(2)
    })
    controllers[1]!.close()
    await vi.waitFor(() => {
      expect(receiver.status.value).toBe('reconnecting')
    })
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => {
      expect(managedFetch).toHaveBeenCalledTimes(3)
    })

    await receiver.disconnect()
  })

  it('resumes once after a paused stream fails', async () => {
    const { managedFetch, receiver } = await failPausedStream()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(managedFetch).toHaveBeenCalledOnce()
    expect(receiver.status.value).toBe('paused')
    receiver.resume()
    expect(receiver.status.value).toBe('reconnecting')
    expect(receiver.lastPause.value?.end).toBe(Date.now())
    await vi.advanceTimersByTimeAsync(1_000)
    expect(receiver.status.value).toBe('connected')
    expect(managedFetch).toHaveBeenCalledTimes(2)
    await receiver.disconnect()
  })

  it.each(['disconnect', 'reset'] as const)(
    'cancels a scheduled recovery on %s',
    async (action) => {
      const { managedFetch, receiver } = await failPausedStream()
      receiver.resume()
      expect(receiver.status.value).toBe('reconnecting')
      await receiver[action]()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(receiver.status.value).toBe('idle')
      expect(managedFetch).toHaveBeenCalledOnce()
    },
  )

  it('discards a pending recovery when the connection is replaced', async () => {
    const { managedFetch, receiver, form } = await failPausedStream()
    receiver.resume()
    expect(receiver.status.value).toBe('reconnecting')
    await receiver.connect(form, 'managed')
    expect(receiver.lastPause.value).toBeNull()
    receiver.pause()
    receiver.resume()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(receiver.status.value).toBe('connected')
    expect(managedFetch).toHaveBeenCalledTimes(2)
    await receiver.disconnect()
  })

  it('reconnects after revalidating an expired managed session once', async () => {
    const { expire, managedFetch, receiver, revalidateManagedSession } =
      await connectExpiringSession(true)
    expire()
    await vi.waitFor(() => {
      expect(receiver.status.value).toBe('reconnecting')
    })
    expect(revalidateManagedSession).toHaveBeenCalledOnce()

    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => {
      expect(managedFetch).toHaveBeenCalledTimes(2)
    })

    await receiver.disconnect()
  })

  it('stops after an expired managed session cannot be revalidated', async () => {
    const { expire, managedFetch, receiver, revalidateManagedSession } =
      await connectExpiringSession(false)
    expire()
    await vi.waitFor(() => {
      expect(receiver.status.value).toBe('error')
    })
    expect(revalidateManagedSession).toHaveBeenCalledOnce()

    await vi.advanceTimersByTimeAsync(30_000)
    expect(managedFetch).toHaveBeenCalledOnce()
    expect(receiver.errors.value[0]).toContain('Sign in again')

    await receiver.disconnect()
  })

  it('keeps the sign-in error on Resume after a session expires while paused', async () => {
    const { expire, managedFetch, receiver } = await connectExpiringSession(false)
    receiver.pause()
    expect(receiver.status.value).toBe('paused')
    expire()
    await vi.waitFor(() => {
      expect(receiver.status.value).toBe('error')
    })

    receiver.resume()
    expect(receiver.status.value).toBe('error')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(managedFetch).toHaveBeenCalledOnce()
    expect(receiver.errors.value[0]).toContain('Sign in again')

    await receiver.disconnect()
  })

  it('stops managed reconnects after the finite attempt budget', async () => {
    vi.useFakeTimers()
    installNuxtMocks()
    const managedFetch = vi.fn<typeof fetch>(async () => {
      throw new Error('network unavailable')
    })
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ managedFetch })

    await expect(receiver.connect(createInitialEventHubConnectionForm(), 'managed')).resolves.toBe(
      false,
    )
    expect(receiver.status.value).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => {
      expect(receiver.status.value).toBe('error')
    })
    expect(managedFetch).toHaveBeenCalledTimes(6)
    expect(receiver.errors.value[0]).toBe('Event Hub reconnect attempts exhausted')

    await receiver.disconnect()
  })

  it('coalesces manual errors and resumes exclusively after the high-water mark', async () => {
    vi.useFakeTimers()
    installNuxtMocks()
    const clients: {
      close: ReturnType<typeof vi.fn<() => Promise<void>>>
      handlers: ReceiverHandlers
      options: Parameters<EventHubReceiverClient['subscribe']>[1]
      subscriptionClose: ReturnType<typeof vi.fn<() => Promise<void>>>
    }[] = []
    const createClient: CreateEventHubReceiverClient = () => {
      const close = vi.fn<() => Promise<void>>(async () => {})
      const subscriptionClose = vi.fn<() => Promise<void>>(async () => {})
      const nextClient: EventHubReceiverClient = {
        close,
        getPartitionIds: async () => ['0', '1'],
        subscribe(nextHandlers, nextOptions) {
          clients.push({
            close,
            handlers: nextHandlers,
            options: nextOptions,
            subscriptionClose,
          })
          return { close: subscriptionClose }
        },
      }
      return nextClient
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory: async () => createClient })
    await receiver.connect(createValidForm())
    const first = clients[0]!
    await first.handlers.processEvents([{ body: { msg: 'first' }, sequenceNumber: 10 }], {
      partitionId: '0',
      updateCheckpoint: async () => {},
    })

    await first.handlers.processError(new Error('first failure'))
    await first.handlers.processError(new Error('concurrent failure'))
    expect(receiver.status.value).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => {
      expect(clients).toHaveLength(2)
    })
    expect(first.subscriptionClose).toHaveBeenCalledOnce()
    expect(first.close).toHaveBeenCalledOnce()
    expect(clients[1]!.options.startPosition).toStrictEqual({
      '0': { sequenceNumber: 10, isInclusive: false },
      '1': { enqueuedOn: anyDate },
    })

    await clients[1]!.handlers.processEvents(
      [
        { body: { msg: 'duplicate' }, sequenceNumber: 10 },
        { body: { msg: 'fresh' }, sequenceNumber: 11 },
      ],
      { partitionId: '0', updateCheckpoint: async () => {} },
    )
    await vi.advanceTimersByTimeAsync(100)
    expect(receiver.receivedCount.value).toBe(2)
    expect(receiver.getResumeFrom()).toStrictEqual({ '0': 11 })

    await receiver.disconnect()
  })

  it.each([
    ['connected', false],
    ['paused', true],
  ] as const)(
    'marks a quiet managed receiver caught up while %s',
    async (expectedStatus, pauseBeforeSignal) => {
      installNuxtMocks()
      const encoder = new TextEncoder()
      let streamController!: ReadableStreamDefaultController<Uint8Array>
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller
        },
      })
      const managedFetch = vi.fn<typeof fetch>(async () => new Response(body, { status: 200 }))
      const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
      const receiver = useEventHubReceiver({ managedFetch })

      await expect(
        receiver.connect(createInitialEventHubConnectionForm(), 'managed'),
      ).resolves.toBe(true)
      expect(receiver.caughtUp.value).toBe(false)
      if (pauseBeforeSignal) {
        receiver.pause()
      }

      streamController.enqueue(encoder.encode('{"type":"caught-up"}\n'))

      await vi.waitFor(() => {
        expect(receiver.caughtUp.value).toBe(true)
      })
      expect(receiver.status.value).toBe(expectedStatus)
      expect(receiver.receivedCount.value).toBe(0)
      expect(receiver.errors.value).toStrictEqual([])
      receiver.clear()
      expect(receiver.caughtUp.value).toBe(true)
      await receiver.disconnect()
    },
  )

  it('publishes managed network-rule DNS with Event Hub metadata', async () => {
    vi.useFakeTimers()
    installNuxtMocks()
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `${JSON.stringify({
              type: 'events',
              events: [
                {
                  body: {
                    category: 'AZFWNetworkRule',
                    properties: {
                      Action: 'Allow',
                      Protocol: 'TCP',
                      SourceIp: '10.0.0.4',
                      SourcePort: 53_000,
                      DestinationIp: '168.63.129.16',
                      DestinationPort: 53,
                      Policy: 'hub-policy',
                      RuleCollectionGroup: 'hub-group',
                      RuleCollection: 'dns-rules',
                      Rule: 'allow-dns',
                    },
                    time: '2026-07-12T12:00:00.000Z',
                  },
                  enqueuedTimeUtc: '2026-07-12T12:00:01.000Z',
                  offset: '123',
                  partitionId: '0',
                  sequenceNumber: 42,
                  applicationProperties: { schemaVersion: '1', source: 'managed' },
                },
              ],
            })}\n`,
          ),
        )
      },
    })
    const managedFetch = vi.fn<typeof fetch>(async () => new Response(body, { status: 200 }))
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ managedFetch })
    const onRecords = vi.fn<(records: readonly FirewallLogRecord[]) => void>()
    receiver.addNormalizedBatchSink({ onRecords })

    await receiver.connect(createInitialEventHubConnectionForm(), 'managed')
    await vi.waitFor(() => {
      expect(receiver.status.value).toBe('connected')
    })
    vi.advanceTimersByTime(100)

    expect(onRecords).toHaveBeenCalledOnce()
    expect(onRecords.mock.calls[0]?.[0]).toStrictEqual([
      expect.objectContaining({
        dns: networkRuleDnsMatcher,
        enqueuedTimeUtc: '2026-07-12T12:00:01.000Z',
        applicationProperties: { schemaVersion: '1', source: 'managed' },
        offset: '123',
        partitionId: '0',
        sequenceNumber: '42',
      }),
    ])

    await receiver.disconnect()
  })

  it('correlates managed duplicate network-rule schemas before fan-out', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const mocks = installNuxtMocks()
    const bodies = createDuplicateNetworkRuleBodies()
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `${JSON.stringify({
              type: 'events',
              events: [
                {
                  body: bodies.legacy,
                  enqueuedTimeUtc: '2026-07-16T13:25:00.000Z',
                  partitionId: '0',
                  sequenceNumber: 1,
                },
                {
                  body: bodies.structured,
                  enqueuedTimeUtc: '2026-07-16T13:25:00.000Z',
                  partitionId: '0',
                  sequenceNumber: 2,
                },
              ],
            })}\n`,
          ),
        )
      },
    })
    const managedFetch = vi.fn<typeof fetch>(async () => new Response(body, { status: 200 }))
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ managedFetch })
    const onRecords = vi.fn<(records: readonly FirewallLogRecord[]) => void>()
    receiver.addNormalizedBatchSink({ onRecords })

    await receiver.connect(createInitialEventHubConnectionForm(), 'managed')
    await vi.waitFor(() => {
      expect(receiver.status.value).toBe('connected')
    })
    vi.advanceTimersByTime(100)

    expect(onRecords).toHaveBeenCalledOnce()
    expect(onRecords.mock.calls[0]?.[0]).toStrictEqual([
      expect.objectContaining({ category: 'AZFWNetworkRule' }),
    ])
    expect(mocks.logs.value).toHaveLength(1)
    expect(mocks.queueRecords).toHaveBeenCalledOnce()
    expect(receiver.receivedCount.value).toBe(1)
    expect(receiver.categoryOptions.value).toStrictEqual(['AZFWNetworkRule'])

    await receiver.disconnect()
  })

  it('suppresses managed replays independently per partition', async () => {
    vi.useFakeTimers()
    installNuxtMocks()
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `${JSON.stringify({
              type: 'events',
              events: [
                {
                  body: { msg: 'partition 0' },
                  enqueuedTimeUtc: '2026-07-12T12:00:00.000Z',
                  partitionId: '0',
                  sequenceNumber: 5,
                },
                {
                  body: { msg: 'partition 1' },
                  enqueuedTimeUtc: '2026-07-12T12:00:00.000Z',
                  partitionId: '1',
                  sequenceNumber: 2,
                },
              ],
            })}\n${JSON.stringify({
              type: 'events',
              events: [
                {
                  body: { msg: 'duplicate' },
                  enqueuedTimeUtc: '2026-07-12T12:00:01.000Z',
                  partitionId: '0',
                  sequenceNumber: 5,
                },
                {
                  body: { msg: 'older' },
                  enqueuedTimeUtc: '2026-07-12T12:00:01.000Z',
                  partitionId: '0',
                  sequenceNumber: 4,
                },
                {
                  body: { msg: 'fresh' },
                  enqueuedTimeUtc: '2026-07-12T12:00:01.000Z',
                  partitionId: '1',
                  sequenceNumber: 3,
                },
              ],
            })}\n`,
          ),
        )
      },
    })
    const managedFetch = vi.fn<typeof fetch>(async () => new Response(body, { status: 200 }))
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ managedFetch })

    await receiver.connect(createInitialEventHubConnectionForm(), 'managed')
    await vi.waitFor(() => {
      expect(receiver.getResumeFrom()).toStrictEqual({ '0': 5, '1': 3 })
    })
    vi.advanceTimersByTime(100)

    expect(receiver.receivedCount.value).toBe(3)
    receiver.clear()
    expect(receiver.getResumeFrom()).toStrictEqual({ '0': 5, '1': 3 })
    await receiver.disconnect()
  })

  it('allocates unique record indexes across expanded queued events', () => {
    const result = eventsToFirewallLogs(
      [
        {
          body: {
            records: [
              { msg: 'first', time: '2026-07-09T12:00:00.000Z' },
              { msg: 'second', time: '2026-07-09T12:00:01.000Z' },
            ],
          },
          sequenceNumber: 10,
        },
        {
          body: {
            records: [{ msg: 'third', time: '2026-07-09T12:00:02.000Z' }],
          },
          sequenceNumber: 11,
        },
      ],
      '0',
      7,
    )

    expect(result.nextIndex).toBe(10)
    expect(new Set(result.records.map((log) => log.id)).size).toBe(3)
    expect(result.records.map((log) => log.id)).toStrictEqual([
      '0:10:0:2026-07-09T12:00:00.000Z:resource:unknown',
      '0:10:1:2026-07-09T12:00:01.000Z:resource:unknown',
      '0:11:0:2026-07-09T12:00:02.000Z:resource:unknown',
    ])
  })

  it('expands malformed binary Azure Monitor batches instead of publishing an Unknown row', () => {
    const body = new TextEncoder().encode(
      String.raw`{"records":[{"time":"2026-07-16T16:28:38.728265+00:00","properties": {\"msg\":\"DNS Request: 192.168.179.30:54245 - 49226 AAAA IN \\ 100.112.0.22. udp 42 false 1224 NXDOMAIN\"},"category":"AzureFirewallDnsProxy"}]}`,
    )

    const result = eventsToFirewallLogs(
      [{ body, enqueuedTimeUtc: '2026-07-16T16:29:17.000Z', sequenceNumber: 42 }],
      '0',
      0,
    )

    expect(result.records).toStrictEqual([
      expect.objectContaining({
        timestamp: '2026-07-16T16:28:38.728Z',
        category: 'AzureFirewallDnsProxy',
        action: 'DNS query',
        protocol: 'UDP',
      }),
    ])
  })

  it('normalizes equivalent manual and managed Event Hub DNS envelopes identically', () => {
    const body = {
      time: '2026-07-12T12:00:00.000Z',
      category: 'AZFWNetworkRule',
      properties: {
        Action: 'Allow',
        Protocol: 'TCP',
        SourceIp: '10.0.0.4',
        SourcePort: 53_000,
        DestinationIp: '168.63.129.16',
        DestinationPort: 53,
      },
    }
    const properties = { schemaVersion: '1', diagnosticCategory: 'network' }
    const manual = eventsToFirewallLogs(
      [
        {
          body,
          enqueuedTimeUtc: new Date('2026-07-12T12:00:01.000Z'),
          offset: '123',
          sequenceNumber: 42,
          properties,
        },
      ],
      '0',
      0,
    )
    const managed = eventsToFirewallLogs(
      [
        {
          body,
          enqueuedTimeUtc: '2026-07-12T12:00:01.000Z',
          offset: '123',
          sequenceNumber: 42,
          properties,
        },
      ],
      '0',
      0,
    )

    expect(managed).toStrictEqual(manual)
    expect(managed.records[0]).toMatchObject({
      applicationProperties: properties,
      enqueuedTimeUtc: '2026-07-12T12:00:01.000Z',
      dns: {
        source: 'network-rule',
        protocol: 'TCP',
        clientIp: '10.0.0.4',
        serverIp: '168.63.129.16',
      },
    })
  })

  it('correlates manual duplicate schemas across receiver batches', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const mocks = installNuxtMocks()
    const bodies = createDuplicateNetworkRuleBodies()
    let handlers: ReceiverHandlers | undefined
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory: async () => () => client })
    const onRecords = vi.fn<(records: readonly FirewallLogRecord[]) => void>()
    receiver.addNormalizedBatchSink({ onRecords })
    await receiver.connect(createValidForm())

    await requireHandlers(handlers).processEvents([{ body: bodies.legacy, sequenceNumber: 1 }], {
      partitionId: '0',
    })
    vi.advanceTimersByTime(100)
    expect(onRecords).not.toHaveBeenCalled()
    expect(receiver.receivedCount.value).toBe(0)

    vi.advanceTimersByTime(50)
    await requireHandlers(handlers).processEvents(
      [{ body: bodies.structured, sequenceNumber: 2 }],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)

    expect(onRecords).toHaveBeenCalledOnce()
    expect(onRecords.mock.calls[0]?.[0]).toStrictEqual([
      expect.objectContaining({ category: 'AZFWNetworkRule' }),
    ])
    expect(mocks.logs.value).toHaveLength(1)
    expect(mocks.queueRecords).toHaveBeenCalledOnce()
    expect(receiver.receivedCount.value).toBe(1)
    expect(receiver.categoryOptions.value).toStrictEqual(['AZFWNetworkRule'])

    await receiver.disconnect()
  })

  it('allocates fallback indexes from physical records after correlation', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    installNuxtMocks()
    const bodies = createDuplicateNetworkRuleBodies()
    let handlers: ReceiverHandlers | undefined
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory: async () => () => client })
    const onRecords = vi.fn<(records: readonly FirewallLogRecord[]) => void>()
    receiver.addNormalizedBatchSink({ onRecords })
    await receiver.connect(createValidForm())

    await requireHandlers(handlers).processEvents(
      [{ body: bodies.legacy }, { body: bodies.structured }],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)
    await requireHandlers(handlers).processEvents(
      [{ body: { time: '2026-07-16T13:25:01.000Z', msg: 'third' } }],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)

    expect(onRecords).toHaveBeenCalledTimes(2)
    expect(onRecords.mock.calls[1]?.[0]?.[0]?.id).toContain('0:index-2:0:')
    expect(receiver.receivedCount.value).toBe(2)
    await receiver.disconnect()
  })

  it('starts fallback indexes from zero after a temporary receiver session ends', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const stateCache = new Map<string, Ref<unknown>>()
    installNuxtMocks([], stateCache)
    const bodies = createDuplicateNetworkRuleBodies()
    let handlers: ReceiverHandlers | undefined
    const createClient: CreateEventHubReceiverClient = () => ({
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    })
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const firstReceiver = useEventHubReceiver({ loadClientFactory: async () => createClient })
    await firstReceiver.connect(createValidForm())
    await requireHandlers(handlers).processEvents(
      [{ body: bodies.legacy }, { body: bodies.structured }],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)
    expect(firstReceiver.receivedCount.value).toBe(1)
    await firstReceiver.disconnect()

    installNuxtMocks([], stateCache)
    const secondReceiver = useEventHubReceiver({ loadClientFactory: async () => createClient })
    const onRecords = vi.fn<(records: readonly FirewallLogRecord[]) => void>()
    secondReceiver.addNormalizedBatchSink({ onRecords })
    await secondReceiver.connect(createValidForm())
    await requireHandlers(handlers).processEvents(
      [{ body: { time: '2026-07-16T13:25:01.000Z', msg: 'third' } }],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)

    expect(onRecords.mock.calls[0]?.[0]?.[0]?.id).toContain('0:index-0:0:')
    expect(secondReceiver.receivedCount.value).toBe(1)
    await secondReceiver.disconnect()
  })

  it('publishes unmatched legacy network rule after window and discards it on clear', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const mocks = installNuxtMocks()
    const bodies = createDuplicateNetworkRuleBodies()
    let handlers: ReceiverHandlers | undefined
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory: async () => () => client })
    const onRecords = vi.fn<(records: readonly FirewallLogRecord[]) => void>()
    receiver.addNormalizedBatchSink({ onRecords })
    await receiver.connect(createValidForm())

    await requireHandlers(handlers).processEvents([{ body: bodies.legacy, sequenceNumber: 1 }], {
      partitionId: '0',
    })
    vi.advanceTimersByTime(100 + 249)
    expect(onRecords).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onRecords).toHaveBeenCalledOnce()
    expect(onRecords.mock.calls[0]?.[0]).toStrictEqual([
      expect.objectContaining({ category: 'AzureFirewallNetworkRule' }),
    ])
    expect(receiver.receivedCount.value).toBe(1)

    receiver.clear()
    onRecords.mockClear()
    await requireHandlers(handlers).processEvents([{ body: bodies.legacy, sequenceNumber: 2 }], {
      partitionId: '0',
    })
    vi.advanceTimersByTime(100)
    receiver.clear()
    vi.advanceTimersByTime(250)

    expect(onRecords).not.toHaveBeenCalled()
    expect(mocks.logs.value).toStrictEqual([])
    expect(receiver.receivedCount.value).toBe(0)
    await receiver.disconnect()
  })

  it('does not correlate records across temporary sessions', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    installNuxtMocks()
    const bodies = createDuplicateNetworkRuleBodies()
    let handlers: ReceiverHandlers | undefined
    const createClient: CreateEventHubReceiverClient = () => ({
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    })
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory: async () => createClient })
    const onRecords = vi.fn<(records: readonly FirewallLogRecord[]) => void>()
    receiver.addNormalizedBatchSink({ onRecords })

    await receiver.connect(createValidForm())
    await requireHandlers(handlers).processEvents(
      [{ body: bodies.structured, sequenceNumber: 1 }],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)
    expect(onRecords).toHaveBeenCalledOnce()
    await receiver.disconnect()

    onRecords.mockClear()
    await receiver.connect(createValidForm())
    await requireHandlers(handlers).processEvents([{ body: bodies.legacy, sequenceNumber: 2 }], {
      partitionId: '0',
    })
    vi.advanceTimersByTime(100 + 249)
    expect(onRecords).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)

    expect(onRecords).toHaveBeenCalledOnce()
    expect(onRecords.mock.calls[0]?.[0]?.[0]?.category).toBe('AzureFirewallNetworkRule')
    expect(receiver.receivedCount.value).toBe(1)
    await receiver.disconnect()
  })

  it('isolates records, counters, options, errors, resume state, and history on direct switch', async () => {
    vi.useFakeTimers()
    const mocks = installNuxtMocks()
    const handlers: ReceiverHandlers[] = []
    const clientCloses: Mock<() => Promise<void>>[] = []
    const createClient: CreateEventHubReceiverClient = () => {
      const close = vi.fn<() => Promise<void>>(async () => {})
      clientCloses.push(close)
      const client: EventHubReceiverClient = {
        close,
        getPartitionIds: vi.fn<() => Promise<string[]>>(async () => ['0']),
        subscribe: (nextHandlers) => {
          handlers.push(nextHandlers)
          return { close: vi.fn<() => Promise<void>>(async () => {}) }
        },
      }
      return client
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory: async () => createClient })

    await receiver.connect(createValidForm())
    await requireHandlers(handlers[0]).processEvents(
      [
        {
          body: {
            category: 'AZFWNetworkRule',
            properties: { Action: 'Deny', Protocol: 'TCP' },
            time: '2026-07-16T13:25:00.000Z',
          },
          sequenceNumber: 7,
        },
      ],
      { partitionId: '0' },
    )
    await requireHandlers(handlers[0]).processError(new Error('source A error'))
    vi.advanceTimersByTime(100)

    expect(mocks.logs.value).toHaveLength(1)
    expect(receiver.receivedCount.value).toBe(1)
    expect(receiver.categoryOptions.value).toStrictEqual(['AZFWNetworkRule'])
    expect(receiver.actionOptions.value).toStrictEqual(['Deny'])
    expect(receiver.protocolOptions.value).toStrictEqual(['TCP'])
    expect(receiver.errors.value).toStrictEqual(['source A error'])
    expect(receiver.getResumeFrom()).toStrictEqual({ '0': 7 })

    await receiver.connect(createValidForm())

    expect(clientCloses[0]).toHaveBeenCalledOnce()
    expect(mocks.logs.value).toStrictEqual([])
    expect(receiver.receivedCount.value).toBe(0)
    expect(receiver.categoryOptions.value).toStrictEqual([])
    expect(receiver.actionOptions.value).toStrictEqual([])
    expect(receiver.protocolOptions.value).toStrictEqual([])
    expect(receiver.errors.value).toStrictEqual([])
    expect(receiver.getResumeFrom()).toStrictEqual({})
    expect(mocks.historyClear).toHaveBeenCalledTimes(2)

    await requireHandlers(handlers[1]).processEvents(
      [
        {
          body: {
            category: 'AZFWApplicationRule',
            properties: { Action: 'Allow', Protocol: 'HTTPS' },
            time: '2026-07-16T13:26:00.000Z',
          },
          sequenceNumber: 1,
        },
      ],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)

    expect(mocks.logs.value).toStrictEqual([
      expect.objectContaining({
        category: 'AZFWApplicationRule',
        action: 'Allow',
        protocol: 'HTTPS',
      }),
    ])
    expect(receiver.receivedCount.value).toBe(1)
    expect(receiver.getResumeFrom()).toStrictEqual({ '0': 1 })
    await receiver.disconnect()
  })

  it('clears the prior temporary session and keeps the replacement closed when teardown fails', async () => {
    vi.useFakeTimers()
    const mocks = installNuxtMocks()
    let handlers: ReceiverHandlers | undefined
    const subscriptionClose = vi.fn<() => Promise<void>>(async () => {
      throw new Error('subscription close failed')
    })
    const clientClose = vi.fn<() => Promise<void>>(async () => {
      throw new Error('client close failed')
    })
    const createClient = vi.fn<CreateEventHubReceiverClient>(() => ({
      close: clientClose,
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: subscriptionClose }
      },
    }))
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory: async () => createClient })

    await receiver.connect(createValidForm())
    await requireHandlers(handlers).processEvents(
      [
        {
          body: {
            category: 'AZFWNetworkRule',
            properties: { Action: 'Deny', Protocol: 'TCP' },
          },
          sequenceNumber: 9,
        },
      ],
      { partitionId: '0' },
    )
    await requireHandlers(handlers).processError(new Error('source A error'))
    vi.advanceTimersByTime(100)

    await expect(receiver.connect(createValidForm())).resolves.toBe(false)

    expect(createClient).toHaveBeenCalledOnce()
    expect(mocks.logs.value).toStrictEqual([])
    expect(receiver.receivedCount.value).toBe(0)
    expect(receiver.categoryOptions.value).toStrictEqual([])
    expect(receiver.actionOptions.value).toStrictEqual([])
    expect(receiver.protocolOptions.value).toStrictEqual([])
    expect(receiver.getResumeFrom()).toStrictEqual({})
    expect(mocks.historyClear).toHaveBeenCalledTimes(2)
    expect(receiver.errors.value).toStrictEqual([
      'subscription close failed',
      'client close failed',
    ])
    expect(receiver.status.value).toBe('error')
  })

  it('does not open a temporary source when predecessor history cannot be cleared', async () => {
    const mocks = installNuxtMocks()
    mocks.historyClear.mockResolvedValueOnce(false)
    const loadClientFactory = vi.fn<() => Promise<CreateEventHubReceiverClient>>()
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory })

    await expect(receiver.connect(createValidForm())).resolves.toBe(false)

    expect(loadClientFactory).not.toHaveBeenCalled()
    expect(receiver.status.value).toBe('error')
    expect(receiver.errors.value).toStrictEqual(['Stored Event Hub history could not be cleared.'])
  })

  it('does not create or subscribe a client after connect is invalidated', async () => {
    installNuxtMocks()
    const factory = createDeferred<CreateEventHubReceiverClient>()
    const createClient = vi.fn<CreateEventHubReceiverClient>()
    const loadClientFactory = vi.fn<() => Promise<CreateEventHubReceiverClient>>(
      async () => await factory.promise,
    )
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory })

    const connectPromise = receiver.connect(createValidForm())
    await vi.waitFor(() => {
      expect(loadClientFactory).toHaveBeenCalledOnce()
    })

    await receiver.disconnect()
    factory.resolve(createClient)

    await expect(connectPromise).resolves.toBe(false)
    expect(createClient).not.toHaveBeenCalled()
    expect(receiver.status.value).toBe('idle')
  })

  it('allows only latest competing connect to create a client', async () => {
    installNuxtMocks()
    const firstFactory = createDeferred<CreateEventHubReceiverClient>()
    const firstCreateClient = vi.fn<CreateEventHubReceiverClient>()
    const secondSubscribe = vi.fn<EventHubReceiverClient['subscribe']>(() => ({
      close: vi.fn<() => Promise<void>>(async () => {}),
    }))
    const secondClient: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe: secondSubscribe,
    }
    const secondCreateClient = vi.fn<CreateEventHubReceiverClient>(() => secondClient)
    const loadClientFactory = vi
      .fn<() => Promise<CreateEventHubReceiverClient>>()
      .mockReturnValueOnce(firstFactory.promise)
      .mockResolvedValueOnce(secondCreateClient)
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory })

    const firstConnect = receiver.connect(createValidForm())
    await vi.waitFor(() => {
      expect(loadClientFactory).toHaveBeenCalledOnce()
    })
    const secondConnect = receiver.connect(createValidForm())

    await expect(secondConnect).resolves.toBe(true)
    firstFactory.resolve(firstCreateClient)

    await expect(firstConnect).resolves.toBe(false)
    expect(firstCreateClient).not.toHaveBeenCalled()
    expect(secondCreateClient).toHaveBeenCalledOnce()
    expect(secondSubscribe).toHaveBeenCalledOnce()
    expect(receiver.status.value).toBe('connected')

    await receiver.disconnect()
  })

  it('uses selected lookback for subscription start position', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-10T12:00:00.000Z'))
    installNuxtMocks()
    const subscribe = vi.fn<EventHubReceiverClient['subscribe']>(() => ({
      close: vi.fn<() => Promise<void>>(async () => {}),
    }))
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe,
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({
      loadClientFactory: async () => () => client,
    })
    const form = createValidForm()
    form.lookbackMinutes = 3

    await expect(receiver.connect(form)).resolves.toBe(true)

    expect(subscribe.mock.calls[0]?.[1]).toMatchObject({
      maxBatchSize: 50,
      maxWaitTimeInSeconds: 2,
      startPosition: { enqueuedOn: new Date('2026-07-10T11:57:00.000Z') },
    })

    await receiver.disconnect()
  })

  it('checkpoints advancing manual batches and builds complete resume positions', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-10T12:00:00.000Z'))
    installNuxtMocks()
    let handlers: ReceiverHandlers | undefined
    const updateCheckpoint = vi.fn<(event: EventHubLogEvent) => Promise<void>>(async () => {})
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      getPartitionIds: vi.fn<() => Promise<string[]>>(async () => ['0', '1']),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    }
    const { getManualEventHubStartPosition, useEventHubReceiver } =
      await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory: async () => () => client })

    await receiver.connect(createValidForm())
    const context = { partitionId: '0', updateCheckpoint }
    await requireHandlers(handlers).processEvents(
      [
        { body: { msg: 'first' }, sequenceNumber: 41 },
        { body: { msg: 'highest' }, sequenceNumber: 43 },
        { body: { msg: 'middle' }, sequenceNumber: 42 },
      ],
      context,
    )
    expect(updateCheckpoint).toHaveBeenCalledOnce()
    expect(updateCheckpoint).toHaveBeenLastCalledWith(
      expect.objectContaining({ sequenceNumber: 43 }),
    )

    await requireHandlers(handlers).processEvents(
      [{ body: { msg: 'replayed' }, sequenceNumber: 42 }],
      context,
    )
    expect(updateCheckpoint).toHaveBeenCalledOnce()
    expect(getManualEventHubStartPosition(3, ['0', '1'], new Map([['0', 43]]))).toStrictEqual({
      '0': { sequenceNumber: 43, isInclusive: false },
      '1': { enqueuedOn: new Date('2026-07-10T11:57:00.000Z') },
    })
    expect(getManualEventHubStartPosition(3, [], new Map([['0', 43]]))).toStrictEqual({
      enqueuedOn: new Date('2026-07-10T11:57:00.000Z'),
    })

    await receiver.disconnect()
  })

  it('keeps manual resume state monotonic within a connection generation', async () => {
    vi.useFakeTimers()
    installNuxtMocks()
    let handlers: ReceiverHandlers | undefined
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory: async () => () => client })

    await receiver.connect(createValidForm())
    await requireHandlers(handlers).processEvents(
      [
        { body: { msg: 'first' }, sequenceNumber: 10 },
        { body: { msg: 'older' }, sequenceNumber: 9 },
        { body: { msg: 'second' }, sequenceNumber: '11' },
      ],
      { partitionId: '0' },
    )
    await requireHandlers(handlers).processEvents(
      [{ body: { msg: 'other partition' }, sequenceNumber: 1 }],
      { partitionId: '1' },
    )
    vi.advanceTimersByTime(100)

    expect(receiver.receivedCount.value).toBe(3)
    expect(receiver.getResumeFrom()).toStrictEqual({ '0': 11, '1': 1 })

    receiver.pause()
    receiver.resume()
    receiver.clear()
    await requireHandlers(handlers).processEvents(
      [
        { body: { msg: 'duplicate' }, sequenceNumber: 11 },
        { body: { msg: 'fresh' }, sequenceNumber: 12 },
      ],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)

    expect(receiver.receivedCount.value).toBe(1)
    expect(receiver.getResumeFrom()).toStrictEqual({ '0': 12, '1': 1 })

    await receiver.connect(createValidForm())
    expect(receiver.getResumeFrom()).toStrictEqual({})
    await requireHandlers(handlers).processEvents(
      [{ body: { msg: 'new generation' }, sequenceNumber: 1 }],
      { partitionId: '0' },
    )
    expect(receiver.getResumeFrom()).toStrictEqual({ '0': 1 })

    await receiver.reset()
    expect(receiver.getResumeFrom()).toStrictEqual({})
  })

  it('marks a quiet temporary receiver caught up after reaching the partition head', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-10T12:10:00.000Z'))
    installNuxtMocks()
    let handlers: ReceiverHandlers | undefined
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({
      loadClientFactory: async () => () => client,
    })
    await receiver.connect(createValidForm())

    await requireHandlers(handlers).processEvents(
      [
        {
          enqueuedTimeUtc: new Date('2026-07-10T12:05:00.000Z'),
          body: {
            time: '2026-07-10T12:05:00.000Z',
            category: 'AZFWNetworkRule',
          },
        },
      ],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)
    expect(receiver.caughtUp.value).toBe(false)

    await requireHandlers(handlers).processEvents([], { partitionId: '0' })

    expect(receiver.caughtUp.value).toBe(true)
    expect(receiver.receivedCount.value).toBe(1)
    await receiver.disconnect()
  })

  it('collects filter options incrementally and resets them on clear', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-12T12:00:10.000Z'))
    installNuxtMocks()
    let handlers: ReceiverHandlers | undefined
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({
      loadClientFactory: async () => () => client,
    })
    await receiver.connect(createValidForm())

    await requireHandlers(handlers).processEvents(
      [
        {
          enqueuedTimeUtc: new Date('2026-07-12T12:00:00.000Z'),
          body: {
            records: [
              {
                time: '2026-07-12T12:00:02.000Z',
                category: 'AZFWNetworkRule',
                action: 'Allow',
                protocol: 'TCP',
              },
              {
                time: '2026-07-12T12:00:01.000Z',
                category: 'AZFWApplicationRule',
                action: 'allow',
                protocol: 'HTTPS',
              },
            ],
          },
        },
      ],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)

    expect(receiver.categoryOptions.value).toStrictEqual(['AZFWApplicationRule', 'AZFWNetworkRule'])
    expect(receiver.actionOptions.value).toStrictEqual(['Allow'])
    expect(receiver.protocolOptions.value).toStrictEqual(['HTTPS', 'TCP'])
    expect(receiver.latestSourceTimestamp.value).toBe('2026-07-12T12:00:02.000Z')
    expect(receiver.caughtUp.value).toBe(true)

    await requireHandlers(handlers).processEvents(
      [{ body: { time: '2026-07-12T12:00:00.000Z', category: 'AZFWNetworkRule' } }],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)
    expect(receiver.latestSourceTimestamp.value).toBe('2026-07-12T12:00:02.000Z')

    receiver.clear()
    expect(receiver.categoryOptions.value).toStrictEqual([])
    expect(receiver.actionOptions.value).toStrictEqual([])
    expect(receiver.protocolOptions.value).toStrictEqual([])
    expect(receiver.latestSourceTimestamp.value).toBeNull()
    expect(receiver.caughtUp.value).toBe(false)
    await receiver.disconnect()
  })

  it('publishes normalized manual network-rule DNS with equivalent metadata and clears', async () => {
    vi.useFakeTimers()
    installNuxtMocks()
    let handlers: ReceiverHandlers | undefined
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({
      loadClientFactory: async () => () => client,
    })
    const onRecords = vi.fn<(records: readonly FirewallLogRecord[]) => void>()
    const onClear = vi.fn<() => void>()
    receiver.addNormalizedBatchSink({ onClear, onRecords })
    await receiver.connect(createValidForm())
    onClear.mockClear()

    await requireHandlers(handlers).processEvents(
      [
        {
          body: {
            category: 'AZFWNetworkRule',
            properties: {
              Action: 'Allow',
              Protocol: 'TCP',
              SourceIp: '10.0.0.4',
              SourcePort: 53_000,
              DestinationIp: '168.63.129.16',
              DestinationPort: 53,
              Policy: 'hub-policy',
              RuleCollectionGroup: 'hub-group',
              RuleCollection: 'dns-rules',
              Rule: 'allow-dns',
            },
            time: '2026-07-12T12:00:00.000Z',
          },
          enqueuedTimeUtc: new Date('2026-07-12T12:00:01.000Z'),
          sequenceNumber: 42,
          offset: '123',
          properties: { schemaVersion: '1', source: 'manual' },
        },
      ],
      { partitionId: '0' },
    )

    expect(onRecords).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(onRecords).toHaveBeenCalledOnce()
    expect(onRecords.mock.calls[0]?.[0]).toStrictEqual([
      expect.objectContaining({
        category: 'AZFWNetworkRule',
        dns: networkRuleDnsMatcher,
        enqueuedTimeUtc: '2026-07-12T12:00:01.000Z',
        applicationProperties: { schemaVersion: '1', source: 'manual' },
        partitionId: '0',
        sequenceNumber: '42',
        offset: '123',
      }),
    ])

    receiver.clear()
    expect(onClear).toHaveBeenCalledOnce()
    await receiver.disconnect()
  })

  it('defers all-log filter option work while its UI is inactive and rebuilds on return', async () => {
    vi.useFakeTimers()
    installNuxtMocks()
    const uiPublishingEnabled = shallowRef(false)
    let handlers: ReceiverHandlers | undefined
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({
      loadClientFactory: async () => () => client,
      uiPublishingEnabled,
    })
    await receiver.connect(createValidForm())

    await requireHandlers(handlers).processEvents(
      [
        {
          body: {
            category: 'AZFWNetworkRule',
            properties: { Action: 'Deny', Protocol: 'UDP' },
          },
          sequenceNumber: 1,
        },
      ],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)

    expect(receiver.categoryOptions.value).toStrictEqual([])
    expect(receiver.actionOptions.value).toStrictEqual([])
    expect(receiver.protocolOptions.value).toStrictEqual([])

    uiPublishingEnabled.value = true
    expect(receiver.categoryOptions.value).toStrictEqual(['AZFWNetworkRule'])
    expect(receiver.actionOptions.value).toStrictEqual(['Deny'])
    expect(receiver.protocolOptions.value).toStrictEqual(['UDP'])
    await receiver.disconnect()
  })

  it('preserves records and monotonic resume state across automatic reconnect', async () => {
    vi.useFakeTimers()
    const mocks = installNuxtMocks()
    let handlers: ReceiverHandlers | undefined
    const startPositions: unknown[] = []
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {}),
      getPartitionIds: vi.fn<() => Promise<string[]>>(async () => ['0']),
      subscribe: (nextHandlers, options) => {
        handlers = nextHandlers
        startPositions.push(options.startPosition)
        return { close: vi.fn<() => Promise<void>>(async () => {}) }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({
      loadClientFactory: async () => () => client,
    })
    await receiver.connect(createValidForm())

    await requireHandlers(handlers).processEvents(
      [{ body: { msg: 'before reconnect' }, sequenceNumber: 4 }],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)

    receiver.pause()
    await requireHandlers(handlers).processError(new Error('paused receive failure'))
    expect(receiver.status.value).toBe('paused')
    expect(receiver.errors.value).toStrictEqual(['paused receive failure'])
    receiver.resume()

    await requireHandlers(handlers).processError(new Error('transient receive failure'))
    expect(receiver.status.value).toBe('reconnecting')
    expect(receiver.errors.value).toStrictEqual([
      'transient receive failure',
      'paused receive failure',
    ])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(receiver.status.value).toBe('connected')
    expect(receiver.errors.value).toStrictEqual([])
    expect(startPositions[1]).toStrictEqual({ '0': { sequenceNumber: 4, isInclusive: false } })
    expect(mocks.historyClear).toHaveBeenCalledOnce()

    await requireHandlers(handlers).processEvents(
      [{ body: { msg: 'after reconnect' }, sequenceNumber: 5 }],
      { partitionId: '0' },
    )
    vi.advanceTimersByTime(100)
    expect(mocks.logs.value).toHaveLength(2)
    expect(receiver.receivedCount.value).toBe(2)
    expect(receiver.getResumeFrom()).toStrictEqual({ '0': 5 })

    await receiver.disconnect()
  })

  it('closes resources before flushing and ignores teardown callbacks', async () => {
    const order: string[] = []
    const mocks = installNuxtMocks(order)
    let handlers: ReceiverHandlers | undefined
    const subscriptionClose = vi.fn<() => Promise<void>>(async () => {
      order.push('subscription-close')
      const registeredHandlers = requireHandlers(handlers)
      await registeredHandlers.processEvents(
        [{ body: { msg: 'late', time: '2026-07-09T12:01:00.000Z' } }],
        { partitionId: '0' },
      )
      await registeredHandlers.processError(new Error('late receiver error'))
    })
    const clientClose = vi.fn<() => Promise<void>>(async () => {
      order.push('client-close')
    })
    const client: EventHubReceiverClient = {
      close: clientClose,
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: subscriptionClose }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({
      loadClientFactory: async () => () => client,
    })

    await expect(receiver.connect(createValidForm())).resolves.toBe(true)
    order.length = 0
    await requireHandlers(handlers).processEvents(
      [{ body: { msg: 'pending', time: '2026-07-09T12:00:00.000Z' } }],
      { partitionId: '0' },
    )

    await receiver.disconnect()

    expect(order).toStrictEqual([
      'subscription-close',
      'client-close',
      'batch-flush',
      'history-flush',
      'history-clear',
    ])
    expect(mocks.logs.value).toStrictEqual([])
    expect(mocks.queueRecords).toHaveBeenCalledOnce()
    expect(receiver.receivedCount.value).toBe(0)
    expect(receiver.errors.value).toStrictEqual([])
    expect(receiver.status.value).toBe('idle')
  })

  it('flushes unmatched legacy correlation candidate during disconnect', async () => {
    const order: string[] = []
    const mocks = installNuxtMocks(order)
    const bodies = createDuplicateNetworkRuleBodies()
    let handlers: ReceiverHandlers | undefined
    const client: EventHubReceiverClient = {
      close: vi.fn<() => Promise<void>>(async () => {
        order.push('client-close')
      }),
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return {
          close: vi.fn<() => Promise<void>>(async () => {
            order.push('subscription-close')
          }),
        }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({ loadClientFactory: async () => () => client })
    await receiver.connect(createValidForm())
    order.length = 0

    await requireHandlers(handlers).processEvents([{ body: bodies.legacy, sequenceNumber: 1 }], {
      partitionId: '0',
    })
    await receiver.disconnect()

    expect(order).toStrictEqual([
      'subscription-close',
      'client-close',
      'batch-flush',
      'history-flush',
      'history-clear',
    ])
    expect(mocks.logs.value).toStrictEqual([])
    expect(mocks.queueRecords).toHaveBeenCalledOnce()
    expect(receiver.receivedCount.value).toBe(0)
  })

  it('resets paused receiver resources and buffered state', async () => {
    vi.useFakeTimers()
    const mocks = installNuxtMocks()
    let handlers: ReceiverHandlers | undefined
    const subscriptionClose = vi.fn<() => Promise<void>>(async () => {})
    const clientClose = vi.fn<() => Promise<void>>(async () => {})
    const client: EventHubReceiverClient = {
      close: clientClose,
      subscribe: (nextHandlers) => {
        handlers = nextHandlers
        return { close: subscriptionClose }
      },
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({
      loadClientFactory: async () => () => client,
    })
    const onClear = vi.fn<() => void>()
    receiver.addNormalizedBatchSink({
      onClear,
      onRecords: vi.fn<(records: readonly FirewallLogRecord[]) => void>(),
    })
    await receiver.connect(createValidForm())
    onClear.mockClear()
    await requireHandlers(handlers).processEvents(
      [
        {
          body: {
            category: 'AZFWNetworkRule',
            properties: { Action: 'Allow', Protocol: 'UDP' },
            time: '2026-07-12T12:00:00.000Z',
          },
        },
      ],
      { partitionId: '0' },
    )
    await requireHandlers(handlers).processError(new Error('stale receiver error'))
    vi.advanceTimersByTime(100)
    expect(mocks.logs.value).toHaveLength(1)
    expect(receiver.receivedCount.value).toBe(1)

    receiver.pause()
    await receiver.reset()

    expect(subscriptionClose).toHaveBeenCalledOnce()
    expect(clientClose).toHaveBeenCalledOnce()
    expect(mocks.logs.value).toStrictEqual([])
    expect(receiver.receivedCount.value).toBe(0)
    expect(receiver.latestSourceTimestamp.value).toBeNull()
    expect(receiver.errors.value).toStrictEqual([])
    expect(receiver.status.value).toBe('idle')
    expect(onClear).toHaveBeenCalledOnce()
  })

  it('shares one teardown across overlapping disconnect calls', async () => {
    installNuxtMocks()
    const closeBarrier: PromiseWithResolvers<void> = Promise.withResolvers()
    const subscriptionClose = vi.fn<() => Promise<void>>(async () => {
      await closeBarrier.promise
    })
    const clientClose = vi.fn<() => Promise<void>>(async () => {})
    const client: EventHubReceiverClient = {
      close: clientClose,
      subscribe: () => ({ close: subscriptionClose }),
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({
      loadClientFactory: async () => () => client,
    })
    await receiver.connect(createValidForm())

    const firstDisconnect = receiver.disconnect()
    const secondDisconnect = receiver.disconnect()

    expect(receiver.status.value).toBe('idle')
    expect(subscriptionClose).toHaveBeenCalledOnce()

    closeBarrier.resolve()
    await Promise.all([firstDisconnect, secondDisconnect])

    expect(subscriptionClose).toHaveBeenCalledOnce()
    expect(clientClose).toHaveBeenCalledOnce()
    expect(receiver.status.value).toBe('idle')
  })

  it('attempts both closes, reports failures, and clears resource references', async () => {
    installNuxtMocks()
    const subscriptionClose = vi.fn<() => Promise<void>>(async () => {
      throw new Error('subscription close failed')
    })
    const clientClose = vi.fn<() => Promise<void>>(async () => {
      throw new Error('client close failed')
    })
    const client: EventHubReceiverClient = {
      close: clientClose,
      subscribe: () => ({ close: subscriptionClose }),
    }
    const { useEventHubReceiver } = await import('../../app/composables/useEventHubReceiver')
    const receiver = useEventHubReceiver({
      loadClientFactory: async () => () => client,
    })
    await receiver.connect(createValidForm())

    await expect(receiver.disconnect()).rejects.toThrow(
      'subscription close failed client close failed',
    )

    expect(subscriptionClose).toHaveBeenCalledOnce()
    expect(clientClose).toHaveBeenCalledOnce()
    expect(receiver.errors.value).toStrictEqual([
      'subscription close failed',
      'client close failed',
    ])
    expect(receiver.status.value).toBe('idle')

    await expect(receiver.disconnect()).resolves.toBeUndefined()
    expect(subscriptionClose).toHaveBeenCalledOnce()
    expect(clientClose).toHaveBeenCalledOnce()
  })
})
