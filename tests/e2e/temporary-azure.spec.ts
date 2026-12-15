import { expect, test } from '@playwright/test'

import { FIREWALL_SIMULATOR_EXAMPLE } from '../../app/utils/firewallSimulatorExample'
import { openSettings } from './support/logsWorkspace'
import {
  mockTemporaryAzure,
  temporaryAzureTokens,
  temporaryAzureWorkspaceId,
} from './support/temporaryAzure'

const readinessSummary = /Dedicated tables 7\/7 available/u
const temporaryFirewallRow = /Network rules.*10\.0\.0\.4.*10\.0\.0\.53/u
const removedDelegatedRoutes = [
  { method: 'GET', path: '/api/log-analytics/delegated-access' },
  { method: 'POST', path: '/api/log-analytics/delegated-query' },
  { method: 'POST', path: '/api/log-analytics/delegated-dns/readiness' },
  { method: 'POST', path: '/api/log-analytics/delegated-dns/list' },
  { method: 'POST', path: '/api/log-analytics/delegated-dns/detail' },
] as const

for (const route of removedDelegatedRoutes) {
  test(`removed delegated Log Analytics route ${route.method} ${route.path} returns 404`, async ({
    request,
  }) => {
    const response = await request.fetch(route.path, { method: route.method })
    expect(response.status(), route.path).toBe(404)
  })
}

test('temporary Azure flows stay browser-direct', async ({ page }) => {
  const traffic = await mockTemporaryAzure(page)

  await page.goto('/logs')
  await page.getByRole('radio', { name: 'Log Analytics' }).click()
  let settingsDrawer = await openSettings(page)
  await settingsDrawer.getByRole('button', { name: 'Connect to Azure' }).click()

  await expect(settingsDrawer.getByText('Connected as temporary@example.com.')).toBeVisible({
    timeout: 15_000,
  })
  await expect(
    settingsDrawer.getByText('Log Analytics access available for selected directory.'),
  ).toBeVisible()
  await expect(settingsDrawer.getByText(temporaryAzureWorkspaceId, { exact: true })).toBeVisible()
  await expect(settingsDrawer.getByText(readinessSummary)).toBeVisible()

  await settingsDrawer.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Run query' }).click()
  await expect(page.getByText('1 visible', { exact: true })).toBeVisible()
  await expect(page.getByRole('row', { name: temporaryFirewallRow })).toBeVisible()

  await page.getByRole('radio', { name: 'DNS troubleshooting' }).click()
  settingsDrawer = await openSettings(page)
  await settingsDrawer.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Run query' }).click()
  const detailButton = page
    .getByTestId('dns-entry-scroll')
    .getByRole('row')
    .filter({ hasText: 'example.com.' })
  await expect(detailButton).toBeVisible()
  await detailButton.click()
  const detailDialog = page.getByRole('dialog', { name: 'DNS resolution detail' })
  await expect(detailDialog).toBeVisible()
  await expect(detailDialog.getByText('NOERROR — No protocol error', { exact: true })).toBeVisible()

  const managementRequests = traffic.azureRequests.filter(
    (request) => request.origin === 'https://management.azure.com',
  )
  const logAnalyticsRequests = traffic.azureRequests.filter(
    (request) => request.origin === 'https://api.loganalytics.azure.com',
  )
  expect(managementRequests.map((request) => request.pathname)).toEqual(
    expect.arrayContaining([
      '/tenants',
      '/subscriptions',
      '/providers/Microsoft.ResourceGraph/resources',
    ]),
  )
  expect(managementRequests.length).toBeGreaterThanOrEqual(5)
  expect(
    managementRequests.every(
      (request) => request.authorization === `Bearer ${temporaryAzureTokens.management}`,
    ),
  ).toBe(true)
  expect(new Set(logAnalyticsRequests.map((request) => request.pathname))).toEqual(
    new Set([`/v1/workspaces/${temporaryAzureWorkspaceId}/query`]),
  )
  expect(
    logAnalyticsRequests.every(
      (request) => request.authorization === `Bearer ${temporaryAzureTokens.logAnalytics}`,
    ),
  ).toBe(true)
  const iconRequests = traffic.externalRequests
    .filter((request) => request.origin === 'https://api.iconify.design')
    .map((request) => request.pathname)
  expect(
    new Set(traffic.externalRequests.map((request) => request.origin)),
    `Unexpected icon requests: ${iconRequests.join(', ')}`,
  ).toEqual(
    new Set([
      'https://api.loganalytics.azure.com',
      'https://login.microsoftonline.com',
      'https://management.azure.com',
    ]),
  )
  expect(
    traffic.sameOriginRequests.filter((request) =>
      request.pathname.startsWith('/api/log-analytics/'),
    ),
  ).toEqual([])
  expect(traffic.sameOriginRequests.every((request) => request.authorization === null)).toBe(true)
})

test('keeps Azure account, directory and workspace consistent across simulator and Logs', async ({
  page,
}) => {
  const { account, azureRequests } = await mockTemporaryAzure(page)
  const firstAccount = { ...account }
  await page.goto('/firewall-simulator')
  await page.getByRole('radio', { name: 'Live Azure' }).check()
  await page.getByRole('button', { name: 'Connect to Azure' }).click()
  await expect(page.getByText(account.username, { exact: true })).toBeVisible()

  const openLogAnalytics = async () => {
    await page.getByRole('link', { name: 'Logs & DNS' }).click()
    await page.getByRole('radio', { name: 'Log Analytics' }).click()
    const drawer = await openSettings(page)
    await expect(drawer.getByText(account.tenantId, { exact: true })).toBeVisible()
    await expect(drawer.getByText(account.workspaceId, { exact: true })).toBeVisible()
    await expect(drawer.getByText(`Connected as ${account.username}.`)).toBeVisible()
    await expect(drawer.getByText(readinessSummary)).toBeVisible()
    return drawer
  }

  let drawer = await openLogAnalytics()
  await drawer.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('link', { name: 'Rule simulator' }).click()
  await expect(page.getByText(firstAccount.username, { exact: true })).toBeVisible()
  await expect(page.getByLabel('Tenant ID', { exact: true })).toHaveValue(firstAccount.tenantId)
  account.username = 'another@example.com'
  account.tenantId = '66666666-6666-4666-8666-666666666666'
  account.workspaceId = '77777777-7777-4777-8777-777777777777'
  await page.getByRole('button', { name: 'Switch Azure account' }).click()
  await expect(page.getByText(account.username, { exact: true })).toBeVisible()
  await expect(page.getByLabel('Tenant ID', { exact: true })).toHaveValue(account.tenantId)

  drawer = await openLogAnalytics()
  await expect(drawer.getByText(firstAccount.tenantId, { exact: true })).toHaveCount(0)
  await expect(drawer.getByText(firstAccount.workspaceId, { exact: true })).toHaveCount(0)
  await drawer.getByRole('button', { name: 'Disconnect' }).click()
  await expect(drawer.getByText(account.tenantId, { exact: true })).toHaveCount(0)
  await expect(drawer.getByText(account.workspaceId, { exact: true })).toHaveCount(0)
  await drawer.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('link', { name: 'Rule simulator' }).click()
  await expect(page.getByRole('button', { name: 'Connect to Azure' })).toBeVisible()
  await expect(page.getByLabel('Tenant ID', { exact: true })).toHaveValue('')
  await expect(page.getByText(account.username, { exact: true })).toHaveCount(0)
  expect(azureRequests.filter((request) => request.pathname === '/tenants')).toHaveLength(4)
})

test('retries failed discovery with the account connected in the simulator', async ({ page }) => {
  const { account } = await mockTemporaryAzure(page)
  await page.route(
    'https://management.azure.com/tenants?**',
    async (route) => {
      await route.fulfill({
        status: 503,
        headers: { 'access-control-allow-origin': '*' },
        json: {},
      })
    },
    { times: 1 },
  )
  await page.goto('/firewall-simulator')
  await page.getByRole('radio', { name: 'Live Azure' }).check()
  await page.getByRole('button', { name: 'Connect to Azure' }).click()
  await expect(page.getByText(account.username, { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Logs & DNS' }).click()
  await page.getByRole('radio', { name: 'Log Analytics' }).click()
  const drawer = await openSettings(page)
  await drawer.getByRole('button', { name: 'Try again' }).click()
  await expect(drawer.getByText(account.workspaceId, { exact: true })).toBeVisible()
  await expect(drawer.getByText(`Connected as ${account.username}.`)).toBeVisible()
  await expect(drawer.getByText(readinessSummary)).toBeVisible()
})

test('signing in from Logs initializes a fresh simulator session until page exit', async ({
  page,
}) => {
  const { account } = await mockTemporaryAzure(page)
  await page.goto('/logs')
  await page.getByRole('radio', { name: 'Log Analytics' }).click()
  const drawer = await openSettings(page)
  await drawer.getByRole('button', { name: 'Connect to Azure' }).click()
  await expect(drawer.getByText(account.workspaceId, { exact: true })).toBeVisible()
  await drawer.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('link', { name: 'Rule simulator' }).click()
  await page.getByRole('radio', { name: 'Live Azure' }).check()
  await expect(page.getByText(account.username, { exact: true })).toBeVisible()
  await expect(page.getByLabel('Tenant ID', { exact: true })).toHaveValue(account.tenantId)
  await page.reload()
  await page.getByRole('radio', { name: 'Live Azure' }).check()
  await expect(page.getByRole('button', { name: 'Connect to Azure' })).toBeVisible()
  await expect(page.getByLabel('Tenant ID', { exact: true })).toHaveValue('')
})

test('offline simulator imports start no Azure discovery', async ({ page }) => {
  const traffic = await mockTemporaryAzure(page)
  await page.goto('/firewall-simulator')
  await page
    .getByLabel('Configuration text', { exact: true })
    .fill(JSON.stringify(FIREWALL_SIMULATOR_EXAMPLE))
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await expect(page.getByLabel('Effective processing order')).toBeVisible()
  expect(traffic.azureRequests).toEqual([])
  expect(
    traffic.externalRequests.filter(
      (request) => request.origin === 'https://login.microsoftonline.com',
    ),
  ).toEqual([])
})
