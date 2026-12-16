import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { EVENT_HUB_CONNECTION_STRING_STORAGE_KEY } from '../../app/utils/eventHubConnectionStorage'
import { LOG_HISTORY_DB_NAME, LOG_HISTORY_STORE_NAME } from '../../app/utils/logHistoryRecord'
import type { PersistedFirewallLogRecord } from '../../app/utils/logHistoryRecord'
import { mockManagedDeployment } from './support/deployment'
import { enterAnonymousMode, openSettings } from './support/logsWorkspace'
import {
  enqueueManagedEventHubEnvelope,
  mockManagedEventHubStream,
} from './support/managedEventHub'

const LOGS_URL_PATTERN = /\/logs/u
const RETENTION_OFF_ROW_PATTERN = /Jul 21.*10:00:00.*Network rules/u
const RETENTION_ON_ROW_PATTERN = /Jul 21.*10:01:00.*Network rules/u

async function getStoredLogCount(page: Page) {
  return await page.evaluate(
    async ({ databaseName, storeName }) =>
      await new Promise<number>((resolve, reject) => {
        const openRequest = indexedDB.open(databaseName)
        openRequest.addEventListener('error', () => {
          reject(openRequest.error ?? new Error('Opening log history database failed'))
        })
        openRequest.addEventListener('success', () => {
          const database = openRequest.result
          const countRequest = database.transaction(storeName).objectStore(storeName).count()
          countRequest.addEventListener('error', () => {
            database.close()
            reject(countRequest.error ?? new Error('Counting stored logs failed'))
          })
          countRequest.addEventListener('success', () => {
            database.close()
            resolve(countRequest.result)
          })
        })
      }),
    { databaseName: LOG_HISTORY_DB_NAME, storeName: LOG_HISTORY_STORE_NAME },
  )
}

async function storeLog(page: Page, record: PersistedFirewallLogRecord) {
  await page.evaluate(
    async ({ databaseName, log, storeName }) => {
      await new Promise<void>((resolve, reject) => {
        const openRequest = indexedDB.open(databaseName)
        openRequest.addEventListener('error', () => {
          reject(openRequest.error ?? new Error('Opening log history database failed'))
        })
        openRequest.addEventListener('success', () => {
          const database = openRequest.result
          const transaction = database.transaction(storeName, 'readwrite')
          transaction.objectStore(storeName).put(log)
          transaction.addEventListener('error', () => {
            database.close()
            reject(transaction.error ?? new Error('Storing log failed'))
          })
          transaction.addEventListener('complete', () => {
            database.close()
            resolve()
          })
        })
      })
    },
    { databaseName: LOG_HISTORY_DB_NAME, log: record, storeName: LOG_HISTORY_STORE_NAME },
  )
}

test('local log retention is opt-in and clearing is persistent', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-07-21T12:00:00.000Z'))
  await mockManagedDeployment(page, { eventHub: true, logAnalytics: false })
  await mockManagedEventHubStream(page)

  await page.goto('/logs')
  let settingsDrawer = await openSettings(page)

  const logRetentionSwitch = page.getByRole('switch', {
    name: 'Local log retention',
  })
  await expect(logRetentionSwitch).not.toBeChecked()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await enqueueManagedEventHubEnvelope(page, {
    type: 'events',
    events: [
      {
        body: {
          records: [
            {
              Action: 'Allow',
              Category: 'AZFWNetworkRule',
              msg: 'retention-off-record',
              Protocol: 'TCP',
              TimeGenerated: '2026-07-21T10:00:00.000Z',
            },
          ],
        },
        enqueuedTimeUtc: '2026-07-21T10:00:01.000Z',
        partitionId: '0',
        sequenceNumber: 1,
      },
    ],
  })
  await settingsDrawer.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByText('1 visible / 1 received')).toBeVisible()
  await expect(page.getByRole('row', { name: RETENTION_OFF_ROW_PATTERN })).toBeVisible()
  settingsDrawer = await openSettings(page)
  await settingsDrawer.getByRole('button', { name: 'Disconnect' }).click()
  await settingsDrawer.getByRole('button', { name: 'Connect', exact: true }).click()
  await settingsDrawer.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(
    page.getByRole('group', { name: 'All logs status and actions' }).getByRole('status'),
  ).toHaveText('Live')
  await expect.poll(async () => await getStoredLogCount(page)).toBe(0)

  await page.reload()
  await expect(page).toHaveURL(LOGS_URL_PATTERN)
  settingsDrawer = await openSettings(page)
  await expect(logRetentionSwitch).not.toBeChecked()
  await settingsDrawer.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByText('No logs received')).toBeVisible()
  settingsDrawer = await openSettings(page)

  await logRetentionSwitch.click()
  await expect(logRetentionSwitch).toBeChecked()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await enqueueManagedEventHubEnvelope(page, {
    type: 'events',
    events: [
      {
        body: {
          records: [
            {
              Action: 'Allow',
              Category: 'AZFWNetworkRule',
              msg: 'retention-on-record',
              Protocol: 'TCP',
              TimeGenerated: '2026-07-21T10:01:00.000Z',
            },
          ],
        },
        enqueuedTimeUtc: '2026-07-21T10:01:01.000Z',
        partitionId: '0',
        sequenceNumber: 2,
      },
    ],
  })
  await settingsDrawer.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByText('1 visible / 1 received')).toBeVisible()
  await expect(page.getByRole('row', { name: RETENTION_ON_ROW_PATTERN })).toBeVisible()
  await expect.poll(async () => await getStoredLogCount(page)).toBe(1)

  await openSettings(page)
  await logRetentionSwitch.click()
  const confirmation = page.getByRole('dialog', { name: 'Turn off local log retention?' })
  await expect(confirmation).toBeVisible()
  await expect(
    page.getByRole('switch', { name: 'Local log retention', includeHidden: true }),
  ).toBeChecked()
  await confirmation.getByRole('button', { name: 'Turn off and clear saved logs' }).click()
  await expect(logRetentionSwitch).not.toBeChecked()
  await expect.poll(async () => await getStoredLogCount(page)).toBe(0)
  await page.reload()
  await expect(page).toHaveURL(LOGS_URL_PATTERN)
  const reloadedSettings = await openSettings(page)
  await expect(logRetentionSwitch).not.toBeChecked()
  await reloadedSettings.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByText('No logs received')).toBeVisible()
})

test('starting a temporary Event Hub session removes predecessor history', async ({ page }) => {
  await enterAnonymousMode(page)
  await page.waitForLoadState('networkidle')
  const searchInput = page.getByRole('textbox', { name: 'Search logs' })
  await searchInput.fill('source A')
  const settingsDrawer = await openSettings(page)
  const logRetentionSwitch = settingsDrawer.getByRole('switch', {
    name: 'Local log retention',
  })
  await logRetentionSwitch.click()
  await expect(logRetentionSwitch).toBeChecked()
  await expect.poll(async () => await getStoredLogCount(page)).toBe(0)

  await storeLog(page, {
    id: 'source-a-record',
    timestamp: '2026-07-21T10:00:00.000Z',
    category: 'AZFWNetworkRule',
    action: 'Deny',
    protocol: 'TCP',
    message: 'source A must not survive',
    searchableText: 'source A must not survive',
  })
  await expect.poll(async () => await getStoredLogCount(page)).toBe(1)

  await settingsDrawer
    .getByRole('textbox', { name: 'Connection string*' })
    .fill(
      'Endpoint=sb://127.0.0.1:1/;SharedAccessKeyName=Listen;SharedAccessKey=temporary;EntityPath=source-b',
    )
  await settingsDrawer.getByRole('button', { name: 'Connect', exact: true }).click()

  await expect.poll(async () => await getStoredLogCount(page)).toBe(0)
  await expect(logRetentionSwitch).toBeChecked()
  await settingsDrawer.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(searchInput).toHaveValue('')
  await expect(page.getByRole('main')).toBeVisible()

  const simulator = page.getByRole('link', { name: 'Rule simulator' })
  await simulator.click()
  const leave = page.getByRole('dialog', { name: 'Leave the temporary Event Hub session?' })
  await expect(leave).toBeVisible()
  await leave.getByRole('button', { name: 'Cancel' }).click()
  await expect(page).toHaveURL(LOGS_URL_PATTERN)
  await simulator.click()
  await leave.getByRole('button', { name: 'Disconnect and leave' }).click()
  await expect(page.getByRole('heading', { name: 'Rule simulator', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Logs & DNS' }).click()
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible()
})

test('invalid Event Hub settings stay idle and show validation errors', async ({ page }) => {
  await enterAnonymousMode(page)
  await openSettings(page)

  await page
    .getByRole('textbox', { name: 'Connection string*' })
    .fill('Endpoint=sb://example.servicebus.windows.net/;')
  await page.getByRole('textbox', { name: 'Consumer group*' }).press('Enter')

  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await expect(settings.getByRole('textbox', { name: 'Connection string*' })).toHaveAttribute(
    'aria-invalid',
    'true',
  )
  await expect(
    settings.getByText('Connection string must include SharedAccessKeyName.'),
  ).toBeVisible()
  await settings
    .getByRole('textbox', { name: 'Connection string*' })
    .fill('Endpoint=sb://example.servicebus.windows.net/;SharedAccessKeyName=Listen;')
  await settings.getByRole('textbox', { name: 'Consumer group*' }).press('Enter')
  await expect(settings.getByText('Connection string must include SharedAccessKey.')).toBeVisible()
  await expect(
    settings.getByText('Event Hub name is required when EntityPath is not present.'),
  ).toBeVisible()
  await expect(settings.getByRole('button', { name: 'Disconnect', exact: true })).toBeDisabled()
})

test('connection string persistence is explicit and reversible', async ({ page }) => {
  const connectionString =
    'Endpoint=sb://example.servicebus.windows.net/;SharedAccessKeyName=Listen;SharedAccessKey=secret;EntityPath=fw-logs'

  await enterAnonymousMode(page)
  await openSettings(page)

  const connectionStringInput = page.getByRole('textbox', {
    name: 'Connection string*',
  })
  const rememberConnectionString = page.getByRole('checkbox', {
    name: 'Remember connection string',
  })

  await expect(connectionStringInput).toHaveValue('')
  await expect(rememberConnectionString).not.toBeChecked()
  await connectionStringInput.fill(connectionString)
  await rememberConnectionString.check()

  await page.reload()
  await expect(page).toHaveURL(LOGS_URL_PATTERN)
  await openSettings(page)
  await expect(connectionStringInput).toHaveValue(connectionString)
  await expect(rememberConnectionString).toBeChecked()

  await rememberConnectionString.uncheck()
  await page.reload()
  await expect(page).toHaveURL(LOGS_URL_PATTERN)
  await openSettings(page)
  await expect(connectionStringInput).toHaveValue('')
  await expect(rememberConnectionString).not.toBeChecked()
})

test('connection string remains opted in when browser storage removal fails', async ({ page }) => {
  const connectionString =
    'Endpoint=sb://example.servicebus.windows.net/;SharedAccessKeyName=Listen;SharedAccessKey=secret;EntityPath=fw-logs'

  await enterAnonymousMode(page)
  await openSettings(page)

  const connectionStringInput = page.getByRole('textbox', {
    name: 'Connection string*',
  })
  const rememberConnectionString = page.getByRole('checkbox', {
    name: 'Remember connection string',
  })
  await connectionStringInput.fill(connectionString)
  await rememberConnectionString.check()
  await page.evaluate((key) => {
    const removeLocalItem = localStorage.removeItem.bind(localStorage)
    const removeSessionItem = sessionStorage.removeItem.bind(sessionStorage)
    Storage.prototype.removeItem = function (itemKey) {
      if (itemKey === key) {
        throw new DOMException('Storage is blocked', 'SecurityError')
      }
      if (this === localStorage) {
        removeLocalItem(itemKey)
      } else {
        removeSessionItem(itemKey)
      }
    }
  }, EVENT_HUB_CONNECTION_STRING_STORAGE_KEY)

  await rememberConnectionString.click()

  await expect(rememberConnectionString).toBeChecked()
  await expect(
    page.getByText('Connection string could not be removed from browser storage.'),
  ).toBeVisible()
})

test('connection string stays opted out when browser storage saving fails', async ({ page }) => {
  const connectionString =
    'Endpoint=sb://example.servicebus.windows.net/;SharedAccessKeyName=Listen;SharedAccessKey=secret;EntityPath=fw-logs'
  await enterAnonymousMode(page)
  await openSettings(page)

  const connectionStringInput = page.getByRole('textbox', {
    name: 'Connection string*',
  })
  const rememberConnectionString = page.getByRole('checkbox', {
    name: 'Remember connection string',
  })
  await connectionStringInput.fill(connectionString)
  await page.evaluate((key) => {
    const setLocalItem = localStorage.setItem.bind(localStorage)
    const setSessionItem = sessionStorage.setItem.bind(sessionStorage)
    Storage.prototype.setItem = function (itemKey, value) {
      if (itemKey === key) {
        throw new DOMException('Storage is blocked', 'SecurityError')
      }
      if (this === localStorage) {
        setLocalItem(itemKey, value)
      } else {
        setSessionItem(itemKey, value)
      }
    }
  }, EVENT_HUB_CONNECTION_STRING_STORAGE_KEY)

  await rememberConnectionString.click()

  await expect(rememberConnectionString).not.toBeChecked()
  await expect(
    page.getByText('Connection string could not be saved in browser storage.'),
  ).toBeVisible()
  await page.reload()
  await expect(page).toHaveURL(LOGS_URL_PATTERN)
  await openSettings(page)
  await expect(connectionStringInput).toHaveValue('')
  await expect(rememberConnectionString).not.toBeChecked()
})
