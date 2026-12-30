import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

import { FIREWALL_ANALYZER_EXAMPLE } from '../../app/utils/firewallAnalyzerExample'
import type { FirewallJsonObject } from '../../shared/types/firewallAnalyzer'
import { mockTemporaryAzure } from './support/temporaryAzure'

const COPY_COMMAND_PATTERN = /^Copy command/u
const EXAMPLE_ENDPOINTS = /workload-clients.*private-services/u
const NEEDS_REVIEW = /Needs review/u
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

async function expectRetainedConnection(page: Page) {
  await expect(page.getByLabel('Source IPv4 address', { exact: true })).toHaveValue('10.20.0.10')
  await expect(page.getByLabel('Destination IPv4 address', { exact: true })).toHaveValue(
    '10.30.0.4',
  )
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
  const analyzerLink = page.getByRole('link', { name: 'Rule analyzer', exact: true })
  await analyzerLink.click()
  await expect(analyzerLink).toHaveAttribute('aria-current', 'page')
  await page.getByRole('button', { name: 'Use example' }).click()
  await expect(page.getByLabel('Effective processing order')).toBeVisible()
  await page.getByLabel('Source IPv4 address', { exact: true }).fill('10.20.0.17')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  const result = page.getByRole('status')
  await expect(result.getByRole('heading', { name: 'Allow by configured rules' })).toBeVisible()
  await expect(result).toContainText('private-https / allow-private-service')
  await expect(result).toBeInViewport({ ratio: 0.99 })
  const network = page.getByLabel('Network collections', { exact: true })
  await expect(network.getByText('workload-clients', { exact: true })).toBeVisible()
  await expect(network.getByText('10.20.0.0/24', { exact: true })).toBeVisible()

  await page.getByLabel('Find a collection or rule', { exact: true }).fill('not-a-collection')
  await page.getByRole('button', { name: 'Inspect evaluation', exact: true }).click()
  await expect(page.getByLabel('Find a collection or rule', { exact: true })).toHaveValue('')
  await expect(page.getByRole('listitem', { name: 'allow-private-service' })).toBeFocused()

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
  await expect(page.getByRole('listitem', { name: 'allow-example-subdomains' })).toContainText(
    'api.example.com',
  )
  await expect(
    page
      .locator('details[data-collection-id]')
      .filter({ has: page.getByText('private-https', { exact: true }) }),
  ).toHaveJSProperty('open', false)

  await page.getByLabel('Host / SNI', { exact: true }).fill('github.com')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(
    result.getByRole('heading', { name: 'No configured rule matched', exact: true }),
  ).toBeVisible()
  await expect(result).toContainText('indeterminate')
  await expect(result).toContainText('built-in infrastructure collection')
  await result.getByRole('button', { name: 'Inspect evaluation', exact: true }).click()
  const afterCollections = page.locator('summary').filter({
    hasText: 'After collections: infrastructure and default deny',
  })
  await expect(afterCollections).toBeFocused()
  await expect(afterCollections.locator('..')).toHaveJSProperty('open', true)

  await page.getByLabel('Application protocol', { exact: true }).click()
  await page.getByRole('option', { name: 'None (network rules only)', exact: true }).click()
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
  await expect(page.getByRole('heading', { name: 'Rule analyzer', exact: true })).toHaveCount(0)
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
  const workspace = page.locator('.firewall-analyzer')
  const savedScrollTop = await workspace.evaluate((element) => {
    element.scrollTop = 300
    return element.scrollTop
  })
  expect(savedScrollTop).toBeGreaterThan(0)
  await page.getByRole('link', { name: 'Logs & DNS', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Rule analyzer', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: 'Rule analyzer', exact: true }).click()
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
  await expect(page.getByText('Inputs changed · Run again')).toBeVisible()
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
      .locator('.firewall-analyzer')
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
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example', exact: true }).click()
  await page.getByRole('button', { name: 'Import another configuration', exact: true }).click()
  await expect(page.getByLabel('Configuration text', { exact: true })).toHaveValue('')
  await page
    .getByLabel('Configuration text', { exact: true })
    .fill(JSON.stringify(FIREWALL_ANALYZER_EXAMPLE))
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await expect(page.getByLabel('Effective processing order')).toBeVisible()
  await expectRetainedConnection(page)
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
  await expectRetainedConnection(page)
  await simulate.click()
  await expect(denied).toBeVisible()
  await expect(page.getByRole('status')).toContainText('deny-private-https / deny-private-service')

  await page.getByRole('button', { name: 'Import another configuration', exact: true }).click()
  await page.clock.setFixedTime(new Date('2026-11-12T10:01:00Z'))
  await page.getByLabel('Upload JSON files', { exact: true }).setInputFiles(downloadedFile)
  await expect(fileReceipt).not.toHaveText(firstReceipt)
  await expect(page.getByRole('status')).toHaveCount(0)
  await expectRetainedConnection(page)
})

test('identifies the failed file in a batch and keeps the previous configuration active', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  const upload = page.getByLabel('Upload JSON files', { exact: true })
  const broken = {
    name: 'broken-policy.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"name":'),
  }
  await upload.setInputFiles(broken)
  const error = page.getByRole('alert')
  await expect(error).toContainText('broken-policy.json')
  await expect(error).not.toContainText('previous configuration')
  await page.getByRole('button', { name: 'Use example' }).click()
  await page.getByRole('button', { name: 'Import another configuration' }).click()
  const valid = {
    name: 'good.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(FIREWALL_ANALYZER_EXAMPLE)),
  }
  await upload.setInputFiles([valid, broken])
  await expect(error).toContainText('broken-policy.json')
  await expect(error).toContainText('Incomplete JSON')
  await expect(error).not.toContainText('good.json')
  await expect(error).toContainText('The previous configuration is still active.')
  await expect(page.getByLabel('Effective processing order')).toContainText('private-https')
  await upload.setInputFiles(valid)
  await expect(page.getByText('good.json', { exact: false })).toBeVisible()
  await expect(error).toHaveCount(0)
})

test('requires a choice for multiple policies and distinguishes duplicate policy names', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  const policy = page.getByLabel('Evaluate policy', { exact: true })
  const simulate = page.getByRole('button', { name: 'Simulate connection', exact: true })
  await page.getByLabel('Upload JSON files', { exact: true }).setInputFiles(
    FIREWALL_ANALYZER_EXAMPLE.resources.map((resource, index) => ({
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
  const original = JSON.stringify({ resources: FIREWALL_ANALYZER_EXAMPLE.resources })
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
  await expect(policy).toContainText('workload (example,')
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
  await page.getByRole('button', { name: 'Policy resource ID', exact: true }).press('Enter')
  const secondScope = policyScope.replace(subscription, secondSubscription)
  await expect(page.getByText(`${secondScope}/workload`, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expectRetainedConnection(page)
  await simulate.click()
  const result = page.getByRole('status')
  await expect(result).toContainText('second-private-https / allow-private-service')
  await result.locator('summary').filter({ hasText: label }).press('Enter')
  await expect(result.getByText(`${secondScope}/workload`, { exact: true })).toBeVisible()
  await result.getByRole('button', { name: 'Inspect evaluation' }).click()
  await expect(page.getByRole('listitem', { name: 'allow-private-service' })).toBeFocused()
  const downloadedFile = await downloadSnapshot(page)

  await page.setViewportSize({ width: 1280, height: 800 })
  await policy.click()
  await page.getByRole('option', { name: `workload (${longGroup})`, exact: true }).click()
  expect(await policy.evaluate(fitsWithoutClipping)).toBe(true)
  await page.getByRole('button', { name: 'Import another configuration', exact: true }).click()
  await page.getByLabel('Upload JSON files', { exact: true }).setInputFiles(downloadedFile)
  await expect(policy).toHaveText(label)
  await page.getByRole('button', { name: 'Policy resource ID', exact: true }).click()
  await expect(page.getByText(`${secondScope}/workload`, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
})

test('explains incomplete imports and lets users review the configuration', async ({ page }) => {
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(
    JSON.stringify({
      ...FIREWALL_ANALYZER_EXAMPLE,
      resources: FIREWALL_ANALYZER_EXAMPLE.resources.filter(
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
  const scroller = await page.locator('.firewall-analyzer').evaluate((element) => ({
    contentWidth: element.scrollWidth,
    visibleWidth: element.clientWidth,
  }))
  expect(
    scroller.contentWidth,
    'Expanded missing-group details must fit the analyzer',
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
    FIREWALL_ANALYZER_EXAMPLE.resources.map((resource) => [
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
  await page.goto('/firewall-analyzer')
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
  await page.goto('/firewall-analyzer')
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

test('inspects large IP groups without moving the rule or repeating address lists', async ({
  page,
}) => {
  const addresses = Array.from({ length: 24 }, (_, i) => `10.20.0.${i + 1}`)
  const resources = FIREWALL_ANALYZER_EXAMPLE.resources.map((resource) =>
    resource['name'] === 'workload-clients'
      ? { ...resource, properties: { ipAddresses: addresses } }
      : resource,
  )
  await page.goto('/firewall-analyzer')
  await page
    .getByLabel('Configuration text', { exact: true })
    .fill(JSON.stringify({ ...FIREWALL_ANALYZER_EXAMPLE, resources }))
  await page.getByRole('button', { name: 'Load configuration' }).click()
  const list = page.getByLabel('Effective processing order')
  const search = list.getByLabel('Find a collection or rule')
  const help = list.getByRole('button', { name: 'How processing works' })
  await help.scrollIntoViewIfNeeded()
  const position = await search.boundingBox()
  await help.click()
  await expect(page.getByRole('link', { name: 'Policy inheritance' })).toBeVisible()
  expect(await search.boundingBox()).toEqual(position)
  await page.keyboard.press('Escape')
  await expect(help).toBeFocused()
  await search.fill('10.20.0.24')
  const rule = list.getByRole('listitem', { name: 'allow-private-service' })
  await expect(rule).toContainText('24 addresses')
  await expect(rule).not.toContainText('10.20.0.24')
  const source = rule.getByRole('button', { name: 'workload-clients' })
  await expect(source).toBeVisible()
  await source.scrollIntoViewIfNeeded()
  const before = await rule.boundingBox()
  await source.click()
  const details = page.getByRole('dialog', { name: 'workload-clients' })
  await expect(details.getByText('10.20.0.24', { exact: true })).toBeVisible()
  await expect(details.getByText('10.30.0.4', { exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(source).toBeFocused()
  expect(await rule.boundingBox()).toEqual(before)
  await expect(rule.getByRole('button', { name: 'View addresses' })).toHaveCount(0)
  await page.setViewportSize({ width: 320, height: 740 })
  const destination = rule.getByRole('button', { name: 'private-services' })
  await destination.press('Enter')
  const services = page.getByRole('dialog', { name: 'private-services' })
  await expect(services.getByText('10.30.0.4', { exact: true })).toBeVisible()
  await expect(services.getByText('10.30.1.0-10.30.1.15', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(destination).toBeFocused()
  const groups = list.getByRole('button', { name: 'IP groups' })
  await groups.click()
  const directory = page.getByRole('dialog', { name: 'IP groups' })
  await directory.getByLabel('Search IP groups').fill('10.20.0.24')
  await expect(directory.getByText('private-services')).toHaveCount(0)
  await expect(directory.getByText('/subscriptions/', { exact: false })).toBeHidden()
  await directory.locator('summary').filter({ hasText: 'workload-clients' }).click()
  await expect(directory.locator('mark')).toHaveText('10.20.0.24')
  await directory.locator('summary').filter({ hasText: 'Resource ID' }).click()
  await expect(directory.getByText('/subscriptions/', { exact: false })).toBeVisible()
  expect(await directory.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  )
  await page.keyboard.press('Escape')
  await expect(groups).toBeFocused()
})

test('opens an IP group from a compact row without expanding the rule', async ({ page }) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  await page.getByLabel('Find a collection or rule').fill('private-https')
  const rule = page.getByRole('listitem', { name: 'allow-private-service' })
  const toggle = rule.getByRole('button', { name: 'allow-private-service' })
  const group = rule.getByRole('button', { name: 'workload-clients' })
  await expect(group).toBeVisible()
  await expect(toggle).toHaveAccessibleDescription(EXAMPLE_ENDPOINTS)
  await group.click()
  const details = page.getByRole('dialog', { name: 'workload-clients' })
  await expect(details.getByText('10.20.0.0/24', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(group).toBeFocused()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(rule.getByText('10.20.0.0/24', { exact: true })).toBeVisible()
})

test('simulates IP groups on either side, traces an example and restores the group test', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  const run = page.getByRole('button', { name: 'Simulate connection' })
  const result = page.getByRole('region', { name: 'IP group results' })
  await page.getByRole('button', { name: 'Use source IP group' }).click()
  await page.getByPlaceholder('Search groups or addresses').fill('10.20.0.17')
  await expect(page.getByRole('option', { name: 'private-services' })).toHaveCount(0)
  await page.getByRole('option', { name: 'workload-clients' }).click()
  await run.click()
  await expect(result).toContainText('256 IP pairs')
  await page.getByRole('button', { name: 'Use destination IP group' }).click()
  await page.getByRole('option', { name: 'private-services' }).click()
  await expect(result).toBeHidden()
  await run.click()
  await expect(result).toContainText('4,352 IP pairs')
  await expect(result).toContainText('allow-private-service')
  await result.getByRole('button', { name: 'Trace example' }).click()
  await expect(page.getByRole('status')).toContainText('Allow by configured rules')
  await page.getByRole('button', { name: 'Back to group results' }).click()
  await page.getByRole('button', { name: 'Compare policies' }).click()
  await expect(page.getByLabel('Policy comparison')).toContainText('Deny')
  await page.getByRole('button', { name: 'Use source IPv4 address' }).click()
  await page.getByLabel('Source IPv4 address', { exact: true }).fill('192.0.2.15')
  await run.click()
  await expect(result).toContainText('17 IP pairs')
  await expect(result).toContainText('Default deny')
  await page.getByText('Recent tests (3)').click()
  await page.getByRole('button', { name: EXAMPLE_ENDPOINTS }).click()
  await expect(result).toContainText('4,352 IP pairs')
})

function groupPolicies(count: number) {
  function policy(name: string, size: number) {
    return {
      id: `${policyScope}/${name}`,
      type: 'Microsoft.Network/firewallPolicies',
      name,
      ruleCollectionGroups: [
        {
          name: 'rules',
          priority: 100,
          ruleCollections: [
            {
              name: 'outbound',
              priority: 100,
              action: { type: 'Allow' },
              rules: Array.from({ length: size }, (_, i) => ({
                name: `connection-${i}`,
                ruleType: 'NetworkRule',
                sourceAddresses: [`10.0.0.${i}`],
                destinationAddresses: [`10.0.0.${i}`],
                ipProtocols: ['TCP'],
                destinationPorts: ['443'],
              })),
            },
          ],
        },
      ],
    }
  }
  return JSON.stringify({
    selectedPolicyId: `${policyScope}/small`,
    resources: [
      policy('small', count),
      policy('large', 64),
      {
        id: `${policyScope.replace('firewallPolicies', 'ipGroups')}/clients`,
        ipAddresses: ['10.0.0.0/8'],
      },
    ],
  })
}

async function testGroupPair(page: Page) {
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(groupPolicies(7))
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  async function selectGroup(side: string) {
    await page.getByRole('button', { name: `Use ${side} IP group` }).click()
    await page.getByRole('option', { name: 'clients' }).click()
  }
  await selectGroup('source')
  await selectGroup('destination')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
}

test('puts failing group paths on the first page when the expectation changes', async ({
  page,
}) => {
  await testGroupPair(page)
  const result = page.getByRole('region', { name: 'IP group results' })
  await result.getByRole('button', { name: 'Next paths' }).click()
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Allow', exact: true }).click()
  await expect(result.getByRole('button', { name: 'Previous paths' })).toBeDisabled()
  await expect(result.getByRole('button', { name: 'Trace example' }).first()).toHaveAccessibleName(
    'Trace example for Default deny, path 1',
  )
  await expect(result.getByText('Fail', { exact: true })).toHaveCount(6)
})

test('keeps other results when a group comparison or rerun is too large', async ({ page }) => {
  await testGroupPair(page)
  await page.getByRole('button', { name: 'Compare policies' }).click()
  const comparison = page.getByLabel('Policy comparison')
  await expect(comparison.getByRole('button', { name: 'small Allow' })).toContainText('Allow 7')
  await expect(comparison.getByRole('button', { name: 'large' })).toContainText(
    'Too many distinct address combinations',
  )
  await page.getByLabel('Destination port', { exact: true }).fill('22')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await page.getByRole('button', { name: 'Import another configuration' }).click()
  await page.getByLabel('Configuration text', { exact: true }).fill(groupPolicies(64))
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await page.getByRole('button', { name: 'Rerun all' }).click()
  await expect(page.getByRole('button', { name: 'Restore Deny' })).toContainText('Unchanged')
  await expect(page.getByRole('button', { name: 'Restore Not evaluated' })).toContainText(
    'Too many distinct address combinations',
  )
  await expect(page.getByLabel('IP group results')).toContainText('Default deny')
})

test('clears stale comparisons when the expectation changes after an oversized group test', async ({
  page,
}) => {
  await testGroupPair(page)
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Allow', exact: true }).click()
  await page.getByRole('button', { name: 'Compare policies' }).click()
  const comparison = page.getByLabel('Policy comparison')
  await expect(comparison).toContainText('Fail')
  await comparison.getByRole('button', { name: 'large' }).click()
  await expect(page.getByText('Simulation failed', { exact: true })).toBeVisible()
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'No expectation', exact: true }).click()
  await expect(comparison).toHaveCount(0)
})

test('finds and highlights the IP group entry containing a host address', async ({ page }) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  await page.getByRole('button', { name: 'IP groups' }).click()
  const directory = page.getByRole('dialog', { name: 'IP groups' })
  const search = directory.getByLabel('Search IP groups')
  await search.fill('10.20.0.10')
  await directory.locator('summary').filter({ hasText: 'workload-clients' }).click()
  await expect(directory.locator('mark')).toHaveText('10.20.0.0/24')
  await search.fill('10.30.1.5')
  await directory.locator('summary').filter({ hasText: 'private-services' }).click()
  await expect(directory.locator('mark')).toHaveText('10.30.1.0-10.30.1.15')
  await search.fill('10.30.1.16')
  await expect(directory.getByText('No matching groups')).toBeVisible()
})

test('finds a rule through a range in an IP group and restores a previous connection', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  const search = page.getByLabel('Find a collection or rule', { exact: true })
  await search.fill('10.30.1.9')
  const list = page.getByLabel('Effective processing order')
  await expect(list.getByText('allow-private-service', { exact: true })).toBeVisible()
  await expect(list.locator('details[data-collection-id]')).toHaveCount(1)
  await search.fill('app.example.com')
  await expect(list.getByText('public-https', { exact: true })).toBeVisible()
  await expect(list.locator('details[data-collection-id]')).toHaveCount(1)
  await page.getByRole('button', { name: 'Clear search' }).click()
  const destination = page.getByLabel('Destination IPv4 address')
  await destination.fill('10.30.1.9')
  const run = page.getByRole('button', { name: 'Simulate connection' })
  await run.click()
  const result = page.getByRole('status')
  await expect(result).toContainText('Allow by configured rules')
  await expect(result).toContainText('10.30.1.0-10.30.1.15')
  await destination.fill('198.51.100.15')
  await run.click()
  await expect(result).toContainText('Deny (default)')
  await page.locator('summary').filter({ hasText: 'Recent tests' }).click()
  await page.getByRole('button', { name: 'Restore Allow by configured rules' }).click()
  await expect(destination).toHaveValue('10.30.1.9')
  await expect(result).toContainText('Allow by configured rules')
})

test('compares sibling policies and follows a near miss directly to its rule on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 720 })
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  const run = page.getByRole('button', { name: 'Simulate connection' })
  await run.click()
  const compare = page.getByRole('button', { name: 'Compare policies' })
  await expect(compare).toBeVisible()
  await compare.click()
  const comparison = page.getByRole('region', { name: 'Policy comparison' })
  await expect(comparison).toContainText('Allow by configured rules')
  await comparison.getByRole('button', { name: 'restricted-workload' }).click()
  const result = page.getByRole('status')
  await expect(result).toContainText('Deny by configured rules')
  await expect(result).toContainText('deny-private-service')
  await expect(comparison).toBeVisible()
  await page.getByRole('button', { name: 'Edit connection' }).click()
  await page.getByLabel('Destination port', { exact: true }).fill('8443')
  await expect(comparison).toHaveCount(0)
  await run.click()
  await expect(result).toContainText('Deny (default)')
  const miss = result.getByRole('button', { name: 'deny-private-service' })
  await expect(miss).toContainText('Port mismatch')
  await miss.click()
  const rule = page.getByRole('listitem', { name: 'deny-private-service' })
  await expect(rule).toBeFocused()
  await expect(rule).toBeInViewport({ ratio: 0.99 })
  await expect(rule).toContainText('No match')
})

test('shows known access and the overlap limitation together for unresolved destinations', async ({
  page,
}) => {
  const rule = {
    ruleType: 'NetworkRule',
    sourceAddresses: ['*'],
    destinationPorts: ['22'],
    ipProtocols: ['TCP'],
  }
  const config = {
    id: `${policyScope}/example`,
    name: 'example',
    type: 'Microsoft.Network/firewallPolicies',
    ruleCollectionGroups: [
      {
        name: 'egress',
        priority: 100,
        ruleCollections: [
          {
            name: 'open',
            priority: 100,
            action: { type: 'Allow' },
            rules: [
              {
                ...rule,
                name: 'cloud',
                destinationAddresses: ['AzureCloud'],
                destinationPorts: ['*'],
                ipProtocols: ['Any'],
              },
              {
                ...rule,
                name: 'regional',
                destinationAddresses: ['AzureCloud.WestEurope', 'Storage.WestEurope'],
              },
              { ...rule, name: 'jump-host', destinationFqdns: ['jump.example.org'] },
              {
                ...rule,
                name: 'mixed',
                sourceAddresses: ['10.0.0.0/8'],
                destinationAddresses: ['10.1.0.0/24', 'AzureCloud'],
                destinationPorts: ['*'],
              },
              {
                ...rule,
                name: 'web',
                destinationAddresses: ['203.0.113.10'],
                destinationPorts: ['443'],
              },
            ],
          },
        ],
      },
    ],
  }
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(JSON.stringify(config))
  await page.getByRole('button', { name: 'Load configuration' }).click()
  const checks = page.getByRole('region', { name: 'Configuration checks' })
  await expect(checks).toContainText('4 rules need review')
  await checks.getByRole('button', { name: 'Configuration checks' }).click()
  await expect(checks).toContainText('All ports from any source')
  const why = checks.getByRole('button', { name: 'Why?' })
  await why.click()
  const explanation = page.getByRole('dialog', { name: 'Rule comparison' })
  await expect(explanation).toContainText('earlier or later rules outside this list')
  await expect(explanation).toContainText('Compared by target name only')
  await expect(explanation.getByRole('listitem').filter({ hasText: 'service tag' })).toContainText(
    '3 rules',
  )
  await expect(explanation.getByRole('listitem').filter({ hasText: 'DNS cache' })).toContainText(
    '1 rule',
  )
  await page.keyboard.press('Escape')
  await expect(why).toBeFocused()
  await checks.getByRole('button', { name: '4 rules need more data for a full comparison' }).click()
  const list = page.getByLabel('Effective processing order')
  await expect(list).toContainText('4 of 5 rules')
  await expect(list).toContainText('Needs more data')
  await expect(list.getByRole('listitem', { name: 'web', exact: true })).toHaveCount(0)
  await expect(list).toContainText('16,777,216 source addresses to 10.1.0.0/24 and AzureCloud')
  await expect(list).toContainText('AzureCloud.WestEurope and Storage.WestEurope')
  const host = list.getByRole('listitem', { name: 'jump-host' })
  await expect(host).toContainText('jump.example.org')
  await expect(host).toContainText('SSH from any source')
  await expect(host).toContainText('DNS cache')
  await checks.getByRole('button', { name: 'Show in rules: SSH from any source (2)' }).click()
  await expect(list).toContainText('2 of 5 rules')
  await fillImportedConnection(page)
  await page.getByLabel('Destination IPv4 address').fill('203.0.113.2:22')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  const result = page.getByRole('status')
  await expect(result).toContainText('Indeterminate')
  await expect(result).toContainText('All ports from any source')
  await expect(result).toContainText('Compared by target name only')
})

test('links a deny hidden by a wildcard without claiming the service tag matched', async ({
  page,
}) => {
  const rule = {
    ruleType: 'NetworkRule',
    sourceAddresses: ['10.0.0.0/8'],
    destinationPorts: ['443'],
    ipProtocols: ['TCP'],
  }
  const config = {
    id: `${policyScope}/example`,
    name: 'example',
    type: 'Microsoft.Network/firewallPolicies',
    ruleCollectionGroups: [
      {
        name: 'web',
        priority: 100,
        ruleCollections: [
          {
            name: 'outbound',
            priority: 100,
            action: { type: 'Allow' },
            rules: [{ ...rule, name: 'all-web', destinationAddresses: ['*'] }],
          },
          {
            name: 'blocked',
            priority: 200,
            action: { type: 'Deny' },
            rules: [
              { ...rule, name: 'deny-tag', destinationAddresses: ['AzureCloud'] },
              { ...rule, name: 'deny-host', destinationFqdns: ['blocked.example.org'] },
              {
                ...rule,
                name: 'uncovered',
                destinationPorts: ['80'],
                destinationAddresses: ['Storage'],
              },
            ],
          },
        ],
      },
    ],
  }
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(JSON.stringify(config))
  await page.getByRole('button', { name: 'Load configuration' }).click()
  const checks = page.getByRole('region', { name: 'Configuration checks' })
  await checks.getByRole('button', { name: 'Configuration checks' }).click()
  await expect(
    checks.getByRole('button', { name: 'Show in rules: Deny never applies (2)' }),
  ).toBeVisible()
  await checks.getByRole('button', { name: '1 rule needs more data for a full comparison' }).click()
  const list = page.getByLabel('Effective processing order')
  await expect(list).toContainText('1 of 4 rules')
  await expect(list.getByRole('listitem', { name: 'uncovered' })).toBeFocused()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await fillImportedConnection(page)
  await page.getByLabel('Destination IPv4 address').fill('203.0.113.10')
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Deny', exact: true }).click()
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  const result = page.getByRole('status')
  await expect(result).toContainText('Fail · expected Deny')
  await expect(result).not.toContainText('would also match')
  await expect(result).toContainText('if AzureCloud includes 203.0.113.10')
  await result.getByRole('button', { name: 'deny-tag' }).click()
  const hidden = page.getByRole('listitem', { name: 'deny-tag' })
  await expect(hidden).toBeFocused()
  await expect(hidden).toContainText('Not reached')
  await expect(hidden).toContainText('Deny never applies')
  await expect(hidden).not.toContainText('Would match after the deciding rule')
  await hidden.getByRole('button', { name: 'Inspect all-web' }).click()
  await expect(page.getByRole('listitem', { name: 'all-web' })).toBeFocused()
})

test('shows an unrestricted translated management port in the checks, verdict and deciding rule', async ({
  page,
}) => {
  const config = {
    id: `${policyScope}/example`,
    name: 'example',
    type: 'Microsoft.Network/firewallPolicies',
    ruleCollectionGroups: [
      {
        name: 'edge',
        priority: 100,
        ruleCollections: [
          {
            name: 'publish',
            priority: 100,
            action: { type: 'Dnat' },
            rules: [
              {
                name: 'remote-access',
                ruleType: 'NatRule',
                sourceAddresses: ['*'],
                destinationAddresses: ['203.0.113.10'],
                destinationPorts: ['33389'],
                ipProtocols: ['TCP'],
                translatedAddress: '10.0.0.4',
                translatedPort: '3389',
              },
            ],
          },
        ],
      },
    ],
  }
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(JSON.stringify(config))
  await page.getByRole('button', { name: 'Load configuration' }).click()
  const checks = page.getByRole('region', { name: 'Configuration checks' })
  const warning = 'TCP 33389 to RDP (3389)'
  await checks.getByRole('button', { name: 'Configuration checks' }).click()
  await expect(checks).toContainText('RDP from any source')
  await page.getByLabel('Source IPv4 address').fill('198.51.100.2')
  await page.getByLabel('Destination IPv4 address').fill('203.0.113.10:33389')
  await page.getByLabel('Direction', { exact: true }).click()
  await page.getByRole('option', { name: 'Inbound' }).click()
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  const result = page.getByRole('status')
  await expect(result).toContainText('Translated endpoint 10.0.0.4:3389')
  await expect(result).toContainText('RDP from any source')
  await expect(result).toContainText(warning)
  await checks.getByRole('button', { name: 'RDP from any source' }).click()
  await expect(page.getByRole('listitem', { name: 'remote-access' })).toContainText(warning)
})

test('accepts inbound translation as allowed and normalizes a pasted URL before testing', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  await page.getByLabel('Source IPv4 address').fill('198.51.100.2')
  const destination = page.getByLabel('Destination IPv4 address')
  await destination.fill('203.0.113.10')
  const direction = page.getByLabel('Direction', { exact: true })
  await direction.click()
  await page.getByRole('option', { name: 'Inbound' }).click()
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Allow', exact: true }).click()
  const run = page.getByRole('button', { name: 'Simulate connection' })
  await run.click()
  const result = page.getByRole('status')
  await expect(result).toContainText('Allow and translate')
  await expect(result).toContainText('Pass · expected Allow')
  await direction.click()
  await page.getByRole('option', { name: 'Outbound' }).click()
  await page.getByLabel('Source IPv4 address').fill('10.20.0.10')
  await destination.fill('203.0.113.50')
  await page.getByRole('button', { name: 'Test HTTPS with a host' }).click()
  const host = page.getByLabel('Host / SNI')
  await host.fill('https://app.example.com:443/demo?q=test')
  await host.press('Enter')
  await expect(host).toHaveValue('app.example.com')
  await expect(result).toContainText('allow-example-subdomains')
  await host.fill('invalid..name')
  await run.click()
  await expect(host).toHaveAttribute('aria-invalid', 'true')
  await expect(result).toHaveCount(0)
})

test('excludes impossible repeated tag outcomes and links the shadowed rule to the first match', async ({
  page,
}) => {
  const rule = {
    ruleType: 'NetworkRule',
    sourceAddresses: ['10.0.0.0/8'],
    destinationPorts: ['443'],
    ipProtocols: ['TCP'],
  }
  const config = {
    id: `${policyScope}/example`,
    name: 'example',
    type: 'Microsoft.Network/firewallPolicies',
    ruleCollectionGroups: [
      {
        name: 'web',
        priority: 100,
        ruleCollections: [
          {
            name: 'first',
            priority: 100,
            action: { type: 'Allow' },
            rules: [{ ...rule, name: 'allow-storage', destinationAddresses: ['Storage'] }],
          },
          {
            name: 'second',
            priority: 200,
            action: { type: 'Deny' },
            rules: [{ ...rule, name: 'deny-storage', destinationAddresses: ['Storage'] }],
          },
          {
            name: 'final',
            priority: 300,
            action: { type: 'Allow' },
            rules: [{ ...rule, name: 'fallback', destinationAddresses: ['*'] }],
          },
        ],
      },
    ],
  }
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(JSON.stringify(config))
  await page.getByRole('button', { name: 'Load configuration' }).click()
  await fillImportedConnection(page)
  await page.getByLabel('Destination IPv4 address').fill('203.0.113.8')
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Allow', exact: true }).click()
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  const result = page.getByRole('status')
  await expect(result).toContainText('Pass · expected Allow')
  await expect(result).toContainText('Only the deciding rule is uncertain')
  await expect(result).toContainText('Allow if Storage includes 203.0.113.8')
  await expect(result).toContainText('Otherwise Allow')
  await expect(result).not.toContainText('deny-storage')
  const checks = page.getByRole('region', { name: 'Configuration checks' })
  await checks.getByRole('button', { name: 'Configuration checks' }).click()
  await expect(checks).toContainText('Deny never applies')
  await checks.getByRole('button', { name: 'deny-storage' }).click()
  const hidden = page.getByRole('listitem', { name: 'deny-storage' })
  await expect(hidden).toBeFocused()
  await expect(hidden).toContainText('Skipped')
  await hidden.getByRole('button', { name: 'Inspect allow-storage' }).click()
  await expect(page.getByRole('listitem', { name: 'allow-storage' })).toBeFocused()
})

function namedPolicy(name: string, ruleCollections: unknown[]) {
  return {
    id: `${policyScope}/${name}`,
    name,
    type: 'Microsoft.Network/firewallPolicies',
    ruleCollectionGroups: [{ name: 'web', priority: 100, ruleCollections }],
  }
}

async function selectPartlyCoveredDeny(page: Page, policy: ReturnType<typeof namedPolicy>) {
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(JSON.stringify([policy]))
  await page.getByRole('button', { name: 'Load configuration' }).click()
  const checks = page.getByRole('region', { name: 'Configuration checks' })
  await checks.getByRole('button', { name: 'Configuration checks' }).click()
  await checks.getByRole('button', { name: 'Deny partly covered' }).click()
}

function httpsRule(name: string, source: string) {
  return {
    name,
    sourceAddresses: [source],
    ruleType: 'NetworkRule',
    ipProtocols: ['TCP'],
    destinationPorts: ['443'],
    destinationAddresses: ['203.0.113.8'],
  }
}

test('explains which traffic an earlier allow takes from a deny', async ({ page }) => {
  const policy = namedPolicy('example', [
    {
      name: 'quarantine',
      priority: 100,
      action: { type: 'Deny' },
      rules: [httpsRule('isolate', '192.0.2.0/26')],
    },
    {
      name: 'exceptions',
      priority: 200,
      action: { type: 'Allow' },
      rules: [httpsRule('permit-web', '192.0.2.0/25')],
    },
    {
      name: 'default',
      priority: 300,
      action: { type: 'Deny' },
      rules: [httpsRule('block-web', '192.0.2.0/24')],
    },
  ])
  await selectPartlyCoveredDeny(page, policy)
  const rule = page.getByRole('listitem', { name: 'block-web' })
  await expect(rule).toBeFocused()
  const open = rule.getByRole('button', { name: 'Show traffic flow' })
  await expect(open).toBeVisible()
  await open.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('block-web')
  await expect(dialog.getByRole('heading', { name: '64 IPs bypass this deny' })).toBeVisible()
  const outcome = (name: string) => dialog.getByRole('button', { name })
  await expect(outcome('Bypasses deny')).toHaveAttribute('aria-pressed', 'true')
  await expect(outcome('Bypasses deny')).toContainText('25%')
  await expect(dialog.getByRole('region', { name: 'Bypasses deny' })).toContainText('192.0.2.64/26')
  await outcome('Blocked earlier').click()
  await expect(dialog.getByRole('region', { name: 'Blocked earlier' })).toContainText(
    '192.0.2.0/26',
  )
  await outcome('Blocked here').click()
  await expect(dialog.getByRole('region', { name: 'Blocked here' })).toContainText('192.0.2.128/25')
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  await page.setViewportSize({ width: 320, height: 740 })
  await open.click()
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await dialog
    .getByRole('region', { name: 'Bypasses deny' })
    .getByRole('button', { name: 'permit-web' })
    .click()
  await expect(page.getByRole('listitem', { name: 'permit-web' })).toBeFocused()
})

test('surfaces the affected ports across destinations and scopes zero reach to a selection', async ({
  page,
}) => {
  const sources = '192.0.2.0/24'
  const policy = namedPolicy('example', [
    {
      name: 'exceptions',
      priority: 100,
      action: { type: 'Allow' },
      rules: [
        httpsRule('permit-web', sources),
        {
          ...httpsRule('permit-ssh', '192.0.2.0/26'),
          destinationAddresses: ['203.0.113.20'],
          destinationPorts: ['22'],
        },
      ],
    },
    {
      name: 'default',
      priority: 200,
      action: { type: 'Deny' },
      rules: [
        {
          ...httpsRule('block-admin', sources),
          destinationAddresses: ['203.0.113.0/24'],
          destinationPorts: ['22', '80', '443', '1433', '3389', '5432', '8080', '8443'],
        },
      ],
    },
  ])
  await selectPartlyCoveredDeny(page, policy)
  await page
    .getByRole('listitem', { name: 'block-admin' })
    .getByRole('button', { name: 'Show traffic flow' })
    .click()
  const dialog = page.getByRole('dialog')
  const destination = dialog.getByLabel('Destination', { exact: true })
  const port = dialog.getByLabel('TCP port', { exact: true })
  await expect(destination).toContainText('203.0.113.8')
  await expect(port).toContainText('443')
  await expect(dialog.getByRole('heading', { name: '256 IPs bypass this deny' })).toBeVisible()
  await expect(dialog).toContainText('None reach this rule for this selection')
  await expect(destination).toHaveAccessibleDescription('1 more affected')

  await destination.click()
  await page.getByRole('option', { name: '203.0.113.20 Bypasses deny' }).click()
  await expect(port).toContainText('22')
  await expect(dialog.getByRole('heading', { name: '64 IPs bypass this deny' })).toBeVisible()
  await expect(dialog.getByRole('region', { name: 'Bypasses deny' })).toContainText('permit-ssh')
  await destination.click()
  await page.getByRole('option', { name: '203.0.113.8 Bypasses deny' }).click()
  await expect(port).toContainText('443')
  await port.click()
  await page.getByRole('option', { name: '22', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Blocked here' })).toContainText('100%')
})

test('jumps to narrow traffic ranges from the trace markers', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const policy = namedPolicy('example', [
    {
      name: 'exceptions',
      priority: 100,
      action: { type: 'Allow' },
      rules: [32, 160, 162].map((host) => httpsRule(`permit-${host}`, `192.0.2.${host}`)),
    },
    {
      name: 'default',
      priority: 200,
      action: { type: 'Deny' },
      rules: [httpsRule('block-web', '192.0.2.0/24')],
    },
  ])
  await selectPartlyCoveredDeny(page, policy)
  await page
    .getByRole('listitem', { name: 'block-web' })
    .getByRole('button', { name: 'Show traffic flow' })
    .click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Trace 192.0.2.32' }).click()
  const source = dialog.getByLabel('Source IP', { exact: true })
  const slider = dialog.getByRole('slider')
  const marker = (host: number) => dialog.getByRole('button', { name: `Jump to 192.0.2.${host}` })
  await marker(160).click()
  await expect(source).toHaveValue('192.0.2.160')
  await expect(slider).toHaveValue('160')
  await expect(slider).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(dialog.getByRole('status')).toContainText('Blocked here')
  await marker(162).click()
  await expect(source).toHaveValue('192.0.2.162')
  await expect(dialog.getByRole('status')).toContainText('Bypasses deny')
  await marker(32).press('Enter')
  await expect(source).toHaveValue('192.0.2.32')
})

test('traces a source through the rules and previews the policy without the deciding rule', async ({
  page,
}) => {
  const rule = { ...httpsRule('', '192.0.2.0/24'), destinationPorts: ['443', '8443'] }
  const policy = namedPolicy('example', [
    {
      name: 'exceptions',
      priority: 100,
      action: { type: 'Allow' },
      rules: [{ ...rule, name: 'permit-web', sourceAddresses: ['192.0.2.0/25'] }],
    },
    {
      name: 'health',
      priority: 200,
      action: { type: 'Allow' },
      rules: [
        {
          ...rule,
          name: 'permit-status',
          sourceAddresses: ['192.0.2.128/26'],
          destinationAddresses: [],
          destinationFqdns: ['status.example'],
          destinationPorts: ['443'],
        },
      ],
    },
    {
      name: 'default',
      priority: 300,
      action: { type: 'Deny' },
      rules: [{ ...rule, name: 'block-web' }],
    },
  ])
  await selectPartlyCoveredDeny(page, policy)
  await page
    .getByRole('listitem', { name: 'block-web' })
    .getByRole('button', { name: 'Show traffic flow' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'block-web' })
  await dialog.getByRole('button', { name: 'May bypass' }).click()
  await dialog.getByRole('button', { name: 'Trace 192.0.2.129' }).click()
  const slider = dialog.getByRole('slider', { name: 'Source IP in range' })
  await expect(slider).toBeFocused()
  const order = dialog.getByRole('list', { name: 'Rule order' })
  const step = (name: string) => order.getByRole('listitem').filter({ hasText: name })
  await expect(step('permit-web')).toContainText('Source differs')
  await expect(step('permit-status')).toContainText('If status.example resolves')
  await expect(step('block-web')).toContainText('Otherwise')

  const alternate = dialog.getByRole('radio', { name: '8443' })
  await alternate.check({ force: true })
  await expect(step('permit-status')).toContainText('Port differs')
  await expect(dialog.getByRole('status')).toContainText('Blocked here')
  await slider.focus()
  await page.keyboard.press('Home')
  await expect(dialog.getByLabel('Source IP', { exact: true })).toHaveValue('192.0.2.0')
  await expect(step('permit-web')).toContainText('First match')
  await expect(step('block-web')).toContainText('Not reached')
  await dialog.getByRole('button', { name: 'Preview without #1' }).click()
  await expect(step('permit-web')).toContainText('Skipped in preview')
  await expect(alternate).toHaveAccessibleDescription('')
  await expect(dialog.getByRole('radio', { name: '443', exact: true })).toHaveAccessibleDescription(
    'May bypass',
  )
  await expect(dialog.getByRole('status')).toContainText('Blocked here')
  await expect(dialog.getByRole('status')).toContainText('Configuration unchanged')
  await dialog.getByRole('button', { name: 'Restore #1' }).click()
  await expect(alternate).toHaveAccessibleDescription('Bypasses deny')
  await expect(dialog.getByRole('status')).toContainText('Bypasses deny')

  await step('permit-web').getByRole('button', { name: 'permit-web' }).click()
  const inspected = page.getByRole('listitem', { name: 'permit-web' })
  await expect(inspected).toBeFocused()
  await inspected.getByRole('button', { name: 'Back to traffic flow' }).click()
  await expect(step('permit-web').getByRole('button', { name: 'permit-web' })).toBeFocused()
  await dialog.getByLabel('Source IP', { exact: true }).fill('198.51.100.1')
  await expect(dialog).toContainText('Outside the source range')
  await expect(order).toBeHidden()
  await expect(dialog.getByRole('status')).toBeHidden()
  await expect(dialog.getByRole('button', { name: 'Preview without #1' })).toBeHidden()
  await slider.press('ArrowRight')
  await expect(dialog.getByLabel('Source IP', { exact: true })).toHaveValue('192.0.2.1')
  await expect(dialog.getByRole('status')).toContainText('Bypasses deny')
  const reviewed = step('block-web').getByRole('button', { name: 'block-web' })
  await reviewed.click()
  const ruleRow = page.getByRole('listitem', { name: 'block-web' })
  await expect(ruleRow).toBeFocused()
  await ruleRow.getByRole('button', { name: 'Back to traffic flow' }).click()
  await expect(reviewed).toBeFocused()
  await expect(alternate).toBeChecked()
  const source = dialog.getByLabel('Source IP', { exact: true })
  await expect(source).toHaveValue('192.0.2.1')
  const next = dialog.getByRole('button', { name: 'Next outcome' })
  await next.press('Enter')
  await expect(next).toBeDisabled()
  await expect(source).toHaveValue('192.0.2.128')
  await expect(dialog.getByRole('status')).toContainText('Blocked here')
  await expect(next).toBeFocused()
  const previous = dialog.getByRole('button', { name: 'Previous outcome' })
  await previous.press('Enter')
  await expect(previous).toBeDisabled()
  await expect(source).toHaveValue('192.0.2.127')
  await expect(dialog.getByRole('status')).toContainText('Bypasses deny')
  await expect(previous).toBeFocused()
  await dialog.getByRole('button', { name: 'Traffic split' }).click()
  await expect(dialog.getByRole('button', { name: 'May bypass' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(dialog.getByRole('radio', { name: '443', exact: true })).toBeChecked()
})

test('keeps both rule links in a conditional traffic flow and returns to the diagram', async ({
  page,
}) => {
  const rule = {
    ruleType: 'NetworkRule',
    ipProtocols: ['TCP'],
    destinationPorts: ['443'],
    sourceAddresses: ['192.0.2.0/24'],
  }
  const policy = namedPolicy('example', [
    {
      name: 'excluded',
      priority: 100,
      action: { type: 'Deny' },
      rules: [{ ...rule, name: 'block-one', destinationAddresses: ['198.51.100.9'] }],
    },
    {
      name: 'exceptions',
      priority: 200,
      action: { type: 'Allow' },
      rules: [{ ...rule, name: 'allow-storage', destinationAddresses: ['Storage'] }],
    },
    {
      name: 'default',
      priority: 300,
      action: { type: 'Deny' },
      rules: [{ ...rule, name: 'deny-other', destinationAddresses: ['*'] }],
    },
  ])
  await page.setViewportSize({ width: 320, height: 740 })
  await selectPartlyCoveredDeny(page, policy)
  await page
    .getByRole('listitem', { name: 'deny-other' })
    .getByRole('button', { name: 'Show traffic flow' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'deny-other' })
  await dialog.getByLabel('Destination', { exact: true }).click()
  await page.getByRole('option', { name: '198.51.100.9 if not in Storage' }).click()
  await expect(dialog.getByRole('button', { name: 'Blocked earlier' })).toContainText('block-one')
  const label = dialog.getByText('198.51.100.9 if not in Storage', { exact: true })
  await expect(label).toBeVisible()
  expect(await label.evaluate(fitsWithoutClipping)).toBe(true)
  await dialog.getByRole('button', { name: 'Trace 192.0.2.1' }).click()
  await expect(dialog.getByRole('status')).toContainText('198.51.100.9 if not in Storage')
  await dialog.getByRole('button', { name: 'Traffic split' }).click()
  await dialog.getByLabel('Destination', { exact: true }).click()
  await page.getByRole('option', { name: 'Storage May bypass', exact: true }).click()
  await dialog.getByRole('button', { name: 'May bypass' }).click()
  const conditional = dialog.getByRole('region', { name: 'May bypass' })
  await expect(conditional.getByRole('button', { name: 'block-one' })).toBeVisible()
  await expect(conditional).toContainText('Otherwise')
  await conditional.getByRole('button', { name: 'allow-storage' }).click()
  const selected = page.getByRole('listitem', { name: 'allow-storage' })
  await expect(selected).toBeFocused()
  await selected.getByRole('button', { name: 'Back to traffic flow' }).click()
  await expect(conditional.getByRole('button', { name: 'allow-storage' })).toBeFocused()
  await conditional.getByRole('button', { name: 'Trace 192.0.2.1' }).click()
  await expect(dialog.getByLabel('Source IP', { exact: true })).toBeInViewport({ ratio: 0.99 })
  await expect(dialog.getByRole('slider')).toBeInViewport()
  await expect(dialog.getByRole('status')).toContainText('May bypass')
  await dialog.getByRole('button', { name: 'Preview without #2' }).click()
  await expect(dialog.getByRole('status')).toContainText('Blocked either way')
  await dialog.getByRole('button', { name: 'Restore #2' }).click()
  await expect(dialog.getByRole('status')).toContainText('May bypass')
})

test('returns to the selected traffic flow page and focuses the inspected rule', async ({
  page,
}) => {
  const policy = namedPolicy('example', [
    {
      name: 'exceptions',
      priority: 100,
      action: { type: 'Allow' },
      rules: [1, 2, 3, 4].map((host) => httpsRule(`allow-${host}`, `192.0.2.${host}`)),
    },
    {
      name: 'default',
      priority: 200,
      action: { type: 'Deny' },
      rules: [httpsRule('block-web', '192.0.2.0/24')],
    },
  ])
  await selectPartlyCoveredDeny(page, policy)
  await page
    .getByRole('listitem', { name: 'block-web' })
    .getByRole('button', { name: 'Show traffic flow' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'block-web' })
  await dialog.getByRole('button', { name: 'Next rules' }).click()
  const detail = dialog.getByRole('region', { name: 'Bypasses deny' })
  const fourth = detail.getByRole('button', { name: 'allow-4' })
  await fourth.click()
  await page
    .getByRole('listitem', { name: 'allow-4' })
    .getByRole('button', { name: 'Back to traffic flow' })
    .click()
  await expect(fourth).toBeFocused()
  await expect(fourth).toHaveAttribute('aria-current', 'true')
  await dialog.getByRole('button', { name: 'Previous rules' }).click()
  await expect(detail.getByRole('button', { name: 'allow-1' })).toBeVisible()
})

test('proves a regional deny unreachable across inherited source ranges and explains the comparison', async ({
  page,
}) => {
  const rule = {
    ruleType: 'NetworkRule',
    ipProtocols: ['TCP'],
    destinationPorts: ['443'],
    destinationAddresses: ['Storage'],
  }
  const root = namedPolicy('root', [
    {
      name: 'shared',
      priority: 100,
      action: { type: 'Allow' },
      rules: [
        { ...rule, name: 'west', sourceAddresses: ['10.0.0.0/9'] },
        { ...rule, name: 'east', sourceAddresses: ['10.128.0.0/9'] },
      ],
    },
  ])
  const child = namedPolicy('child', [
    {
      name: 'block',
      priority: 100,
      action: { type: 'Deny' },
      rules: [
        {
          ...rule,
          name: 'regional',
          sourceAddresses: ['10.0.0.0/8'],
          destinationAddresses: ['Storage.WestEurope'],
        },
      ],
    },
    {
      name: 'fallback',
      priority: 200,
      action: { type: 'Allow' },
      rules: [
        {
          ...rule,
          name: 'allow-web',
          sourceAddresses: ['10.0.0.0/8'],
          destinationAddresses: ['*'],
        },
      ],
    },
  ])
  await page.goto('/firewall-analyzer')
  await page
    .getByLabel('Configuration text', { exact: true })
    .fill(JSON.stringify([root, { ...child, basePolicy: { id: root.id } }]))
  await page.getByRole('button', { name: 'Load configuration' }).click()
  await page.getByRole('button', { name: 'child 4 rules' }).click()
  await fillImportedConnection(page)
  await page.getByLabel('Destination IPv4 address').fill('203.0.113.8')
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Allow', exact: true }).click()
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  const result = page.getByRole('status')
  await expect(result).toContainText('Pass · expected Allow')
  await expect(result).not.toContainText('Otherwise Deny')
  const checks = page.getByRole('region', { name: 'Configuration checks' })
  await checks.getByRole('button', { name: 'Configuration checks' }).click()
  await checks.getByRole('button', { name: 'Deny never applies regional' }).click()
  const hidden = page.getByRole('listitem', { name: 'regional' })
  await expect(hidden).toBeFocused()
  await expect(hidden).toContainText('global service tag')
  await expect(hidden.getByRole('button', { name: 'Inspect east' })).toBeHidden()
  await hidden.getByRole('button', { name: 'Contributing rules (2)' }).click()
  await expect(page.getByRole('menuitem', { name: 'east' })).toBeVisible()
  await page.getByRole('menuitem', { name: 'west' }).click()
  const first = page.getByRole('listitem', { name: 'west' })
  await expect(first).toBeFocused()
  await expect(first).toHaveAttribute('aria-current', 'true')
  await expect(hidden).not.toHaveAttribute('aria-current', 'true')
  await expect(first).toContainText('Compared by target name only')
  await expect(first).not.toContainText('Excluded from overlap checks')
})

for (const broad of [false, true]) {
  test(`keeps evidence for a ${broad ? 'wildcard' : 'specific'} fallback after an unresolved allow`, async ({
    page,
  }) => {
    const service = {
      ruleType: 'NetworkRule',
      sourceAddresses: ['10.20.0.0/24'],
      destinationAddresses: ['203.0.113.8'],
      ipProtocols: ['TCP'],
      destinationPorts: ['443'],
    }
    const fallback = broad
      ? {
          ...service,
          name: 'temporary',
          sourceAddresses: ['*'],
          destinationAddresses: ['*'],
          destinationPorts: ['*'],
        }
      : { ...service, name: 'api' }
    const config = namedPolicy('example', [
      {
        name: 'cloud',
        priority: 100,
        action: { type: 'Allow' },
        rules: [{ ...service, name: 'storage', destinationAddresses: ['Storage'] }],
      },
      { name: 'web', priority: 200, action: { type: 'Allow' }, rules: [fallback] },
      {
        name: 'blocked',
        priority: 300,
        action: { type: 'Deny' },
        rules: [{ ...service, name: 'no-api' }],
      },
    ])
    await page.goto('/firewall-analyzer')
    await page.getByLabel('Configuration text', { exact: true }).fill(JSON.stringify(config))
    await page.getByRole('button', { name: 'Load configuration' }).click()
    await fillImportedConnection(page)
    await page.getByLabel('Destination IPv4 address').fill('203.0.113.8')
    await page.getByLabel('Expected outcome').click()
    await page.getByRole('option', { name: 'Deny', exact: true }).click()
    if (broad) {
      await page.setViewportSize({ width: 320, height: 844 })
    }
    await page.getByRole('button', { name: 'Simulate connection' }).click()
    const result = page.getByRole('status')
    await expect(result).toContainText('Fail · expected Deny')
    await expect(result).toContainText('Only the deciding rule is uncertain')
    const path = result.getByRole('listitem').filter({ hasText: 'Otherwise Allow' })
    await expect(path).toContainText(fallback.name)
    if (broad) {
      await expect(path).toContainText('Any-to-any allow')
      await expect(result.getByText('Any-to-any allow', { exact: true })).toHaveCount(1)
      await expect(path).toContainText('Destination *')
      expect(await result.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
    } else {
      await expect(result).toContainText('no-api would also match (Deny)')
      await expect(path).toContainText('Destination 203.0.113.8')
    }
    await expect(result).not.toContainText('storage decides first')
    await expect(result).toContainText('Every path stops before this rule.')
    await expect(result.getByRole('table')).toContainText('Storage')
    await result.getByRole('button', { name: 'blocked / no-api' }).click()
    const later = page.getByRole('listitem', { name: 'no-api' })
    await expect(later).toBeFocused()
    await expect(later).toContainText('Not reached')
    await expect(later).toContainText('Would match after the deciding rule')
  })
}

test('shows alternative outcomes and separates a known verdict from an uncertain rule', async ({
  page,
}) => {
  const rule = {
    ruleType: 'NetworkRule',
    sourceAddresses: ['*'],
    ipProtocols: ['TCP'],
    destinationPorts: ['443'],
  }
  const config = {
    id: `${policyScope}/example`,
    name: 'example',
    type: 'Microsoft.Network/firewallPolicies',
    ruleCollectionGroups: [
      {
        name: 'test',
        priority: 100,
        ruleCollections: [
          {
            name: 'web',
            priority: 100,
            action: { type: 'Allow' },
            rules: [
              { ...rule, name: 'monitor', destinationAddresses: ['AzureMonitor'] },
              {
                ...rule,
                name: 'regional-cloud',
                sourceAddresses: ['10.20.0.11'],
                destinationAddresses: ['AzureCloud.WestEurope'],
              },
              {
                ...rule,
                name: 'regional-storage-access',
                destinationAddresses: ['Storage.WestEurope'],
              },
              {
                ...rule,
                name: 'regional-database-access',
                destinationAddresses: ['Sql.WestEurope'],
              },
              { ...rule, name: 'public-site', destinationAddresses: ['203.0.113.8'] },
            ],
          },
          {
            name: 'blocked',
            priority: 200,
            action: { type: 'Deny' },
            rules: [{ ...rule, name: 'block-web', destinationAddresses: ['*'] }],
          },
        ],
      },
    ],
  }
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(JSON.stringify(config))
  await page.getByRole('button', { name: 'Load configuration' }).click()
  await fillImportedConnection(page)
  const destination = page.getByLabel('Destination IPv4 address')
  const run = page.getByRole('button', { name: 'Simulate connection' })
  const result = page.getByRole('status')
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Deny', exact: true }).click()
  await run.click()
  await expect(result).toContainText('Pass · expected Deny')
  await destination.fill('203.0.113.8')
  await run.click()
  await expect(result).toContainText('Fail · expected Deny')
  await expect(result).toContainText('Only the deciding rule is uncertain')
  await destination.fill('203.0.113.9')
  await run.click()
  await expect(result).toContainText('Unverified · expected Deny')
  await expect(result).toContainText('Allow if AzureMonitor includes 203.0.113.9')
  await expect(result).toContainText('Otherwise Deny')
  await expect(result.getByRole('heading', { name: 'Closest rules' })).toHaveCount(0)
  const otherwise = result.getByRole('button', { name: 'blocked / block-web' })
  async function checkFallback(width: number) {
    await page.setViewportSize({ width, height: 844 })
    await result.evaluate((element) => {
      element.scrollIntoView({ block: 'start' })
    })
    await expect(otherwise).toBeInViewport({ ratio: 0.99 })
  }
  await checkFallback(320)
  await checkFallback(390)
  await otherwise.click()
  await expect(page.getByRole('listitem', { name: 'block-web' })).toBeFocused()
  await expect(page.getByRole('button', { name: 'Back to test' })).toBeInViewport()
  await page.getByRole('button', { name: 'Back to test' }).click()
  await expect(page.getByRole('heading', { name: 'Test a connection' })).toBeFocused()
  await expect(destination).toBeInViewport()
  await page.getByLabel('Source IPv4 address').fill('10.20.0.11')
  await run.click()
  await expect(otherwise).toBeInViewport({ ratio: 0.99 })
  const expand = result.getByRole('button', { name: 'Show 3 more rules' })
  await expect(expand).toHaveAttribute('aria-expanded', 'false')
  await expand.click()
  await expect(result.getByRole('button', { name: 'web / regional-cloud' })).toBeVisible()
  await result.getByRole('button', { name: 'Collapse intermediate rules' }).click()
  await expect(otherwise).toBeInViewport({ ratio: 0.99 })
})

test('keeps possible outcomes prominent when only deny rules are near misses', async ({ page }) => {
  const rule = {
    ruleType: 'NetworkRule',
    sourceAddresses: ['*'],
    ipProtocols: ['TCP'],
    destinationPorts: ['443'],
  }
  const config = {
    id: `${policyScope}/example`,
    name: 'example',
    type: 'Microsoft.Network/firewallPolicies',
    ruleCollectionGroups: [
      {
        name: 'test',
        priority: 100,
        ruleCollections: [
          {
            name: 'web',
            priority: 100,
            action: { type: 'Allow' },
            rules: [{ ...rule, name: 'cloud', destinationAddresses: ['AzureCloud'] }],
          },
          {
            name: 'blocked',
            priority: 200,
            action: { type: 'Deny' },
            rules: [
              { ...rule, name: 'ssh', destinationPorts: ['22'], destinationAddresses: ['*'] },
            ],
          },
        ],
      },
    ],
  }
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(JSON.stringify(config))
  await page.getByRole('button', { name: 'Load configuration' }).click()
  await fillImportedConnection(page)
  await page.getByLabel('Destination IPv4 address').fill('203.0.113.1')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  const result = page.getByRole('status')
  await expect(result).toContainText('Allow if AzureCloud includes 203.0.113.1')
  const ssh = result.getByRole('button', { name: 'ssh · Deny' })
  await expect(ssh).toBeHidden()
  await result.getByRole('button', { name: 'Show closest rules' }).click()
  await expect(ssh).toBeVisible()
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Deny', exact: true }).click()
  await expect(result.getByRole('button', { name: 'Show closest rules' })).toHaveCount(0)
  await expect(ssh).toBeVisible()
})

test('shows a hostname near miss even when an earlier tag is unresolved', async ({ page }) => {
  const rule = {
    ruleType: 'ApplicationRule',
    sourceAddresses: ['*'],
    protocols: [{ protocolType: 'Https', port: 443 }],
  }
  const config = {
    id: `${policyScope}/example`,
    name: 'example',
    type: 'Microsoft.Network/firewallPolicies',
    ruleCollectionGroups: [
      {
        name: 'test',
        priority: 100,
        ruleCollections: [
          {
            name: 'web',
            priority: 100,
            action: { type: 'Allow' },
            rules: [
              { ...rule, name: 'updates', fqdnTags: ['ExampleTag'] },
              { ...rule, name: 'other', targetFqdns: ['*.other.test'] },
              { ...rule, name: 'media', targetFqdns: ['*.media.test'] },
              { ...rule, name: 'downloads', targetFqdns: ['*.downloads.test'] },
              { ...rule, name: 'portal', targetFqdns: ['*.example.test'] },
            ],
          },
        ],
      },
    ],
  }
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(JSON.stringify(config))
  await page.getByRole('button', { name: 'Load configuration' }).click()
  await fillImportedConnection(page)
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Allow', exact: true }).click()
  await page.getByRole('button', { name: 'Test HTTPS with a host' }).click()
  const host = page.getByLabel('Host / SNI')
  await host.fill('portal.exmple.test')
  await host.press('Enter')
  const result = page.getByRole('status')
  await expect(result).toContainText('Unverified · expected Allow')
  await expect(result).toContainText('web / updates')
  await expect(result).toContainText('Allow if ExampleTag includes portal.exmple.test')
  await expect(result.getByRole('heading', { name: 'Closest rules' })).toBeVisible()
  const nearMiss = result.getByRole('button', { name: 'Host mismatch' })
  await expect(nearMiss).toHaveCount(1)
  await expect(nearMiss).toContainText(
    'Host mismatch · tested portal.exmple.test, rule expects *.example.test',
  )
  await nearMiss.click()
  await expect(page.getByRole('listitem', { name: 'portal' })).toBeFocused()
})

test('explains an ineffective deny and lets users browse findings by type', async ({ page }) => {
  const rule = {
    name: 'permit',
    ruleType: 'NetworkRule',
    sourceAddresses: ['*'],
    destinationAddresses: ['*'],
    ipProtocols: ['TCP'],
    destinationPorts: ['*'],
  }
  const config = {
    id: `${policyScope}/example`,
    name: 'example',
    type: 'Microsoft.Network/firewallPolicies',
    ruleCollectionGroups: [
      {
        name: 'test',
        priority: 100,
        ruleCollections: [
          {
            name: 'web',
            priority: 100,
            action: { type: 'Allow' },
            rules: [
              rule,
              {
                ...rule,
                name: 'rdp',
                destinationAddresses: ['10.0.0.1'],
                destinationPorts: ['3389'],
              },
              {
                ...rule,
                name: 'ssh',
                destinationAddresses: ['10.0.0.1'],
                destinationPorts: ['22'],
              },
            ],
          },
          {
            name: 'blocked',
            priority: 200,
            action: { type: 'Deny' },
            rules: [
              {
                ...rule,
                name: 'deny-service',
                destinationAddresses: ['10.30.0.4'],
                destinationPorts: ['443'],
              },
            ],
          },
        ],
      },
    ],
  }
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(JSON.stringify(config))
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  const checks = page.getByRole('region', { name: 'Configuration checks' })
  const toggle = checks.getByRole('button', { name: 'Configuration checks' })
  const issue = checks.getByRole('button', { name: 'Deny never applies' })
  await expect(issue).toBeHidden()
  await toggle.click()
  await expect(issue).toBeVisible()
  await expect(checks.getByText('SSH from any source', { exact: true })).toBeVisible()
  const redundancy = checks.locator('summary').filter({ hasText: 'Redundant rule' })
  await expect(redundancy).not.toContainText('Needs review')
  await redundancy.click()
  const member = checks.getByRole('button', { name: 'Inspect redundant rule ssh', exact: true })
  await expect(member).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await toggle.press('Enter')
  await expect(member).toBeHidden()
  await expect(issue).toBeHidden()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.press('Space')
  await expect(member).toBeHidden()
  await issue.click()
  const list = page.getByLabel('Effective processing order')
  await expect(list.getByRole('listitem', { name: 'deny-service' })).toBeFocused()
  await list.getByRole('button', { name: 'Rule filters' }).click()
  await expect(page.getByLabel('Filter by policy')).toHaveCount(0)
  await page.getByLabel('Filter by evaluation').click()
  await page.getByRole('option', { name: 'Deny never applies' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(list).toContainText('1 of 4 rules')
  await fillImportedConnection(page)
  const result = page.getByRole('status')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(result).toContainText('deny-service would also match (Deny)')
  await expect(result.getByRole('button', { name: 'deny-service' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit connection' }).click()
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Deny', exact: true }).click()
  await expect(result).toContainText('Fail · expected Deny')
  await result.getByRole('button', { name: 'deny-service' }).click()
  const later = list.getByRole('listitem', { name: 'deny-service' })
  await expect(later).toBeFocused()
  await expect(later).toContainText('Not reached')
})

test('reruns expected outcomes after importing the same policy with changed rules', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Allow', exact: true }).click()
  const destination = page.getByLabel('Destination IPv4 address')
  await destination.fill('10.30.0.4:443')
  await destination.press('Enter')
  await expect(destination).toHaveValue('10.30.0.4')
  await expect(page.getByRole('status')).toContainText('Pass · expected Allow')
  await page.getByRole('button', { name: 'Import another configuration' }).click()
  const changed = JSON.stringify(FIREWALL_ANALYZER_EXAMPLE).replaceAll(
    '"type":"Allow"',
    '"type":"Deny"',
  )
  await page.getByLabel('Configuration text', { exact: true }).fill(changed)
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await expect(page.getByText('Previous configuration · rerun to verify')).toBeVisible()
  await page.getByRole('button', { name: 'Rerun all' }).click()
  await expect(page.getByText('0 passed · 1 failed · 1 changed')).toBeVisible()
  await expect(page.getByText('Previously Allow by configured rules')).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Fail · expected Allow')
  await expect(page.getByText('Inputs changed · Run again')).toHaveCount(0)
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Deny', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Pass · expected Deny')
  await page.getByRole('button', { name: 'Restore Deny by configured rules' }).click()
  await expect(page.getByRole('status')).toContainText('Pass · expected Deny')
})

test('clears the batch summary after a new individual simulation', async ({ page }) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  const run = page.getByRole('button', { name: 'Simulate connection' })
  await run.click()
  await page.getByLabel('Destination port', { exact: true }).fill('22')
  await run.click()
  await page.locator('summary').filter({ hasText: 'Recent tests' }).click()
  await page.getByRole('button', { name: 'Rerun all' }).click()
  await expect(page.getByText('2 rerun ·')).toBeVisible()
  await run.click()
  await expect(page.getByText('rerun ·')).toHaveCount(0)
})

test('distinguishes a platform exception from missing data and shows unchecked rules', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  await page.getByLabel('Destination IPv4 address').fill('203.0.113.8')
  await page.getByRole('button', { name: 'Test HTTPS with a host' }).click()
  await page.getByLabel('Host / SNI').fill('no-match.example.net')
  await page.getByLabel('Expected outcome').click()
  await page.getByRole('option', { name: 'Deny', exact: true }).click()
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(page.getByRole('status')).toContainText('Conditional · expected Deny')
  await page.locator('summary').filter({ hasText: 'Recent tests' }).click()
  await page.getByRole('button', { name: 'Rerun all' }).click()
  await expect(page.getByText('0 passed · 0 failed · 0 changed · 1 conditional')).toBeVisible()
  await page.getByRole('button', { name: 'Import another configuration' }).click()
  await page
    .getByLabel('Configuration text', { exact: true })
    .fill(
      JSON.stringify(FIREWALL_ANALYZER_EXAMPLE).replace(
        '"targetFqdns":["*.example.com"]',
        '"fqdnTags":["ExampleTag"]',
      ),
    )
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await page.getByRole('button', { name: '1 rule needs more data for a full comparison' }).click()
  const unchecked = page.getByRole('listitem', { name: 'allow-example-subdomains' })
  await expect(unchecked).toBeFocused()
  await expect(unchecked).toContainText('FQDN tags')
  await expect(page.getByLabel('Effective processing order')).toContainText('1 of 6 rules')
})

test('collapses policy groups independently by stage and preserves open collections', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  const list = page.getByLabel('Effective processing order')
  const network = list.getByLabel('Network collections', { exact: true })
  const global = network.getByRole('button', { name: 'Global' })
  const local = network.getByRole('button', { name: 'Local' })
  await expect(global).toContainText('organization-rules')
  await expect(local).toContainText('workload-rules')
  await network.getByText('block-ssh', { exact: true }).click()
  const rule = network.getByRole('listitem', { name: 'deny-ssh' })
  await expect(rule).toBeVisible()
  await global.press('Space')
  await expect(global).toHaveAttribute('aria-expanded', 'false')
  await expect(rule).toBeHidden()
  await expect(network.getByText('private-https', { exact: true })).toBeVisible()
  await expect(list.getByText('block-domain', { exact: true })).toBeVisible()
  await global.press('Enter')
  await expect(rule).toBeVisible()
  const collapse = list.getByRole('button', { name: 'Collapse all policy groups' })
  const expand = list.getByRole('button', { name: 'Expand all policy groups' })
  await collapse.click()
  await expect(list.locator('details[data-collection-id]:visible')).toHaveCount(0)
  await expect(global).toBeVisible()
  const search = list.getByLabel('Find a collection or rule')
  await search.fill('private-https')
  await expect(network.getByText('private-https', { exact: true })).toBeVisible()
  await collapse.click()
  await expect(local).toHaveAttribute('aria-expanded', 'false')
  await expand.click()
  await expect(local).toHaveAttribute('aria-expanded', 'true')
  await search.clear()
  await expect(global).toHaveAttribute('aria-expanded', 'false')
  await expand.click()
  await expect(list.locator('details[data-collection-id]:visible')).toHaveCount(5)
})

test('reveals a group when following a decision or a finding on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  const list = page.getByLabel('Effective processing order')
  const network = list.getByLabel('Network collections', { exact: true })
  const local = network.getByRole('button', { name: 'Local' })
  const collapse = list.getByRole('button', { name: 'Collapse all policy groups' })
  await expect(collapse).toBeVisible()
  await collapse.click()
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await expect(local).toHaveAttribute('aria-expanded', 'true')
  await local.click()
  await page.getByRole('button', { name: 'Inspect evaluation' }).click()
  await expect(network.getByRole('listitem', { name: 'allow-private-service' })).toBeFocused()
  await local.click()
  const checks = page.getByRole('region', { name: 'Configuration checks' })
  await checks.getByRole('button', { name: 'Configuration checks' }).click()
  await checks.getByRole('button', { name: 'redundant-client' }).click()
  await expect(network.getByRole('listitem', { name: 'redundant-client' })).toBeFocused()
  await expect(network.getByRole('button', { name: 'Global' })).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
})

test('keeps broad searches compact and reveals a specific match deep in a policy', async ({
  page,
}) => {
  const ruleCollections = Array.from({ length: 8 }, (_, index) => ({
    name: `web-${index}`,
    priority: 100 + index,
    action: { type: 'Allow' },
    rules: Array.from({ length: 8 }, (_rule, i) => ({
      name: `service-${index}-${i}`,
      ruleType: 'NetworkRule',
      sourceAddresses: [`10.0.${index}.0/24`],
      destinationAddresses: [`192.0.2.${i + 1}`],
      ipProtocols: ['TCP'],
      destinationPorts: ['440-450'],
    })),
  }))
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(
    JSON.stringify({
      id: `${policyScope}/web`,
      name: 'web',
      type: 'Microsoft.Network/firewallPolicies',
      ruleCollectionGroups: [{ name: 'web-apps', priority: 100, ruleCollections }],
    }),
  )
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  const search = page.getByLabel('Find a collection or rule', { exact: true })
  const list = page.getByLabel('Effective processing order')
  await search.fill('TCP 443')
  await expect(list).toContainText('64 of 64 rules')
  await expect(list.locator('details[data-collection-id][open]')).toHaveCount(0)
  await search.fill('service-7-7')
  await expect(list.getByRole('listitem', { name: 'service-7-7' })).toBeVisible()
  await expect(list).toContainText('1 of 64 rules')
  await page.getByRole('button', { name: 'Clear search' }).click()
  await page.getByLabel('Source IPv4 address').fill('10.0.7.1')
  await page.getByLabel('Destination IPv4 address').fill('192.0.2.8')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  await page.getByRole('button', { name: 'Inspect evaluation' }).click()
  const decidingRule = list.getByRole('listitem', { name: 'service-7-7' })
  await expect(decidingRule).toBeFocused()
  await expect(decidingRule).toBeInViewport({ ratio: 0.99 })
})

test('keeps warnings identifiable in grouped findings and compact rule rows', async ({ page }) => {
  const rules = Array.from({ length: 12 }, (_, index) => ({
    name: `publish-${index}`,
    ruleType: 'NetworkRule',
    sourceAddresses: ['*'],
    destinationAddresses: ['*'],
    ipProtocols: ['TCP'],
    destinationPorts: [String(8000 + index)],
  }))
  const policy = namedPolicy('example', [
    { name: 'public', priority: 100, action: { type: 'Allow' }, rules },
  ])
  await page.goto('/firewall-analyzer')
  await page.getByLabel('Configuration text', { exact: true }).fill(JSON.stringify(policy))
  await page.getByRole('button', { name: 'Load configuration' }).click()
  await fillImportedConnection(page)
  await page.getByLabel('Destination port', { exact: true }).fill('8000')
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  const decidingRule = page.getByRole('listitem', { name: 'publish-0' })
  const match = decidingRule.getByText('Match', { exact: true })
  const matchColor = await match.evaluate((el) => getComputedStyle(el).color)
  const checks = page.getByRole('region', { name: 'Configuration checks' })
  await checks.getByRole('button', { name: 'Configuration checks' }).click()
  const summary = checks.locator('summary').filter({ hasText: 'Any-to-any allow' })
  await expect.soft(summary).toContainText('Needs review')
  await summary.click()
  await checks
    .getByRole('button', { name: 'Inspect any-to-any allow publish-1', exact: true })
    .click()
  await page.getByRole('button', { name: 'Show all 12 rules' }).click()
  await expect(decidingRule.getByRole('button')).toHaveAttribute('aria-expanded', 'false')
  await expect(match).toHaveCSS('color', matchColor)
  const peer = page.getByRole('listitem', { name: 'publish-11' }).getByRole('button')
  await expect(peer).toHaveAttribute('aria-expanded', 'false')
  await expect(peer).toHaveAccessibleDescription(NEEDS_REVIEW)
  await page.getByRole('button', { name: 'Show selected rule only' }).click()
  await expect(peer).toBeHidden()
  await expect(page.getByRole('listitem', { name: 'publish-1', exact: true })).toBeVisible()
})

test('flags empty IP groups before running a test and links to the affected rules', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  const resources = FIREWALL_ANALYZER_EXAMPLE.resources.map((resource) =>
    resource['name'] === 'private-services'
      ? { ...resource, properties: { ipAddresses: [] } }
      : resource,
  )
  await page
    .getByLabel('Configuration text', { exact: true })
    .fill(JSON.stringify({ ...FIREWALL_ANALYZER_EXAMPLE, resources }))
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await page.getByRole('button', { name: 'Use destination IP group' }).click()
  const empty = page.getByRole('option', { name: 'private-services' })
  await expect(empty).toContainText('Empty IP group')
  await empty.click()
  await expect(empty).toBeVisible()
  await page.keyboard.press('Escape')
  const review = page.getByRole('region', { name: 'Configuration checks' })
  await review.getByRole('button', { name: 'Configuration checks' }).click()
  await review.getByRole('button', { name: 'Why?' }).click()
  const explanation = page.getByRole('dialog', { name: 'Rule comparison' })
  await expect(explanation).toContainText('Not compared with earlier rules')
  await expect(explanation).toContainText('Empty IP group')
  await page.keyboard.press('Escape')
  await review.getByRole('button', { name: 'Empty IP group' }).click()
  await expect(page.getByRole('listitem', { name: 'allow-private-service' })).toContainText(
    'private-services',
  )
  await page.getByRole('button', { name: 'Rule filters' }).click()
  await page.getByLabel('Filter by evaluation').click()
  await page.getByRole('option', { name: 'Needs review' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  const list = page.getByLabel('Effective processing order')
  await expect(list.getByText('allow-private-service', { exact: true })).toBeVisible()
  await expect(list.locator('details[data-collection-id]')).toHaveCount(1)
  await expect(list).toContainText('empty')
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(list.getByText('block-ssh', { exact: true })).toBeVisible()
})

test('configures and copies readable Cloud Shell commands from an accessible modal', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/logs')
  await page.getByRole('link', { name: 'Rule analyzer', exact: true }).click()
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
  await expect(page.getByRole('heading', { name: 'Rule analyzer', exact: true })).toBeVisible()
  await expect(dialog).not.toBeVisible()
  await trigger.click()
  await expect(policy).toHaveValue('*')
  await page.keyboard.press('Escape')
})

function comparisonFile(name: string, json: string) {
  return { name, mimeType: 'application/json', buffer: Buffer.from(json) }
}

test('compares independent JSON snapshots in Rules without replacing the active connection', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  await page.getByRole('button', { name: 'Simulate connection' }).click()
  const original = JSON.stringify(FIREWALL_ANALYZER_EXAMPLE)
  const updated = original
    .replace('"translatedPort":"8443"', '"translatedPort":"9443"')
    .replace('"deny-ssh"', '"block-shell"')
  const launch = page.getByRole('button', { name: 'Compare configurations' })
  await launch.click()
  const dialog = page.getByRole('dialog', { name: 'Compare configurations' })
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    dialog.getByRole('button', { name: 'Choose file' }).click(),
  ])
  await picker.setFiles(comparisonFile('updated.json', updated))
  await expect(dialog.getByText('updated.json')).toBeVisible()
  await expect(dialog.getByRole('table')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  const table = page.getByRole('region', { name: 'Configuration comparison' })
  await expect(table.getByRole('heading', { name: 'Rules', exact: true })).toBeVisible()
  await expect(table.getByRole('listitem', { name: 'block-shell' })).toHaveAttribute(
    'data-change',
    'Added',
  )
  await expect(table.getByRole('listitem', { name: 'deny-ssh' })).toHaveAttribute(
    'data-change',
    'Removed',
  )
  await expect(table.getByText('deny-private-https', { exact: true })).toBeVisible()
  await table.getByRole('button', { name: 'Removed 1' }).click()
  await expect(table.getByText('deny-ssh', { exact: true })).toBeVisible()
  await expect(table.getByText('block-shell', { exact: true })).toHaveCount(0)
  const edit = page.getByRole('button', { name: 'Edit comparison' })
  await edit.click()
  await dialog.getByRole('button', { name: 'Swap left and right' }).click()
  await dialog.getByRole('button', { name: 'Apply changes' }).click()
  await expect(table.getByRole('listitem', { name: 'block-shell' })).toHaveAttribute(
    'data-change',
    'Removed',
  )
  await table.getByRole('textbox', { name: 'Find a collection or rule' }).fill('9443')
  await table.getByRole('button', { name: 'https-inbound' }).click()
  await expect(table.getByRole('cell')).toContainText(['−9443', '+8443'])
  await page.setViewportSize({ width: 320, height: 740 })
  expect(await table.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await edit.click()
  await dialog.getByLabel('Right JSON file').setInputFiles(comparisonFile('bad.json', '{'))
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Apply changes' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Swap left and right' }).click()
  await expect(
    dialog.getByRole('region', { name: 'Left configuration' }).getByRole('alert'),
  ).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Apply changes' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(table.getByRole('cell')).toContainText(['−9443', '+8443'])
  await edit.click()
  await dialog.getByRole('button', { name: 'Discard right configuration' }).click()
  await expect(dialog.getByRole('button', { name: 'Apply changes' })).toBeDisabled()
  await dialog
    .getByLabel('Right JSON file')
    .setInputFiles(
      comparisonFile(
        'more-clients.json',
        updated
          .replace('"10.20.0.0/24"', '"10.20.0.0/24","192.0.2.99"')
          .replaceAll('"destinationPorts":["443"]', '"destinationPorts":["8443"]'),
      ),
    )
  await dialog.getByRole('button', { name: 'Apply changes' }).click()
  const affected = table.getByRole('listitem', { name: 'allow-private-service' })
  await expect(affected).toContainText('Destination ports')
  await expect(affected).toContainText('IP group changed')
  await table
    .getByRole('region', { name: 'Configuration changes' })
    .getByText('workload-clients', { exact: true })
    .click()
  await expect(table.getByText('None removed')).toBeVisible()
  await expect(table.getByText('192.0.2.99', { exact: true })).toBeVisible()
  await table.getByText('1 unchanged').click()
  await expect(table.getByText('10.20.0.0/24', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Exit comparison' }).click()
  await expectRetainedConnection(page)
  await expect(page.getByRole('status')).toContainText('allow-private-service')
})

test('separates changed resources from direct rule edits and reveals affected rules', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Use example' }).click()
  await page.getByRole('button', { name: 'Compare configurations' }).click()
  const dialog = page.getByRole('dialog', { name: 'Compare configurations' })
  const json = JSON.stringify(FIREWALL_ANALYZER_EXAMPLE)
    .replace('"10.20.0.0/24"', '"0.0.0.0/0"')
    .replace('"name":"publish-service","priority":600', '"name":"publish-service","priority":601')
  await dialog.getByLabel('Right JSON file').setInputFiles(comparisonFile('updated.json', json))
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click()
  const table = page.getByRole('region', { name: 'Configuration comparison' })
  await expect(table.getByRole('button', { name: 'Changed 0 rules · 2 other' })).toBeEnabled()
  await table.getByRole('button', { name: 'Collapse all policy groups' }).click()
  await expect(
    table.getByRole('region', { name: 'DNAT collections' }).getByRole('button', { name: 'Local' }),
  ).toContainText('1 nested change')
  await table.getByRole('button', { name: 'Changes only' }).click()
  await expect(table.locator('summary').filter({ hasText: 'publish-service' })).toContainText(
    '0 of 1 rule',
  )
  const rule = table.getByRole('listitem', { name: 'allow-private-service' })
  await expect(rule).toContainText('IP group changed')
  await rule.getByRole('button', { name: 'allow-private-service' }).click()
  await expect(rule.getByRole('cell')).toContainText(['−10.20.0.0/24', '+0.0.0.0/0'])
})

test('starts with two independent slots and keeps the full table for identical files', async ({
  page,
}) => {
  await page.goto('/firewall-analyzer')
  await page.getByRole('button', { name: 'Compare configurations' }).click()
  const dialog = page.getByRole('dialog', { name: 'Compare configurations' })
  const original = JSON.stringify(FIREWALL_ANALYZER_EXAMPLE)
  await dialog.getByLabel('Left JSON file').setInputFiles(comparisonFile('original.json', original))
  await dialog.getByLabel('Right JSON file').setInputFiles(comparisonFile('copy.json', original))
  await dialog.getByRole('button', { name: 'Discard left configuration' }).click()
  await expect(dialog.getByText('copy.json')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Compare', exact: true })).toBeDisabled()
  await dialog
    .getByRole('region', { name: 'Left configuration' })
    .getByRole('button', { name: 'Paste JSON' })
    .click()
  await dialog.getByLabel('Left JSON text').fill(original)
  await dialog.getByRole('button', { name: 'Use JSON' }).click()
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click()
  const table = page.getByRole('region', { name: 'Configuration comparison' })
  await expect(table.getByText('No configuration changes')).toBeVisible()
  await expect(table.locator('[data-collection-id]')).toHaveCount(6)
  await table.getByText('deny-private-https', { exact: true }).click()
  await expect(table.getByText('deny-private-service', { exact: true })).toBeVisible()
  await table.getByRole('button', { name: 'Collapse all policy groups' }).click()
  await expect(table.getByText('deny-private-service', { exact: true })).toBeHidden()
  await page.getByRole('button', { name: 'Exit comparison' }).click()
  await expect(page.getByRole('button', { name: 'Use example' })).toBeVisible()
})
