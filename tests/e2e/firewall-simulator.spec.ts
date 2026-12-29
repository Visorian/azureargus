import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

import { FIREWALL_SIMULATOR_EXAMPLE } from '../../app/utils/firewallSimulatorExample'
import type { FirewallJsonObject } from '../../shared/types/firewallSimulator'
import { mockTemporaryAzure } from './support/temporaryAzure'

const COPY_COMMAND_PATTERN = /^Copy command/u
const subscription = '11111111-1111-4111-8111-111111111111'
const policyScope = `/subscriptions/${subscription}/resourceGroups/example/providers/Microsoft.Network/firewallPolicies`

function resourceId(resource: FirewallJsonObject): string {
  if (typeof resource['id'] !== 'string') {
    throw new TypeError('Expected fixture resource ID')
  }
  return resource['id']
}

function fitsWithoutClipping(element: Element) {
  return element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight
}

async function expectVisiblePolicy(control: Locator, label: string) {
  const text = control.getByText(label, { exact: true })
  await control.scrollIntoViewIfNeeded()
  await expect(text).toBeInViewport({ ratio: 0.99 })
  expect(await text.evaluate(fitsWithoutClipping)).toBe(true)
  expect(await control.evaluate(fitsWithoutClipping)).toBe(true)
}

async function downloadSnapshot(page: Page) {
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download snapshot', exact: true }).click()
  const download = await downloadPromise
  const stream = await download.createReadStream()
  const buffers: Buffer[] = []
  for await (const chunk of stream) {
    const value: unknown = chunk
    if (!(value instanceof Uint8Array)) {
      throw new TypeError('Expected binary download content')
    }
    buffers.push(Buffer.from(value))
  }
  return {
    name: download.suggestedFilename(),
    mimeType: 'application/json',
    buffer: Buffer.concat(buffers),
  }
}

async function fillImportedConnection(page: Page) {
  const source = page.getByLabel('Source IPv4 address', { exact: true })
  const destination = page.getByLabel('Destination IPv4 address', { exact: true })
  await expect(source).toHaveValue('')
  await expect(destination).toHaveValue('')
  await source.fill('10.20.0.10')
  await destination.fill('10.30.0.4')
}

test('traces the selected child policy and clears stale decisions when the connection changes', async ({
  page,
}) => {
  await page.goto('/logs')
  const simulatorLink = page.getByRole('link', { name: 'Rule simulator', exact: true })
  await simulatorLink.click()
  await expect(simulatorLink).toHaveAttribute('aria-current', 'page')
  await page.getByRole('button', { name: 'Use example' }).click()
  await expect(page.getByLabel('Effective processing order')).toBeVisible()
  await page.getByLabel('Source IPv4 address', { exact: true }).fill('10.20.0.17')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  const result = page.getByRole('status')
  await expect(result.getByRole('heading', { name: 'Allow by configured rules' })).toBeVisible()
  await expect(result).toContainText('private-https / allow-private-service')
  await expect(result).toBeInViewport({ ratio: 0.99 })
  await expect(
    page
      .getByLabel('Network collections', { exact: true })
      .getByText('IP group workload-clients: 10.20.0.0/24', { exact: true }),
  ).toBeVisible()

  await page.getByLabel('Find a collection or rule', { exact: true }).fill('not-a-collection')
  await page.getByRole('button', { name: 'Inspect evaluation', exact: true }).click()
  await expect(page.getByLabel('Find a collection or rule', { exact: true })).toHaveValue('')
  await expect(page.locator('summary').filter({ hasText: 'private-https' })).toBeFocused()

  await page.getByLabel('Destination IPv4 address').fill('198.51.100.9')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(result.getByRole('heading', { name: 'Deny (default)', exact: true })).toBeVisible()
  await expect(result).toContainText('Application rules were not evaluated')
  await expect(page.locator('summary').filter({ hasText: 'public-https' })).toContainText('Skipped')
  await page.getByLabel('Application protocol', { exact: true }).click()
  await page.getByRole('option', { name: 'HTTPS', exact: true }).click()
  const host = page.getByLabel('Host / SNI', { exact: true })
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(host).toBeFocused()
  await expect(host).toHaveAttribute('aria-invalid', 'true')
  await expect(result).toHaveCount(0)
  await host.fill('api.example.com')
  await expect(host).not.toHaveAttribute('aria-invalid', 'true')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(result).toContainText('public-https / allow-example-subdomains')
  await expect(
    page
      .locator('details[data-collection-id]')
      .filter({ has: page.getByText('private-https', { exact: true }) }),
  ).toHaveJSProperty('open', false)

  await page.getByLabel('Host / SNI', { exact: true }).fill('github.com')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(result.getByRole('heading', { name: 'Indeterminate', exact: true })).toBeVisible()
  await expect(result).toContainText('built-in infrastructure collection')
  await result.getByRole('button', { name: 'Inspect evaluation', exact: true }).click()
  const afterCollections = page.locator('summary').filter({
    hasText: 'After collections: infrastructure and default deny',
  })
  await expect(afterCollections).toBeFocused()
  await expect(afterCollections.locator('..')).toHaveJSProperty('open', true)

  await page.getByLabel('Application protocol', { exact: true }).click()
  await page.getByRole('option', { name: 'None', exact: true }).click()
  await expect(page.getByLabel('Host / SNI', { exact: true })).toHaveCount(0)
  await page.getByLabel('Destination IPv4 address').fill('10.30.0.4')

  await page.getByLabel('Evaluate policy').click()
  await page.getByRole('option', { name: 'restricted-workload', exact: true }).click()
  await expect(result).toHaveCount(0)
  await expect(
    page.getByLabel('Effective processing order').getByText('private-https', { exact: true }),
  ).toHaveCount(0)
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(result.getByRole('heading', { name: 'Deny by configured rules' })).toBeVisible()
  const collectionSearch = page.getByLabel('Find a collection or rule', { exact: true })
  await collectionSearch.fill('saved collection filter')
  await page.getByLabel('Evaluate policy', { exact: true }).click()
  await page.getByRole('option', { name: 'workload', exact: true }).waitFor()
  await page.goBack()
  await expect(page.getByRole('option')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Logs & DNS', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(page.getByRole('heading', { name: 'Rule simulator', exact: true })).toHaveCount(0)
  await page.goForward()
  await expect(page.getByLabel('Source IPv4 address', { exact: true })).toHaveValue('10.20.0.17')
  await expect(page.getByLabel('Destination IPv4 address', { exact: true })).toHaveValue(
    '10.30.0.4',
  )
  await expect(page.getByLabel('Evaluate policy', { exact: true })).toContainText(
    'restricted-workload',
  )
  await expect(result.getByRole('heading', { name: 'Deny by configured rules' })).toBeVisible()
  await expect(collectionSearch).toHaveValue('saved collection filter')
  await page.getByRole('button', { name: 'Clear search', exact: true }).click()
  await page.getByRole('button', { name: 'Import another configuration', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Upload JSON files', exact: true })).toBeFocused()
  await page
    .getByLabel('Configuration text', { exact: true })
    .fill('unfinished configuration draft')
  await page.getByRole('button', { name: 'Hide import options', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Import another configuration', exact: true }),
  ).toBeFocused()
  const workspace = page.locator('.firewall-simulator')
  const savedScrollTop = await workspace.evaluate((element) => {
    element.scrollTop = 300
    return element.scrollTop
  })
  expect(savedScrollTop).toBeGreaterThan(0)
  await page.getByRole('link', { name: 'Logs & DNS', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Rule simulator', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: 'Rule simulator', exact: true }).click()
  await expect
    .poll(async () => await workspace.evaluate((element) => element.scrollTop))
    .toBe(savedScrollTop)
  await expect(page.getByLabel('Configuration text', { exact: true })).toBeHidden()
  await page.getByRole('button', { name: 'Import another configuration', exact: true }).click()
  await expect(page.getByLabel('Configuration text', { exact: true })).toHaveValue(
    'unfinished configuration draft',
  )
  await page.getByRole('button', { name: 'Hide import options', exact: true }).click()
  await page.getByLabel('Destination IPv4 address').fill('10.30.0.5')
  await expect(result).toHaveCount(0)
  await expect(
    page.getByText('Connection or policy changed. Simulate again to update the result.'),
  ).toBeVisible()
  await page.getByLabel('IP protocol', { exact: true }).click()
  await page.getByRole('option', { name: 'ICMP', exact: true }).click()
  const port = page.getByLabel('Destination port', { exact: true })
  await expect(port).toBeDisabled()
  await expect(port).toHaveValue('')
  await expect(
    page.getByText('Choose HTTP, HTTPS, or MSSQL to evaluate application hostname rules.'),
  ).toHaveCount(0)
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(result.getByRole('heading', { name: 'Deny (default)', exact: true })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('button', { name: 'Simulate connection' })).toBeVisible()
  expect(
    await page
      .locator('.firewall-simulator')
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true)
  const dimensions = await page.evaluate(() => ({
    page: document.scrollingElement?.scrollHeight,
    viewport: window.innerHeight,
  }))
  expect(dimensions.page, 'The app must scroll inside its shell').toBeLessThanOrEqual(
    dimensions.viewport,
  )
  await result.getByRole('button', { name: 'Inspect evaluation', exact: true }).click()
  await expect(afterCollections).toBeFocused()
  await expect(page.getByRole('banner')).toBeInViewport({ ratio: 0.99 })

  await page.getByLabel('IP protocol', { exact: true }).click()
  await page.getByRole('option', { name: 'TCP', exact: true }).click()
  await port.fill('65536')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(port).toBeFocused()
  await expect(port).toHaveAttribute('aria-invalid', 'true')
  await port.fill('443')
  const source = page.getByLabel('Source IPv4 address', { exact: true })
  await source.fill('10.20.0.0/24')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(source).toBeFocused()
  await expect(source).toHaveAttribute('aria-invalid', 'true')
  await expect(
    page.getByText('Ranges are not supported as connection inputs.', { exact: false }),
  ).toBeVisible()
})

test('retains the policy after invalid JSON and restores the selected policy from a download', async ({
  page,
}) => {
  await page.goto('/firewall-simulator')
  await page.getByRole('button', { name: 'Use example', exact: true }).click()
  await page.getByRole('button', { name: 'Import another configuration', exact: true }).click()
  await expect(page.getByLabel('Configuration text', { exact: true })).toHaveValue('')
  await page
    .getByLabel('Configuration text', { exact: true })
    .fill(JSON.stringify(FIREWALL_SIMULATOR_EXAMPLE))
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await expect(page.getByLabel('Effective processing order')).toBeVisible()
  await fillImportedConnection(page)
  await page.getByRole('button', { name: 'Import another configuration', exact: true }).click()
  await page.getByLabel('Configuration text', { exact: true }).fill('not JSON')
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await expect(page.getByLabel('Configuration text', { exact: true })).toHaveAttribute(
    'aria-invalid',
    'true',
  )
  await expect(page.getByText('Expected JSON', { exact: false })).toBeVisible()
  await expect(page.getByLabel('Effective processing order')).toContainText('private-https')

  const policy = page.getByLabel('Evaluate policy', { exact: true })
  await policy.click()
  await page.getByRole('option', { name: 'restricted-workload', exact: true }).click()
  const simulate = page.getByRole('button', { name: 'Simulate connection', exact: true })
  const denied = page.getByRole('heading', { name: 'Deny by configured rules', exact: true })
  await simulate.click()
  await expect(denied).toBeVisible()
  await expect(page.getByRole('status')).toContainText('deny-private-https / deny-private-service')

  const downloadedFile = await downloadSnapshot(page)
  await policy.click()
  await page.getByRole('option', { name: 'workload', exact: true }).click()
  await page.clock.setFixedTime(new Date('2026-11-12T10:00:00Z'))
  await page.getByLabel('Upload JSON files', { exact: true }).setInputFiles(downloadedFile)
  const fileReceipt = page.getByText('firewall-configuration.json', { exact: false })
  await expect(fileReceipt).toBeVisible()
  const firstReceipt = (await fileReceipt.textContent()) ?? ''
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(policy).toContainText('restricted-workload')
  await fillImportedConnection(page)
  await simulate.click()
  await expect(denied).toBeVisible()
  await expect(page.getByRole('status')).toContainText('deny-private-https / deny-private-service')

  await page.getByRole('button', { name: 'Import another configuration', exact: true }).click()
  await page.clock.setFixedTime(new Date('2026-11-12T10:01:00Z'))
  await page.getByLabel('Upload JSON files', { exact: true }).setInputFiles(downloadedFile)
  await expect(fileReceipt).not.toHaveText(firstReceipt)
  await expect(page.getByRole('status')).toHaveCount(0)
  await fillImportedConnection(page)
})

test('requires a choice for multiple policies and distinguishes duplicate policy names', async ({
  page,
}) => {
  await page.goto('/firewall-simulator')
  const policy = page.getByLabel('Evaluate policy', { exact: true })
  const simulate = page.getByRole('button', { name: 'Simulate connection', exact: true })
  await page.getByLabel('Upload JSON files', { exact: true }).setInputFiles(
    FIREWALL_SIMULATOR_EXAMPLE.resources.map((resource, index) => ({
      name: `resource-${index}.json`,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(resource)),
    })),
  )
  await expect(page.getByText('resource-0.json', { exact: false })).toBeVisible()
  await expect(policy).toHaveText('Select a policy')
  await expect(simulate).toHaveCount(0)
  await expect(page.getByLabel('Effective processing order')).toHaveCount(0)
  await policy.click()
  await page.getByRole('option', { name: 'workload', exact: true }).click()
  await expect(page.getByLabel('Effective processing order')).toContainText('private-https')
  await expect(page.getByRole('status')).toHaveCount(0)
  await fillImportedConnection(page)
  await simulate.click()
  await expect(page.getByRole('status')).toContainText('private-https / allow-private-service')

  await page.getByRole('button', { name: 'Import another configuration', exact: true }).click()
  const original = JSON.stringify({ resources: FIREWALL_SIMULATOR_EXAMPLE.resources })
  const longGroup = 'rg-platform-connectivity-westeurope-production-shared-network-0001'
  const anotherGroup = original.replaceAll(
    '/resourceGroups/example/',
    `/resourceGroups/${longGroup}/`,
  )
  const secondSubscription = '11111111-1111-4111-8111-111111111112'
  const anotherSubscription = original
    .replaceAll(subscription, secondSubscription)
    .replace('"private-https"', '"second-private-https"')
  await page
    .getByLabel('Configuration text', { exact: true })
    .fill(`[${original},${anotherGroup},${anotherSubscription}]`)
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await expect(policy).toHaveText('Select a policy')
  await expect(page.getByRole('status')).toHaveCount(0)
  await page.setViewportSize({ width: 320, height: 720 })
  await policy.click()
  const duplicatePolicies = page.getByRole('option').filter({ hasText: 'workload' })
  await expect(duplicatePolicies.filter({ hasText: 'example,' })).toHaveCount(4)
  await expect(duplicatePolicies.filter({ hasText: longGroup })).toHaveCount(2)
  const firstLabel = `workload (example, ${subscription})`
  await expectVisiblePolicy(page.getByRole('option', { name: firstLabel, exact: true }), firstLabel)
  const label = `workload (example, ${secondSubscription})`
  const option = page.getByRole('option', { name: label, exact: true })
  await expectVisiblePolicy(option, label)
  await option.click()
  await expectVisiblePolicy(policy, label)
  await policy.press('Enter')
  await expect(option).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Escape')
  await page.locator('summary').filter({ hasText: 'Policy resource ID' }).press('Enter')
  const secondScope = policyScope.replace(subscription, secondSubscription)
  await expect(page.getByText(`${secondScope}/workload`, { exact: true })).toBeVisible()
  await fillImportedConnection(page)
  await simulate.click()
  const result = page.getByRole('status')
  await expect(result).toContainText('second-private-https / allow-private-service')
  await result.locator('summary').filter({ hasText: label }).press('Enter')
  await expect(result.getByText(`${secondScope}/workload`, { exact: true })).toBeVisible()
  await result.getByRole('button', { name: 'Inspect evaluation' }).click()
  await expect(page.locator('summary').filter({ hasText: 'second-private-https' })).toBeFocused()
  const downloadedFile = await downloadSnapshot(page)

  await page.setViewportSize({ width: 1280, height: 800 })
  await policy.click()
  await page
    .getByRole('option', { name: `workload (${longGroup}, ${subscription})`, exact: true })
    .click()
  expect(await policy.evaluate(fitsWithoutClipping)).toBe(true)
  await page.getByRole('button', { name: 'Import another configuration', exact: true }).click()
  await page.getByLabel('Upload JSON files', { exact: true }).setInputFiles(downloadedFile)
  await expect(policy).toHaveText(label)
  await expect(page.getByText(`${secondScope}/workload`, { exact: true })).toBeVisible()
})

test('explains incomplete imports and lets users review the configuration', async ({ page }) => {
  await page.goto('/firewall-simulator')
  await page.getByLabel('Configuration text', { exact: true }).fill(
    JSON.stringify({
      ...FIREWALL_SIMULATOR_EXAMPLE,
      resources: FIREWALL_SIMULATOR_EXAMPLE.resources.filter(
        (resource) => resource['type'] !== 'Microsoft.Network/ipGroups',
      ),
    }),
  )
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  const missingGroups = page.getByRole('region', {
    name: 'Configuration is incomplete',
    exact: true,
  })
  await expect(missingGroups).toContainText('workload-clients')
  await expect(missingGroups).toContainText('private-services')
  await fillImportedConnection(page)
  await page.getByRole('button', { name: 'Simulate connection', exact: true }).click()
  const unresolvedResult = page.getByRole('status')
  await expect(unresolvedResult).toContainText('private-https / allow-private-service')
  await expect(unresolvedResult).toContainText('workload-clients')
  await expect(unresolvedResult.getByRole('button', { name: 'Inspect evaluation' })).toBeVisible()
  await unresolvedResult.getByRole('button', { name: 'Inspect evaluation' }).click()
  await expect(page.locator('summary').filter({ hasText: 'private-https' })).toContainText(
    'Unresolved',
  )
  await page.setViewportSize({ width: 390, height: 844 })
  const scroller = await page.locator('.firewall-simulator').evaluate((element) => ({
    contentWidth: element.scrollWidth,
    visibleWidth: element.clientWidth,
  }))
  expect(
    scroller.contentWidth,
    'Expanded missing-group details must fit the simulator',
  ).toBeLessThanOrEqual(scroller.visibleWidth)
  await unresolvedResult.getByRole('button', { name: 'Review configuration' }).click()
  await expect(page.getByRole('button', { name: 'Upload JSON files', exact: true })).toBeFocused()

  await page.getByLabel('Configuration text', { exact: true }).fill(
    JSON.stringify({
      id: `${policyScope}/p1`,
      name: 'p1',
      type: 'Microsoft.Network/firewallPolicies',
      properties: {},
    }),
  )
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  const incomplete = page.getByRole('region', { name: 'Configuration is incomplete', exact: true })
  await expect(incomplete).toBeVisible()
  await expect(incomplete).toContainText('Collection groups for p1 are incomplete.')
  await fillImportedConnection(page)
  await page.getByRole('button', { name: 'Simulate connection', exact: true }).click()
  const result = page.getByRole('status')
  await expect(result.getByRole('heading', { name: 'Indeterminate', exact: true })).toBeVisible()
  await expect(result).toContainText(
    'The incomplete configuration above prevents a conclusive result.',
  )
  await result.getByRole('button', { name: 'Review configuration', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Upload JSON files', exact: true })).toBeFocused()
})

test('loads a live policy chain through Azure sign-in and resolves IP groups in the rendered trace', async ({
  page,
}) => {
  await mockTemporaryAzure(page)
  const resources = new Map(
    FIREWALL_SIMULATOR_EXAMPLE.resources.map((resource) => [
      resourceId(resource).toLowerCase(),
      resource,
    ]),
  )
  const readPaths: string[] = []
  await page.route('https://management.azure.com/**', async (route) => {
    const request = route.request()
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'GET, OPTIONS',
    }
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers })
      return
    }
    expect(request.method()).toBe('GET')
    expect(request.headers()['authorization']).toBe('Bearer temporary-management-token')
    const path = new URL(request.url()).pathname.toLowerCase()
    readPaths.push(path)
    if (path.endsWith('/rulecollectiongroups')) {
      const groups = [...resources.values()].filter((resource) =>
        resourceId(resource).toLowerCase().startsWith(`${path}/`),
      )
      await route.fulfill({ headers, json: { value: groups } })
      return
    }
    const resource = resources.get(path)
    expect(resource).toBeDefined()
    await route.fulfill({ headers, json: resource })
  })
  await page.goto('/firewall-simulator')
  await page.getByRole('radio', { name: 'Live Azure', exact: true }).check()
  await page.getByRole('button', { name: 'Connect to Azure', exact: true }).click()
  await expect(page.getByText('temporary@example.com', { exact: true })).toBeVisible()
  await page
    .getByLabel('Policy or firewall resource IDs', { exact: true })
    .fill(`${policyScope}/workload`)
  await page.getByRole('button', { name: 'Read Azure configuration', exact: true }).click()
  await expect(page.getByLabel('Effective processing order')).toContainText('block-ssh')
  await fillImportedConnection(page)
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(page.getByRole('status')).toContainText('private-https / allow-private-service')
  expect(readPaths).toContain(`${policyScope}/organization`.toLowerCase())
  expect(readPaths.filter((path) => path.includes('/ipgroups/'))).toHaveLength(2)
})

test('cancelling an Azure read restores focus to the read action', async ({ page }) => {
  await mockTemporaryAzure(page)
  const pendingRead = Promise.withResolvers<undefined>()
  await page.route('https://management.azure.com/**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': 'authorization, content-type',
          'access-control-allow-methods': 'GET, OPTIONS',
        },
      })
      return
    }
    await pendingRead.promise
    await route.abort()
  })
  await page.goto('/firewall-simulator')
  await page.getByRole('radio', { name: 'Live Azure', exact: true }).check()
  await page.getByRole('button', { name: 'Connect to Azure', exact: true }).click()
  await expect(page.getByText('temporary@example.com', { exact: true })).toBeVisible()
  await page
    .getByLabel('Policy or firewall resource IDs', { exact: true })
    .fill(`${policyScope}/workload`)
  const read = page.getByRole('button', { name: 'Read Azure configuration', exact: true })
  await expect(read).toBeEnabled()
  await read.focus()
  await page.keyboard.press('Enter')
  try {
    await expect(read).toHaveAttribute('aria-busy', 'true')
    await expect(read).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(read).toHaveAttribute('aria-busy', 'true')
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(read).toBeFocused()
    await expect(read).toBeEnabled()
    await expect(
      page.getByText('Reading policies, rule collections and IP groups…', { exact: true }),
    ).toHaveCount(0)
  } finally {
    pendingRead.resolve(undefined)
  }
})

test('configures and copies readable Cloud Shell commands from an accessible modal', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/logs')
  await page.getByRole('link', { name: 'Rule simulator', exact: true }).click()
  const trigger = page.getByRole('button', { name: 'Get export command', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Export Azure Firewall configuration' })
  await expect(dialog).toBeVisible()
  const environment = dialog.getByLabel('Cloud Shell environment', { exact: true })
  await expect(environment).toContainText('Azure CLI in Bash')
  const command = dialog.getByLabel('Export command', { exact: true })
  const copy = dialog.getByRole('button', { name: COPY_COMMAND_PATTERN })
  await expect(copy).toBeDisabled()
  await expect(command).toHaveCount(0)
  const firewall = dialog.getByLabel('Firewall name', { exact: true })
  const policy = dialog.getByLabel('Policy name', { exact: true })
  const byFirewall = dialog.getByRole('radio', { name: 'Firewall', exact: true })
  const byPolicy = dialog.getByRole('radio', { name: 'Policy', exact: true })
  const both = dialog.getByRole('radio', { name: 'Both', exact: true })
  await expect(byPolicy).toBeVisible()
  await expect(byFirewall).toBeChecked()
  await expect(policy).not.toBeVisible()
  await firewall.fill('hub-firewall')
  await expect(copy).toBeEnabled()
  const inline = await command.inputValue()
  expect(inline).toContain('hub-firewall')
  expect(inline).not.toContain('https://')
  await dialog.getByRole('radio', { name: 'Download helper', exact: true }).check()
  expect(await command.inputValue()).toContain('https://raw.githubusercontent.com/')
  expect(await command.inputValue()).toContain("--firewall 'hub-firewall'")
  expect(await command.inputValue()).not.toContain('--policy')
  await dialog.getByRole('radio', { name: 'Self-contained', exact: true }).check()
  await expect(command).toHaveValue(inline)
  await byPolicy.check()
  await expect(firewall).not.toBeVisible()
  await expect(copy).toBeDisabled()
  await policy.fill('workload-policy')
  await expect(copy).toBeEnabled()
  const policyOnly = await command.inputValue()
  expect(policyOnly).toContain('workload-policy')
  expect(policyOnly).not.toContain('hub-firewall')
  expect(policyOnly).not.toContain('Microsoft.Network/azureFirewalls')
  await dialog.getByRole('radio', { name: 'Download helper', exact: true }).check()
  expect(await command.inputValue()).toContain("--policy 'workload-policy'")
  expect(await command.inputValue()).not.toContain('--firewall')
  await dialog.getByRole('radio', { name: 'Self-contained', exact: true }).check()
  await dialog.getByLabel('Subscription', { exact: true }).fill('demo')
  await dialog.getByLabel('Resource group', { exact: true }).fill('network')
  await policy.fill('*')
  await expect(copy).toBeDisabled()
  await byFirewall.check()
  await expect(copy).toBeEnabled()
  expect(await command.inputValue()).toContain('network')
  await both.check()
  await policy.fill('workload-policy')
  await dialog.getByRole('radio', { name: 'Text to paste', exact: true }).check()
  const bash = await command.inputValue()
  expect(bash).toContain('hub-firewall')
  expect(bash).toContain('workload-policy')
  await environment.click()
  await page.getByRole('option', { name: 'Azure PowerShell', exact: true }).click()
  const powershell = await command.inputValue()
  await environment.click()
  await page.getByRole('option', { name: 'Azure CLI in PowerShell', exact: true }).click()
  const generated = await command.inputValue()
  expect(new Set([bash, powershell, generated]).size).toBe(3)
  expect([bash, powershell, generated].join('')).not.toContain('https://')
  await expect
    .poll(
      async () => await command.evaluate((element) => element.scrollHeight - element.clientHeight),
    )
    .toBeLessThanOrEqual(1)
  await dialog.getByRole('button', { name: COPY_COMMAND_PATTERN }).click()
  await expect(copy).toHaveText('Copied')
  await expect(dialog.getByRole('status').filter({ hasText: 'Copied to clipboard' })).toHaveText(
    'Copied to clipboard',
  )
  await expect(copy).toBeEnabled()
  expect(await page.evaluate(async () => await navigator.clipboard.readText())).toBe(generated)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(copy).toBeVisible()
  await expect(copy).toBeInViewport()
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await expect
    .poll(
      async () => await command.evaluate((element) => element.scrollHeight - element.clientHeight),
    )
    .toBeLessThanOrEqual(1)
  await dialog.getByRole('radio', { name: 'JSON file to upload', exact: true }).check()
  await command.click()
  await expect(
    dialog.getByRole('heading', { name: 'Export Azure Firewall configuration', exact: true }),
  ).toBeInViewport({ ratio: 1 })
  const rejectClipboard = await page.evaluateHandle(() => {
    const pending = Promise.withResolvers<undefined>()
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: async () => {
        await pending.promise
      },
    })
    return () => {
      pending.reject(new DOMException('Clipboard denied', 'NotAllowedError'))
    }
  })
  try {
    await copy.focus()
    await page.keyboard.press('Enter')
    await expect(copy).toHaveAttribute('aria-busy', 'true')
    await expect(copy).toBeFocused()
    await rejectClipboard.evaluate((reject) => {
      reject()
    })
    const manualCopy = dialog.getByRole('alert').filter({ hasText: 'Copy the command manually' })
    await expect(manualCopy).toBeVisible()
    const selectCommand = manualCopy.getByRole('button', { name: 'Select command', exact: true })
    await expect(selectCommand).toBeInViewport()
    await expect(copy).toBeFocused()
    await expect(copy).toHaveText('Copy command')
    await expect(
      page.getByText('Copy failed. Select the text and copy it manually.', { exact: true }),
    ).toHaveCount(0)
    await selectCommand.click()
    await expect(command).toBeFocused()
    expect(
      await command.evaluate(
        (element) =>
          element instanceof HTMLTextAreaElement &&
          element.selectionStart === 0 &&
          element.selectionEnd === element.value.length,
      ),
    ).toBe(true)
  } finally {
    await rejectClipboard.dispose()
  }
  await firewall.fill('')
  await expect(copy).toBeDisabled()
  await byPolicy.check()
  await expect(copy).toBeEnabled()
  await policy.fill('*')
  await expect(copy).toBeDisabled()
  await expect(
    dialog.getByText('Enter an exact name. Wildcards are not supported.', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(command).toHaveCount(0)
  await expect(policy).toHaveAttribute('aria-invalid', 'true')
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(dialog).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('link', { name: 'Logs & DNS', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(dialog).not.toBeVisible()
  await page.goForward()
  await expect(page.getByRole('heading', { name: 'Rule simulator', exact: true })).toBeVisible()
  await expect(dialog).not.toBeVisible()
  await trigger.click()
  await expect(policy).toHaveValue('*')
  await page.keyboard.press('Escape')
})
