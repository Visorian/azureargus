import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { mockManagedDeployment } from './support/deployment'
import { openSettings } from './support/logsWorkspace'
import {
  closeManagedEventHubStream,
  enqueueManagedEventHubEnvelope,
  getManagedEventHubRequests,
  mockManagedEventHubStream,
} from './support/managedEventHub'

const NETWORK_RULE_ROW_PATTERN = /Jul 12.*Network rules.*Allow.*TCP/u

const EDIT_FILTERS_PATTERN = /^Edit filters/u
const PRESET_RANGE_PATTERN = /Last 15 minutes/u

async function sendLiveRecords(page: Page) {
  await enqueueManagedEventHubEnvelope(page, {
    type: 'events',
    events: [
      {
        body: {
          records: [
            {
              Action: 'Allow',
              Category: 'AZFWNetworkRule',
              msg: 'managed-stream-record',
              Protocol: 'TCP',
              TimeGenerated: '2026-07-12T14:30:00.000Z',
            },
            {
              category: 'AzureFirewallDnsProxy',
              operationName: 'AzureFirewallDnsProxyLog',
              properties: {
                msg: 'DNS Request: 10.140.16.133:29135 - 50772 A IN winatp-gw-neu3.microsoft.com. udp 57 false 1232 NOERROR qr,rd,ra 336 0.0032s',
              },
              time: '2026-07-12T14:30:00.500Z',
            },
          ],
        },
        enqueuedTimeUtc: '2026-07-12T14:30:01.000Z',
        partitionId: '0',
        sequenceNumber: 42,
      },
    ],
  })
}

async function startInvestigation(page: Page) {
  await mockManagedDeployment(page, { eventHub: true, logAnalytics: true })
  await mockManagedEventHubStream(page)
  await page.route('**/api/log-analytics/dns/readiness', async (route) => {
    await route.fulfill({ json: { readiness: [] } })
  })
  await page.goto('/logs')
  const settings = await openSettings(page)
  await settings.getByRole('button', { name: 'Connect', exact: true }).click()
  await settings.getByRole('button', { name: 'Close' }).click()
  await sendLiveRecords(page)
  await expect(page.getByText('2 visible / 2 received')).toBeVisible()
  await page.getByRole('textbox', { name: 'Search logs' }).fill('managed-stream-record')
  await expect(page.getByText('1 visible / 2 received')).toBeVisible()
}

test('a query draft and a cancelled run preserve the live capture until a valid run is confirmed', async ({
  page,
}) => {
  let queries = 0
  await page.route('**/api/log-analytics/query', async (route) => {
    queries += 1
    await route.fulfill({ json: { records: [], limit: 1_000, truncated: false } })
  })
  await startInvestigation(page)
  const analytics = page.getByRole('radio', { name: 'Log Analytics' })
  const live = page.getByRole('radio', { name: 'Live Event Hub' })
  const source = page.getByRole('textbox', { name: 'Source address', exact: true })
  const dns = page.getByRole('radio', { name: 'DNS troubleshooting' })
  const allLogs = page.getByRole('radio', { name: 'All logs' })
  await analytics.click()
  await source.click()
  await source.fill('10.0.0.4')
  await dns.click()
  await page.getByRole('textbox', { name: 'DNS client' }).fill('10.0.0.5')
  await live.click()
  await expect(page.getByText('1 entry', { exact: true })).toBeVisible()
  await allLogs.click()
  await expect(page.getByText('1 visible / 2 received')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible()

  await analytics.click()
  await expect(source).toHaveValue('10.0.0.4')
  const prompt = page.getByRole('dialog', { name: 'End the live session and run this query?' })
  await source.press('Enter')
  await expect(prompt.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await live.click()
  await expect(page.getByText('1 visible / 2 received')).toBeVisible()
  expect(queries).toBe(0)
  await analytics.click()
  await page.getByRole('button', { name: 'Run query' }).click()
  await prompt.getByRole('button', { name: 'End session and run' }).click()
  await expect.poll(() => queries).toBe(1)
  await source.press('Enter')
  await expect.poll(() => queries).toBe(2)
  await live.click()
  await expect(page.getByText('0 visible / 0 received')).toBeVisible()
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible()
})

test('invalid DNS queries leave the stream intact and a valid DNS run asks before resetting', async ({
  page,
}) => {
  await startInvestigation(page)
  await page.getByRole('radio', { name: 'DNS troubleshooting' }).click()
  await page.getByRole('radio', { name: 'Log Analytics' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: EDIT_FILTERS_PATTERN }).click()
  const search = page.getByRole('textbox', { name: 'Domain or DNS search' })
  await search.fill('a'.repeat(257))
  await search.press('Enter')
  await expect(
    page.getByText('Shorten the query filters and try again.', { exact: true }),
  ).toBeVisible()
  await expect(search).toBeVisible()
  await search.fill('example')
  await search.press('Enter')
  const prompt = page.getByRole('dialog', { name: 'End the live session and run this query?' })
  await prompt.getByRole('button', { name: 'Cancel' }).click()
  await expect(search).toBeVisible()
  await expect(search).toHaveValue('example')
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole('radio', { name: 'Live Event Hub' }).click()
  await expect(page.getByText('1 entry', { exact: true })).toBeVisible()
})

test('the simulator preserves a managed investigation and clearing DNS leaves live logs intact', async ({
  page,
}) => {
  await startInvestigation(page)
  const dns = page.getByRole('radio', { name: 'DNS troubleshooting' })
  await dns.click()
  const search = page.getByRole('textbox', { name: 'Domain or DNS search' })
  await search.fill('winatp')
  await expect(page.getByText('1 entry', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Rule simulator' }).click()
  await expect(page.getByRole('heading', { name: 'Rule simulator', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Logs & DNS' }).click()
  await expect(dns).toBeChecked()
  await expect(search).toHaveValue('winatp')
  await expect(page.getByText('1 entry', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible()
  await page.getByRole('button', { name: 'Clear DNS results' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Clear DNS results' }).click()
  await expect(page.getByText('0 entries', { exact: true })).toBeVisible()
  await page.getByRole('radio', { name: 'All logs' }).click()
  await expect(page.getByText('1 visible / 2 received')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Search logs' })).toHaveValue(
    'managed-stream-record',
  )
  expect(await getManagedEventHubRequests(page)).toHaveLength(1)
})

test('managed Event Hub uses configured server stream without exposing credentials', async ({
  page,
}) => {
  await mockManagedDeployment(page, { eventHub: true, logAnalytics: true })
  await mockManagedEventHubStream(page)

  await page.goto('/logs')
  await expect(page.getByText('Managed User')).toBeVisible({ timeout: 15_000 })
  const settingsDrawer = await openSettings(page)
  await expect(page.getByRole('textbox', { name: 'Connection string' })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Event Hub name' })).toHaveCount(0)
  await expect(page.getByRole('checkbox', { name: 'Remember connection string' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect
    .poll(async () => await getManagedEventHubRequests(page))
    .toEqual([{ consumerGroup: '$Default', lookbackMinutes: 15 }])
  await expect
    .poll(async () => JSON.stringify(await getManagedEventHubRequests(page)))
    .not.toContain('connectionString')
  await sendLiveRecords(page)
  await settingsDrawer.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByText('2 visible / 2 received')).toBeVisible()
  await expect(page.getByText('Catching up', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await closeManagedEventHubStream(page)
  await expect(page.getByText('Paused', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await expect(
    page
      .getByRole('group', { name: 'All logs status and actions' })
      .getByText('Reconnecting', { exact: true }),
  ).toBeVisible()
  await expect
    .poll(async () => await getManagedEventHubRequests(page))
    .toEqual([
      { consumerGroup: '$Default', lookbackMinutes: 15 },
      { consumerGroup: '$Default', lookbackMinutes: 15, resumeFrom: { '0': 42 } },
    ])
  await enqueueManagedEventHubEnvelope(page, { type: 'heartbeat' })
  await enqueueManagedEventHubEnvelope(page, {
    type: 'events',
    events: [
      {
        body: {
          Action: 'Allow',
          Category: 'AZFWNetworkRule',
          msg: 'managed-recovered-record',
          Protocol: 'TCP',
          TimeGenerated: '2026-07-12T14:30:30.000Z',
        },
        enqueuedTimeUtc: '2026-07-12T14:30:31.000Z',
        partitionId: '0',
        sequenceNumber: 43,
      },
    ],
  })
  await expect(page.getByText('3 visible / 3 received')).toBeVisible()
  await expect(
    page
      .getByRole('group', { name: 'All logs status and actions' })
      .getByText('Catching up', { exact: true }),
  ).toBeVisible()
  await enqueueManagedEventHubEnvelope(page, { type: 'caught-up' })
  await expect(page.getByText('Latest', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open Event Hub settings' })).toHaveCount(0)
  const networkRows = page.getByRole('row', {
    name: NETWORK_RULE_ROW_PATTERN,
  })
  await expect(networkRows).toHaveCount(2)
  await expect(networkRows.first()).toBeVisible()
  const categoryFilter = page.locator('summary').filter({ hasText: 'Categories' })
  await categoryFilter.click()
  const networkCategory = page.getByRole('checkbox', { name: 'Network rules', exact: true })
  const dnsCategory = page.getByRole('checkbox', { name: 'AzureFirewallDnsProxy', exact: true })
  await networkCategory.click()
  await expect(page.getByText('2 visible / 3 received')).toBeVisible()
  await dnsCategory.click()
  await expect(page.getByText('3 visible / 3 received')).toBeVisible()
  await networkCategory.click()
  await expect(page.getByText('1 visible / 3 received')).toBeVisible()
  await page.keyboard.press('Escape')
  const firewallTable = page.getByRole('grid', { name: 'Firewall logs' })
  const tableBox = await firewallTable.boundingBox()
  expect(tableBox?.x).toBeGreaterThanOrEqual(15)

  await page.getByRole('radio', { name: 'DNS troubleshooting' }).click()
  await expect(
    page
      .getByRole('group', { name: 'DNS troubleshooting status and actions' })
      .getByText('1 entry', { exact: true }),
  ).toBeVisible()
  await expect(
    page
      .getByTestId('dns-entry-scroll')
      .getByRole('row')
      .filter({ hasText: 'winatp-gw-neu3.microsoft.com.' }),
  ).toBeVisible()
  await page.getByRole('radio', { name: 'All logs' }).click()
  const clear = page.getByRole('button', { name: 'Clear live logs', exact: true })
  await clear.click()
  const confirmation = page.getByRole('dialog', { name: 'Clear all live logs?' })
  await expect(confirmation).toContainText('hidden by filters')
  await expect(confirmation).toContainText('DNS')
  await confirmation.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText('1 visible / 3 received')).toBeVisible()
  await clear.click()
  await confirmation.getByRole('button', { name: 'Clear all live logs' }).click()
  await page.getByRole('radio', { name: 'DNS troubleshooting' }).click()
  await expect(page.getByText('0 entries', { exact: true })).toBeVisible()
  await page.getByRole('radio', { name: 'All logs' }).click()
  await expect(page.getByText('0 visible / 0 received')).toBeVisible()
  await enqueueManagedEventHubEnvelope(page, {
    type: 'events',
    events: [
      {
        body: {
          records: [
            {
              Action: 'Allow',
              Category: 'AZFWNetworkRule',
              msg: 'post-clear-record',
              Protocol: 'TCP',
              TimeGenerated: '2026-07-12T14:31:00.000Z',
            },
          ],
        },
        enqueuedTimeUtc: '2026-07-12T14:31:01.000Z',
        partitionId: '0',
        sequenceNumber: 44,
      },
    ],
  })
  await expect(page.getByText('Latest', { exact: true })).toBeVisible()
})

test('managed Log Analytics-only deployment shows normalized AzureDiagnostics rows', async ({
  page,
}) => {
  await mockManagedDeployment(page, { eventHub: false, logAnalytics: true })
  await page.route('**/api/log-analytics/dns/readiness', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      json: {
        readiness: [
          {
            source: 'network-rule',
            storage: 'resource-specific',
            status: 'missing',
            sampleCount: null,
          },
          {
            source: 'network-rule',
            storage: 'azure-diagnostics',
            status: 'success',
            sampleCount: 2,
          },
        ],
      },
    })
  })
  await page.route('**/api/log-analytics/query', async (route) => {
    const requestBody: unknown = route.request().postDataJSON()
    expect(requestBody).not.toHaveProperty('workspaceId')
    expect(requestBody).toMatchObject({
      filters: { category: ['AZFWNetworkRule', 'AZFWApplicationRule'] },
      limit: 2_000,
      storage: 'azure-diagnostics',
    })
    await route.fulfill({
      contentType: 'application/json',
      json: {
        limit: 2_000,
        records: [
          {
            action: 'Allow',
            category: 'AZFWNetworkRule',
            destinationIp: '192.0.2.53',
            destinationPort: '53',
            id: 'managed-azure-diagnostics-query-record',
            message: 'Allow UDP from 192.0.2.10:53607 to 192.0.2.53:53',
            policy: 'policy-1',
            protocol: 'UDP',
            raw: { Category: 'AZFWNetworkRule' },
            rule: 'rule-1',
            ruleCollection: 'collection-1',
            ruleCollectionGroup: 'group-1',
            searchableText:
              'azfwnetworkrule allow udp 192.0.2.10 53607 192.0.2.53 53 policy-1 group-1 collection-1 rule-1',
            sourceIp: '192.0.2.10',
            sourcePort: '53607',
            timestamp: '2026-07-12T14:30:00.000Z',
          },
        ],
        truncated: false,
      },
    })
  })

  await page.goto('/logs')
  const dataSource = page.getByRole('group', { name: 'Data source' })
  await expect(dataSource.getByRole('radio', { name: 'Live Event Hub' })).toBeDisabled()
  await expect(dataSource.getByRole('radio', { name: 'Log Analytics' })).toBeChecked()
  const settingsDrawer = await openSettings(page)
  await expect(page.getByRole('textbox', { name: 'Workspace ID*' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Connect to Azure' })).toHaveCount(0)
  const sourceSelect = page.getByRole('combobox', { name: 'Query source' })
  await expect(sourceSelect).toContainText('AzureDiagnostics')
  await expect(sourceSelect).toBeDisabled()
  const runQuery = page.getByRole('button', { name: 'Run query' })
  await expect(settingsDrawer.getByRole('button', { name: 'Run query' })).toHaveCount(0)
  await page.getByRole('spinbutton', { name: 'Query result limit' }).fill('2000')
  await settingsDrawer.getByRole('button', { name: 'Close' }).click()
  await page.locator('summary').filter({ hasText: 'Categories' }).click()
  await page.getByRole('checkbox', { name: 'Network rules', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Application rules', exact: true }).click()
  await page.keyboard.press('Escape')
  await runQuery.click()
  await expect(page.getByText('1 visible', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open Log Analytics settings' })).toHaveCount(0)
  const normalizedRow = page
    .getByRole('grid', { name: 'Firewall logs' })
    .getByRole('row')
    .filter({ hasText: '192.0.2.10' })
  await expect(normalizedRow).toBeVisible()
  await expect(normalizedRow.getByTitle('Network rules', { exact: true })).toHaveText(
    'Network rules',
  )
  await expect(normalizedRow).toContainText('Allow')
  await expect(normalizedRow).toContainText('UDP')
  await expect(normalizedRow).toContainText('53607')
  await expect(normalizedRow).toContainText('192.0.2.53')
  await expect(normalizedRow).toContainText('53')
  await expect(normalizedRow).toContainText('rule-1')

  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByRole('button', { name: 'Clear results' }).click()
  await page.getByRole('button', { name: EDIT_FILTERS_PATTERN }).click()
  await page.locator('summary').filter({ hasText: PRESET_RANGE_PATTERN }).click()
  await page.getByRole('textbox', { name: 'Start (UTC)', exact: true }).fill('2026-07-12T14:00')
  await page.getByRole('textbox', { name: 'End (UTC)', exact: true }).fill('2026-07-12T15:00')
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await runQuery.click()
  await expect(page.getByRole('status')).toHaveText('1 result')
  await expect(page.getByTestId('log-filter-panel')).toBeHidden()
  await expect(runQuery).toBeFocused()
  const mobileLog = page
    .getByTestId('mobile-log-list')
    .getByRole('button')
    .filter({ hasText: '192.0.2.53' })
  await expect(mobileLog).toContainText('192.0.2.53')
  await mobileLog.click()
  await expect(page.getByRole('dialog', { name: 'Log detail' })).toBeVisible()
  await expect(
    page.getByRole('dialog', { name: 'Log detail' }).getByText('rule-1', { exact: true }),
  ).toBeVisible()
})
