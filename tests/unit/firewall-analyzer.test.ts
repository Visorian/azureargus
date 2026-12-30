import { exampleConnection, simulateConnection, verification } from '../../app/utils/analyzerGroups'
import { closestRules, inspectPolicy, ruleEvidence } from '../../app/utils/analyzerInspection'
import { compareConfigurations, configurationGaps } from '../../app/utils/firewallComparison'
import {
  exampleAddress,
  exampleService,
  formatAddress,
  ipv4,
  pathFields,
  sameOutcome,
  stepsOf,
  traceConnection,
  trafficFlow,
} from '../../app/utils/trafficFlow'
import {
  addressAt,
  addressOffset,
  affectedService,
  flowChoices,
  flowGroups,
  flowSegments,
  flowSources,
  formatShare,
  initialView,
  mainStep,
  outcomeChanges,
  reachesHere,
  targetName,
} from '../../app/utils/trafficView'
import type { AnalyzerTraffic } from '../../shared/types/firewallAnalyzer'
import {
  addressRange,
  buildFirewallProcessingPlan,
  exportFirewallSnapshot,
  laterMatch,
  normalizeFirewallSnapshot,
  parseFirewallSnapshot,
  simulateFirewallTraffic,
} from '../../shared/utils/firewallAnalyzer'

const rootId =
  '/subscriptions/test/resourceGroups/firewall/providers/Microsoft.Network/firewallPolicies/base'
const childId =
  '/subscriptions/test/resourceGroups/firewall/providers/Microsoft.Network/firewallPolicies/child'
const siblingId =
  '/subscriptions/test/resourceGroups/firewall/providers/Microsoft.Network/firewallPolicies/sibling'
const ipGroupId =
  '/subscriptions/test/resourceGroups/firewall/providers/Microsoft.Network/ipGroups/clients'
const traffic: AnalyzerTraffic = {
  applicationProtocol: 'Https',
  destinationIp: '203.0.113.10',
  destinationPort: '443',
  direction: 'outbound',
  protocol: 'TCP',
  sourceIp: '10.0.0.8',
  targetFqdn: 'api.example.com',
}

function networkRule(name = 'network', overrides: Record<string, unknown> = {}) {
  return {
    name,
    ruleType: 'NetworkRule',
    sourceAddresses: ['10.0.0.0/24'],
    destinationAddresses: ['203.0.113.10'],
    destinationPorts: ['443'],
    ipProtocols: ['TCP'],
    ...overrides,
  }
}

function applicationRule(name = 'application', overrides: Record<string, unknown> = {}) {
  return {
    name,
    ruleType: 'ApplicationRule',
    sourceAddresses: ['*'],
    targetFqdns: ['*.example.com'],
    protocols: [{ protocolType: 'Https', port: 443 }],
    ...overrides,
  }
}

function collection(
  name: string,
  priority: number,
  rules: Record<string, unknown>[],
  action = 'Allow',
) {
  return { name, priority, rules, action: { type: action } }
}

function group(name: string, priority: number, ruleCollections: Record<string, unknown>[]) {
  return { name, priority, ruleCollections }
}

function policy(id: string, groups: Record<string, unknown>[], basePolicyId?: string) {
  return {
    id,
    name: id.slice(id.lastIndexOf('/') + 1),
    type: 'Microsoft.Network/firewallPolicies',
    basePolicy: basePolicyId === undefined ? undefined : { id: basePolicyId },
    ruleCollectionGroups: groups,
    threatIntelMode: 'Off',
  }
}

function evaluate(
  resources: unknown,
  targetTraffic: AnalyzerTraffic = traffic,
  selectedPolicyId = rootId,
) {
  const snapshot = normalizeFirewallSnapshot(resources)
  return simulateFirewallTraffic(
    snapshot,
    buildFirewallProcessingPlan(snapshot, selectedPolicyId),
    targetTraffic,
  )
}

function inspectFlow(collections: Record<string, unknown>[], extras: unknown[] = []) {
  const snapshot = normalizeFirewallSnapshot([
    policy(rootId, [group('ordered', 100, collections)]),
    ...extras,
  ])
  const plan = buildFirewallProcessingPlan(snapshot, rootId)
  const inspection = inspectPolicy(plan, snapshot)
  const last = inspection.collections.at(-1)?.rules.at(-1)
  assert.isDefined(last)
  const flow = trafficFlow(last, inspection.byId)
  assert.isDefined(flow)
  return { flow, plan, snapshot, target: last, byId: inspection.byId }
}

describe('traffic flow for a rule', () => {
  it('partitions overlapping sources, destinations and ports by the first deciding rule', () => {
    const { flow, snapshot, plan } = inspectFlow(
      [
        collection(
          'quarantine',
          100,
          [networkRule('isolate', { sourceAddresses: ['10.0.0.0/26'] })],
          'Deny',
        ),
        collection('exceptions', 200, [
          networkRule('hidden', { sourceAddresses: ['10.0.0.2'] }),
          networkRule('web', { sourceAddresses: ['10.0.0.0/25'], destinationPorts: ['442-443'] }),
          networkRule('api', {
            destinationAddresses: ['203.0.113.10-203.0.113.11'],
            destinationPorts: ['443-444'],
          }),
        ]),
        collection(
          'default',
          300,
          [
            networkRule('block', {
              sourceAddresses: [],
              sourceIpGroups: [ipGroupId],
              destinationAddresses: ['203.0.113.8/30'],
              destinationPorts: ['441-445'],
            }),
          ],
          'Deny',
        ),
      ],
      [
        {
          id: ipGroupId,
          name: 'clients',
          type: 'Microsoft.Network/ipGroups',
          ipAddresses: ['10.0.0.0/25', '10.0.0.128/25'],
        },
      ],
    )
    expect(flow.opposite.map((row) => row.detail.rule.name)).toStrictEqual(['web', 'api'])
    expect(flow.same.map((row) => row.detail.rule.name)).toStrictEqual(['isolate'])
    const rows = [...flow.same, ...flow.opposite, flow.here]
    for (const src of [0, 63, 64, 127, 128, 255]) {
      for (const dst of [8, 9, 10, 11]) {
        for (const port of [441, 442, 443, 444, 445]) {
          const sourceIp = `10.0.0.${src}`
          const destinationIp = `203.0.113.${dst}`
          const source = addressRange(sourceIp)?.[0]
          const destination = addressRange(destinationIp)?.[0]
          assert.isDefined(source)
          assert.isDefined(destination)
          const result = simulateFirewallTraffic(snapshot, plan, {
            ...traffic,
            sourceIp,
            destinationIp,
            destinationPort: String(port),
            applicationProtocol: 'None',
          })
          const hits = rows.flatMap((row) =>
            row.regions
              .filter(
                (r) =>
                  r.source.some(([lo, hi]) => lo <= source && source <= hi) &&
                  r.destination.some(([lo, hi]) => lo <= destination && destination <= hi) &&
                  r.service.some(([lo, hi]) => lo <= port && port <= hi),
              )
              .map(() => row.detail.rule.name),
          )
          expect(hits).toStrictEqual([
            result.trace.find((entry) => entry.status === 'match')?.ruleName,
          ])
        }
      }
    }
  })

  it('keeps ICMP separate from restricted Any ports and skips empty groups', () => {
    const { flow } = inspectFlow(
      [
        collection('web', 100, [
          networkRule('empty', {
            sourceIpGroups: [ipGroupId],
            destinationPorts: ['*'],
            ipProtocols: ['Any'],
          }),
          networkRule('web', { ipProtocols: ['Any'] }),
          networkRule('echo', { ipProtocols: ['ICMP'] }),
        ]),
        collection(
          'all',
          200,
          [networkRule('deny', { ipProtocols: ['Any'], destinationPorts: ['*'] })],
          'Deny',
        ),
      ],
      [{ id: ipGroupId, name: 'clients', type: 'Microsoft.Network/ipGroups', ipAddresses: [] }],
    )
    expect(
      flow.opposite.map((r) => r.regions.map((region) => pathFields(flow, region))),
    ).toStrictEqual([
      [[{ label: 'Via', values: ['TCP 443', 'UDP 443'] }]],
      [[{ label: 'Via', values: ['ICMP'] }]],
    ])
    expect(flow.unclear).toStrictEqual([])
  })

  it('chooses an example from usable parts of the remaining traffic only', () => {
    const { flow } = inspectFlow([
      collection('excluded', 100, [networkRule('earlier', { destinationAddresses: ['10.0.1.1'] })]),
      collection(
        'all',
        200,
        [
          networkRule('deny', {
            destinationAddresses: [
              '0.0.0.0/8',
              '10.0.1.1',
              '10.0.1.2',
              '127.0.0.0/8',
              '169.254.0.0/16',
              '224.0.0.0/3',
            ],
          }),
        ],
        'Deny',
      ),
    ])
    const [region] = flow.here.regions
    assert.isDefined(region)
    const destination = exampleAddress(region.destination)
    assert.isDefined(destination)
    expect(ipv4(destination)).toBe('10.0.1.2')
    expect(exampleService([1, 65535])).toBe(443)
    expect(exampleService([444, 65535])).toBe(444)
    const reserved = inspectFlow([
      collection('local', 100, [networkRule('loopback', { sourceAddresses: ['127.0.0.1'] })]),
    ])
    const loopback = exampleAddress(reserved.flow.input.source)
    expect(loopback).toBe(addressRange('127.0.0.1')?.[0])
  })

  it('restricts uncertainty to the possible scope and excludes private IPs from public tags', () => {
    const { flow } = inspectFlow([
      collection('web', 100, [
        networkRule('public', { destinationAddresses: ['Storage'] }),
        networkRule('missing', { sourceIpGroups: [ipGroupId], destinationAddresses: ['10.2.0.1'] }),
        networkRule('known', {
          sourceAddresses: ['10.0.0.0/25'],
          destinationAddresses: ['10.2.0.2'],
        }),
      ]),
      collection(
        'all',
        200,
        [networkRule('deny', { destinationAddresses: ['10.2.0.1', '10.2.0.2'] })],
        'Deny',
      ),
    ])
    expect(flow.unclear.map((row) => row.detail.rule.name)).toStrictEqual(['missing'])
    expect(flow.opposite.map((row) => row.detail.rule.name)).toStrictEqual(['known'])
    expect(flow.here.regions.map((r) => pathFields(flow, r))).toStrictEqual([
      [
        { label: 'From', values: ['10.0.0.128/25'] },
        { label: 'To', values: ['10.2.0.2'] },
      ],
    ])
  })

  it('separates a host from a wildcard and keeps a specific network IP conditional', () => {
    const { flow } = inspectFlow([
      collection('net', 100, [networkRule('numeric', { sourceAddresses: ['192.0.2.1'] })]),
      collection('hosts', 200, [applicationRule('api', { targetFqdns: ['api.example.com'] })]),
      collection('all', 300, [applicationRule('deny')], 'Deny'),
    ])
    expect(flow.opposite.map((row) => row.detail.rule.name)).toContain('api')
    expect(
      flow.opposite.find((row) => row.detail.rule.name === 'numeric')?.alternatives?.[0]?.detail
        .rule.name,
    ).toBe('api')
    expect(flow.unclear[0]?.detail.rule.name).toBe('numeric')
    expect(flow.here.regions.map((r) => pathFields(flow, r))).toContainEqual(
      expect.arrayContaining([{ label: 'To', values: ['*.example.com except api.example.com'] }]),
    )
  })

  it.each([
    { destinationAddresses: ['198.51.100.9'] },
    { destinationAddresses: ['AzureCloud'] },
    { destinationAddresses: [], destinationFqdns: ['files.example.org'] },
  ])('keeps both possible decisions when %o may overlap a tag', (target) => {
    const { flow } = inspectFlow([
      collection('excluded', 100, [networkRule('block first', target)], 'Deny'),
      collection('exceptions', 200, [
        networkRule('allow storage', { destinationAddresses: ['Storage'] }),
      ]),
      collection(
        'default',
        300,
        [networkRule('block all', { destinationAddresses: ['*'] })],
        'Deny',
      ),
    ])
    expect(flow.opposite).toHaveLength(0)
    expect(flow.unclear).toMatchObject([
      {
        detail: { rule: { name: 'block first' } },
        alternatives: [{ detail: { rule: { name: 'allow storage' } } }],
      },
    ])
    const paths = flow.unclear.flatMap((row) =>
      row.regions.map((region) => pathFields(flow, region)),
    )
    expect(paths).toStrictEqual([[{ label: 'To', values: ['Storage'] }]])
  })

  it('keeps an uncertain network decision attached to the affected host and port only', () => {
    const { flow } = inspectFlow([
      collection('exclude', 100, [networkRule('block IP')], 'Deny'),
      collection('exceptions', 200, [
        applicationRule('allow host', { targetFqdns: ['api.example.com'] }),
      ]),
      collection(
        'default',
        300,
        [
          applicationRule('deny', {
            sourceAddresses: ['10.0.0.0/24'],
            protocols: [
              { protocolType: 'Https', port: 443 },
              { protocolType: 'Http', port: 80 },
            ],
          }),
        ],
        'Deny',
      ),
    ])
    const decisions = flow.unclear.map((row) => row.alternatives?.at(-1)?.detail.rule.name)
    expect(decisions).toContain('allow host')
    expect(flow.here.regions.map((r) => pathFields(flow, r))).toStrictEqual([
      [{ label: 'Via', values: ['HTTP 80'] }],
    ])
  })

  it('recognizes full coverage by a parent tag and distinguishes translated endpoints', () => {
    const { flow } = inspectFlow([
      collection('web', 100, [networkRule('storage', { destinationAddresses: ['Storage'] })]),
      collection(
        'all',
        200,
        [networkRule('regional', { destinationAddresses: ['Storage.WestEurope'] })],
        'Deny',
      ),
    ])
    expect(flow.opposite[0]?.detail.rule.name).toBe('storage')
    expect(flow.here.regions).toStrictEqual([])
    const first = {
      ...networkRule('first'),
      ruleType: 'NatRule',
      translatedAddress: '10.0.0.1',
      translatedPort: '443',
    }
    const { flow: nat } = inspectFlow([
      collection(
        'publish',
        100,
        [first, { ...first, name: 'other', translatedAddress: '10.0.0.2' }],
        'Dnat',
      ),
    ])
    expect(nat.opposite[0]?.detail.translation).toBe('10.0.0.1:443')
    expect(nat.here.regions).toStrictEqual([])
  })
})

function address(value: string) {
  const range = addressRange(value)
  assert.isDefined(range)
  return range[0]
}

describe('traffic split and trace', () => {
  const layered = [
    collection(
      'quarantine',
      100,
      [
        networkRule('isolate', {
          sourceAddresses: ['10.0.0.0/27'],
          destinationPorts: ['22', '443'],
        }),
      ],
      'Deny',
    ),
    collection('deploy', 200, [networkRule('release', { sourceAddresses: ['10.0.0.0/25'] })]),
    collection('health', 300, [
      networkRule('probe', {
        sourceAddresses: ['10.0.0.128/27'],
        destinationAddresses: [],
        destinationFqdns: ['status.example'],
      }),
    ]),
    collection('admin', 400, [networkRule('block', { destinationPorts: ['22', '443'] })], 'Deny'),
  ]

  it('counts each source once for the selected destination and service', () => {
    const { flow, target } = inspectFlow(layered)
    const view = initialView(flow)
    expect(view.service).toBe(443)
    const sources = flowSources(target)[0]?.ranges ?? []
    const groups = flowGroups(flow, sources, view.destination, view.service)
    expect(
      groups.map(({ branch, count, slices }) => [
        branch,
        count,
        slices.flatMap(({ source }) => source.map((range) => formatAddress(range))),
      ]),
    ).toStrictEqual([
      ['opposite', 96, ['10.0.0.32–10.0.0.127']],
      ['conflict', 32, ['10.0.0.128/27']],
      ['same', 32, ['10.0.0.0/27']],
      ['here', 96, ['10.0.0.160–10.0.0.255']],
    ])
    expect(flowSegments(groups).map(({ branch }) => branch)).toStrictEqual([
      'same',
      'opposite',
      'conflict',
      'here',
    ])
    expect(
      flowGroups(flow, sources, view.destination, 22).map(({ branch, count }) => [branch, count]),
    ).toStrictEqual([
      ['same', 32],
      ['here', 224],
    ])
  })

  it('offers scopes only where decisions change and merges overlapping sources', () => {
    const { flow, target } = inspectFlow(
      [
        collection('web', 100, [
          networkRule('one host', {
            destinationAddresses: ['10.2.0.9'],
            destinationPorts: ['443'],
          }),
        ]),
        collection(
          'all',
          200,
          [
            networkRule('deny', {
              sourceAddresses: ['10.0.0.0/24', '10.8.0.0/30'],
              sourceIpGroups: [ipGroupId],
              destinationAddresses: ['10.2.0.0/16'],
              destinationPorts: ['*'],
            }),
          ],
          'Deny',
        ),
      ],
      [
        {
          id: ipGroupId,
          name: 'clients',
          type: 'Microsoft.Network/ipGroups',
          ipAddresses: ['10.0.0.128/25', '10.8.0.2-10.8.0.5'],
        },
      ],
    )
    const [all, clients] = flowSources(target)
    assert.isDefined(all)
    expect(all.ranges.map((range) => formatAddress(range))).toStrictEqual([
      '10.0.0.0/24',
      '10.8.0.0–10.8.0.5',
    ])
    expect(clients?.label).toBe('clients')
    expect(addressAt(all.ranges, 256)).toBe(address('10.8.0.0'))
    expect(addressOffset(all.ranges, address('10.8.0.5'))).toBe(261)
    const targets = flowChoices(flow, all.ranges)
    expect(targets.map(({ range, branch }) => [formatAddress(range), branch])).toStrictEqual([
      ['10.2.0.0–10.2.0.8', 'here'],
      ['10.2.0.9', 'opposite'],
      ['10.2.0.10–10.2.255.255', 'here'],
    ])
    const services = (destination: string) =>
      flowChoices(flow, all.ranges, address(destination)).map(({ range }) => range)
    expect(services('10.2.0.9')).toStrictEqual([
      [1, 442],
      [443, 443],
      [444, 65535],
    ])
    expect(services('10.2.0.10')).toStrictEqual([[1, 65535]])
    const outside = flowSources(target).find(({ label }) => label === '10.8.0.0/30')
    assert.isDefined(outside)
    expect(flowChoices(flow, outside.ranges)).toHaveLength(1)
  })

  it('traces the same first match as the analyzer and previews a missing rule', () => {
    const { flow, plan, snapshot, target, byId } = inspectFlow(layered)
    const statuses = { 'no-match': 'miss', match: 'match', unknown: 'possible', skipped: 'empty' }
    const destination = address('203.0.113.10')
    for (const sourceIp of ['10.0.0.8', '10.0.0.64', '10.0.0.140', '10.0.0.200']) {
      for (const service of [22, 443]) {
        const { trace } = simulateFirewallTraffic(snapshot, plan, {
          ...traffic,
          sourceIp,
          destinationPort: String(service),
          applicationProtocol: 'None',
        })
        const { steps } = traceConnection(flow, {
          source: address(sourceIp),
          destination,
          service,
        })
        expect(
          steps.filter((step) => step.status !== 'unreached').map((step) => step.status),
        ).toStrictEqual(trace.map((entry) => statuses[entry.status]))
      }
    }
    const at = { source: address('10.0.0.64'), destination, service: 443 }
    expect(traceConnection(flow, { ...at, service: 22 }).steps[1]?.misses).toStrictEqual(['port'])
    expect(traceConnection(flow, at).branch).toBe('opposite')
    const release = flow.opposite[0]?.detail
    assert.isDefined(release)
    const preview = trafficFlow(target, byId, release)
    assert.isDefined(preview)
    const result = traceConnection(preview, at)
    expect(result.branch).toBe('here')
    expect(result.steps.map((step) => step.status)).toStrictEqual([
      'miss',
      'omitted',
      'miss',
      'match',
    ])
    expect(traceConnection(flow, at).branch).toBe('opposite')
  })

  it('does not report a bypass through a target that an earlier rule already missed', () => {
    const { flow } = inspectFlow([
      collection('first', 100, [networkRule('block', { destinationAddresses: ['Sql'] })], 'Deny'),
      collection('second', 200, [networkRule('allow', { destinationAddresses: ['Sql'] })]),
      collection('last', 300, [networkRule('deny')], 'Deny'),
    ])
    const differing = flow.unclear.flatMap((row) =>
      stepsOf(row).filter((step) => !sameOutcome(step, flow.here)),
    )
    expect(differing).toStrictEqual([])
  })

  it('excludes a repeated IP from possible tag matches in both the split and trace', () => {
    const { flow, target, byId } = inspectFlow([
      collection('first', 100, [networkRule('block IP')], 'Deny'),
      collection('second', 200, [
        networkRule('repeat IP'),
        networkRule('other IP', {
          sourceAddresses: ['10.0.0.0/28'],
          destinationAddresses: ['198.51.100.7'],
        }),
      ]),
      collection(
        'last',
        300,
        [networkRule('block storage', { destinationAddresses: ['Storage', '198.51.100.7'] })],
        'Deny',
      ),
    ])
    const [destination] = flow.names.keys()
    assert.isDefined(destination)
    const groups = flowGroups(flow, flow.input.source, destination, 443)
    expect(groups.map(({ branch, count }) => [branch, count])).toStrictEqual([
      ['conflict', 16],
      ['unclear', 240],
    ])
    const at = { source: address('10.0.0.1'), destination, service: 443 }
    const result = traceConnection(flow, at)
    expect(result.steps.map(({ status }) => status)).toStrictEqual([
      'possible',
      'miss',
      'possible',
      'match',
    ])
    expect(result.steps[1]?.misses).toStrictEqual(['earlier target'])
    const preview = trafficFlow(target, byId, result.steps[0]?.detail)
    assert.isDefined(preview)
    expect(traceConnection(preview, at).steps[1]?.status).toBe('possible')
  })

  it('removes only the IP ranges ruled out for the current host and source', () => {
    const { flow } = inspectFlow([
      collection(
        'first',
        100,
        [
          networkRule('low', { destinationAddresses: ['203.0.113.0/25'] }),
          networkRule('high', {
            sourceAddresses: ['10.0.0.0/25'],
            destinationAddresses: ['203.0.113.128/25'],
          }),
        ],
        'Deny',
      ),
      collection('second', 200, [
        networkRule('whole', { destinationAddresses: ['203.0.113.0/24'] }),
      ]),
      collection('last', 300, [applicationRule('block host')], 'Deny'),
    ])
    const [destination] = flow.names.keys()
    assert.isDefined(destination)
    const at = { destination, service: initialView(flow).service }
    const trace = (source: string) => traceConnection(flow, { ...at, source: address(source) })
    expect(trace('10.0.0.1').branch).toBe('unclear')
    expect(trace('10.0.0.129').branch).toBe('conflict')
  })

  it('keeps a host match conditional when the rule also restricts its address', () => {
    const { flow } = inspectFlow([
      collection('web', 100, [
        applicationRule('pinned', { destinationAddresses: ['203.0.113.10'] }),
      ]),
      collection('all', 200, [applicationRule('deny')], 'Deny'),
    ])
    expect(flow.opposite).toStrictEqual([])
    expect(flow.unclear.map((row) => row.detail.rule.name)).toStrictEqual(['pinned'])
  })

  it('moves to an affected service only when the current one shows no problem', () => {
    const wide = { destinationAddresses: ['203.0.113.0/24'], destinationPorts: ['22', '80', '443'] }
    const { flow } = inspectFlow([
      collection('exceptions', 100, [
        networkRule('web'),
        networkRule('ssh', { destinationAddresses: ['203.0.113.20'], destinationPorts: ['22'] }),
        networkRule('status', {
          destinationAddresses: ['203.0.113.20'],
          destinationPorts: ['80'],
          sourceAddresses: ['10.0.0.0/25'],
        }),
      ]),
      collection('all', 200, [networkRule('deny', wide)], 'Deny'),
    ])
    const move = (host: string, service: number) =>
      affectedService(flow, flow.input.source, address(host), service)
    expect(move('203.0.113.20', 443)).toBe(22)
    expect(move('203.0.113.20', 80)).toBe(80)
    expect(move('203.0.113.30', 443)).toBe(443)
  })

  it('separates a rule that nothing reaches from one that a single service never reaches', () => {
    const ports = { destinationPorts: ['22', '443'] }
    const deny = collection('admin', 200, [networkRule('block', ports)], 'Deny')
    const rowsAt = (flow: ReturnType<typeof inspectFlow>['flow'], service: number) =>
      flowGroups(flow, flow.input.source, address('203.0.113.10'), service).flatMap(({ slices }) =>
        slices.map(({ row }) => row),
      )
    const all = (flow: ReturnType<typeof inspectFlow>['flow']) => [flow.here, ...flow.unclear]
    const { flow: partial } = inspectFlow([collection('web', 100, [networkRule('allow')]), deny])
    expect(reachesHere(partial, rowsAt(partial, 443))).toBe(false)
    expect(reachesHere(partial, rowsAt(partial, 22))).toBe(true)
    expect(reachesHere(partial, all(partial))).toBe(true)
    const { flow: covered } = inspectFlow([
      collection('any', 100, [networkRule('allow', ports)]),
      deny,
    ])
    expect(reachesHere(covered, all(covered))).toBe(false)
    // Both outcomes of this conditional path end at an earlier rule.
    const { flow: conditional } = inspectFlow([
      collection('maybe', 100, [
        networkRule('probe', { destinationAddresses: [], destinationFqdns: ['status.example'] }),
      ]),
      collection('first', 150, [networkRule('early', ports)], 'Deny'),
      deny,
    ])
    const rows = rowsAt(conditional, 443)
    expect(rows.map((row) => stepsOf(row).length)).toStrictEqual([2])
    expect(reachesHere(conditional, rows)).toBe(false)
  })

  it('blames the rule that changes the outcome and names the condition of a DNS target', () => {
    const { flow, target, byId } = inspectFlow([
      collection(
        'cloud',
        100,
        [networkRule('block', { destinationAddresses: ['AzureCloud'] })],
        'Deny',
      ),
      collection('storage', 200, [networkRule('allow', { destinationAddresses: ['Storage'] })]),
      collection('last', 300, [networkRule('deny', { destinationAddresses: ['*'] })], 'Deny'),
    ])
    const storage = [...flow.names].find(([, name]) => name === 'serviceTag:storage')?.[0]
    assert.isDefined(storage)
    const at = { source: address('10.0.0.8'), destination: storage, service: 443 }
    const deciding = traceConnection(flow, at).steps.filter(
      ({ status }) => status === 'possible' || status === 'match',
    )
    const culprit = mainStep(deciding, flow.here)
    expect(culprit?.detail.rule.name).toBe('allow')
    expect(traceConnection(flow, at).branch).toBe('conflict')
    const preview = trafficFlow(target, byId, culprit?.detail)
    assert.isDefined(preview)
    expect(traceConnection(preview, at).branch).toBe('unclear')

    const { flow: named } = inspectFlow([
      collection('health', 100, [
        networkRule('probe', { destinationAddresses: [], destinationFqdns: ['status.example'] }),
      ]),
      collection('last', 200, [networkRule('deny', { destinationAddresses: ['*'] })], 'Deny'),
    ])
    const host = address('203.0.113.10')
    expect(targetName(named, [host, host])).toBe(
      '203.0.113.10 unless status.example resolves to it',
    )
  })

  it('steps to the addresses on both sides of each outcome change', () => {
    const { flow } = inspectFlow(layered)
    const groups = flowGroups(flow, flow.input.source, address('203.0.113.10'), 443)
    const at = (host: string) => outcomeChanges(flowSegments(groups), address(host))
    const near = (host: string) =>
      [at(host).previous, at(host).next].map((ip) => (ip === undefined ? ip : ipv4(ip)))
    expect(near('10.0.0.0')).toStrictEqual([undefined, '10.0.0.32'])
    expect(near('10.0.0.64')).toStrictEqual(['10.0.0.31', '10.0.0.128'])
    expect(near('10.0.0.255')).toStrictEqual(['10.0.0.159', undefined])
    expect(at('192.0.2.1')).toStrictEqual({})
  })

  it('never rounds a small or incomplete share to nothing or everything', () => {
    expect(formatShare(1, 2 ** 32)).toBe('<0.1%')
    expect(formatShare(2 ** 32 - 1, 2 ** 32)).toBe('>99.9%')
    expect(formatShare(96, 256)).toBe('37.5%')
  })
})

describe('configuration checks and connection evidence', () => {
  it.each([
    { protocols: ['Any'], ports: ['1-65535'] },
    { protocols: ['TCP', 'UDP'], ports: ['*'] },
    { protocols: ['TCP'], ports: ['*'] },
    { protocols: ['UDP'], ports: ['1025-65535', '1-1024'] },
  ])(
    'recognizes full port access for $protocols on $ports between large networks',
    ({ protocols, ports }) => {
      const snapshot = normalizeFirewallSnapshot(
        policy(rootId, [
          group('rules', 100, [
            collection('open', 100, [
              networkRule('all-services', {
                ipProtocols: protocols,
                destinationPorts: ports,
                sourceAddresses: ['10.0.0.0/8'],
                destinationAddresses: ['10.0.0.0/8'],
              }),
            ]),
          ]),
        ]),
      )
      const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
      expect(inspection.findings.map((item) => item.title)).toStrictEqual(['All ports allowed'])
    },
  )

  it.each([
    {
      target: 'AzureCloud',
      ports: ['*'],
      protocols: ['Any'],
      title: 'All ports from any source',
      reason: 'service tag',
    },
    {
      target: 'AzureCloud.WestEurope',
      ports: ['22'],
      protocols: ['TCP'],
      title: 'SSH from any source',
      reason: 'service tag',
    },
    {
      target: 'jump.example.org',
      ports: ['22'],
      protocols: ['TCP'],
      title: 'SSH from any source',
      reason: 'DNS cache',
    },
    {
      target: 'db.example.org',
      ports: ['3389'],
      protocols: ['TCP'],
      title: 'RDP from any source',
      reason: 'DNS cache',
    },
    {
      target: 'Storage',
      ports: ['1-1024', '1025-65535'],
      protocols: ['UDP'],
      title: 'All ports from any source',
      reason: 'service tag',
    },
  ])(
    'checks known access to $target without claiming to resolve it',
    ({ target, ports, protocols, title, reason }) => {
      const dynamic = networkRule('dynamic', {
        sourceAddresses: ['*'],
        destinationPorts: ports,
        ipProtocols: protocols,
        ...(target.endsWith('.org')
          ? { destinationAddresses: [], destinationFqdns: [target] }
          : { destinationAddresses: [target] }),
      })
      const snapshot = normalizeFirewallSnapshot(
        policy(rootId, [
          group('rules', 100, [
            collection('open', 100, [dynamic]),
            collection(
              'block',
              200,
              [
                { ...dynamic, name: 'denied' },
                networkRule('static', { destinationPorts: ports, ipProtocols: protocols }),
              ],
              'Deny',
            ),
          ]),
        ]),
      )
      const plan = buildFirewallProcessingPlan(snapshot, rootId)
      const inspection = inspectPolicy(plan, snapshot)
      expect(inspection.checked).toBe(2)
      expect(inspection.priorityCount).toBe(2)
      expect(inspection.findings.map((item) => item.title)).toStrictEqual([
        title,
        'Deny never applies',
      ])
      expect(inspection.findings[1]?.detail.rule.name).toBe('denied')
      expect(inspection.findings[0]?.reason).toContain(target)
      expect(inspection.findings[0]?.detail.limit?.reason).toContain(reason)
      const result = simulateFirewallTraffic(snapshot, plan, {
        ...traffic,
        applicationProtocol: 'None',
        destinationPort: ports[0] === '3389' ? '3389' : '22',
        protocol: protocols[0] === 'UDP' ? 'UDP' : 'TCP',
      })
      expect(result.verdict).toBe('Indeterminate')
    },
  )

  it('checks all ports to dynamic destinations at the same source threshold as static networks', () => {
    const wide = {
      sourceAddresses: ['10.0.0.0/8'],
      destinationPorts: ['*'],
      destinationAddresses: ['AzureCloud'],
    }
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('open', 100, [
            networkRule('cloud', { ...wide, ipProtocols: ['Any'] }),
            networkRule('dns', {
              ...wide,
              destinationAddresses: [],
              destinationFqdns: ['jump.example.org'],
            }),
            networkRule('mixed', { ...wide, destinationAddresses: ['10.1.0.0/24', 'AzureCloud'] }),
            networkRule('boundary', {
              ...wide,
              sourceAddresses: ['192.0.2.0/25', '192.0.2.128/25'],
              ipProtocols: ['UDP'],
              destinationPorts: ['1-65535'],
            }),
            networkRule('below', { ...wide, sourceAddresses: ['192.0.2.0-192.0.2.254'] }),
            networkRule('gap', { ...wide, destinationPorts: ['1-79', '81-65535'] }),
          ]),
          collection('blocked', 200, [networkRule('deny', wide)], 'Deny'),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.checked).toBe(2)
    expect(inspection.priorityCount).toBe(5)
    expect(inspection.findings.map((item) => item.detail.rule.name)).toStrictEqual([
      'cloud',
      'dns',
      'mixed',
      'boundary',
      'gap',
      'deny',
    ])
    expect(inspection.counts.get('All ports allowed')).toBe(4)
    expect(inspection.counts.get('Redundant rule')).toBe(1)
    expect(inspection.counts.get('Deny never applies')).toBe(1)
    const reasons = inspection.findings.map((item) => item.reason)
    expect(reasons[0]).toContain('16,777,216 source addresses to AzureCloud')
    expect(reasons[1]).toContain('jump.example.org')
    expect(reasons[2]).toContain('10.1.0.0/24 and AzureCloud')
    expect(reasons[2]).not.toContain('256 destination addresses')
    expect(reasons[3]).toContain('256 source addresses to AzureCloud')
  })

  it('summarizes all targets for all-port and management warnings', () => {
    const destinations = {
      sourceAddresses: ['*'],
      destinationAddresses: ['Storage.WestEurope', 'AzureCloud'],
    }
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('open', 100, [
            networkRule('all', { ...destinations, destinationPorts: ['*'] }),
            networkRule('ssh', { ...destinations, destinationPorts: ['22'] }),
            networkRule('rdp', {
              ...destinations,
              destinationFqdns: ['host.example.org'],
              destinationPorts: ['3389'],
            }),
          ]),
        ]),
      ]),
    )
    const { findings } = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(findings[0]?.reason).toContain('Storage.WestEurope and AzureCloud')
    expect(findings[1]?.reason).toContain('Storage.WestEurope and AzureCloud')
    expect(findings[2]?.title).toBe('Redundant rule')
    expect(findings[3]?.reason).toContain('Storage.WestEurope and 2 more')
  })

  it('keeps unresolved sources, restricted ports and mixed target lists distinct from wildcards', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('open', 100, [
            networkRule('unknown-source', {
              sourceAddresses: ['VirtualNetwork'],
              destinationPorts: ['22'],
            }),
            networkRule('udp', {
              sourceAddresses: ['*'],
              destinationAddresses: ['Storage'],
              destinationPorts: ['22'],
              ipProtocols: ['UDP'],
            }),
            networkRule('limited', {
              sourceAddresses: ['*'],
              destinationAddresses: ['Storage'],
              destinationPorts: ['443'],
            }),
            networkRule('mixed', {
              sourceAddresses: ['*'],
              destinationAddresses: ['203.0.113.10', 'AzureCloud'],
              destinationPorts: ['3389'],
            }),
            networkRule('static', { destinationPorts: ['3389'] }),
          ]),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.checked).toBe(1)
    expect(inspection.findings.map(({ detail, title }) => [detail.rule.name, title])).toStrictEqual(
      [['mixed', 'RDP from any source']],
    )
  })

  it('recognizes denies covered for every possible destination without resolving the target', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('web', 100, [
          collection('open', 100, [
            networkRule('all destinations', { destinationAddresses: ['*'] }),
          ]),
          collection(
            'blocked',
            200,
            [
              networkRule('cloud', { destinationAddresses: ['AzureCloud'] }),
              networkRule('dns', {
                destinationAddresses: [],
                destinationFqdns: ['blocked.example.org'],
              }),
              networkRule('mixed', { destinationAddresses: ['192.0.2.1', 'Storage'] }),
            ],
            'Deny',
          ),
          collection(
            'applications',
            300,
            [
              applicationRule('category', {
                sourceAddresses: ['10.0.0.0/25'],
                targetFqdns: [],
                webCategories: ['Sports'],
              }),
            ],
            'Deny',
          ),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const inspection = inspectPolicy(plan, snapshot)
    expect(inspection.checked).toBe(5)
    expect(inspection.counts.get('Deny never applies')).toBe(4)
    expect(
      inspection.findings.every((finding) => finding.earlier?.[0]?.name === 'all destinations'),
    ).toBe(true)
    expect(inspection.findings.every((finding) => finding.detail.limit === undefined)).toBe(true)
    expect(inspection.findings[0]?.reason).toContain('every destination')
    const result = simulateFirewallTraffic(snapshot, plan, traffic)
    expect(result.verdict).toBe('Allow')
    expect(result.trace.map((entry) => entry.ruleName)).toStrictEqual(['all destinations'])
  })

  it('checks categories against every host only when the application, source and port are covered', () => {
    const dynamic = { targetFqdns: [], webCategories: ['Sports'] }
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('web', 100, [
          collection('open', 100, [
            applicationRule('all hosts', { targetFqdns: ['*'], sourceAddresses: ['10.0.0.0/24'] }),
          ]),
          collection(
            'blocked',
            200,
            [
              applicationRule('category', { ...dynamic, sourceAddresses: ['10.0.0.1'] }),
              applicationRule('more sources', dynamic),
              applicationRule('another port', {
                ...dynamic,
                sourceAddresses: ['10.0.0.1'],
                protocols: [{ protocolType: 'Https', port: 8443 }],
              }),
              applicationRule('another protocol', {
                ...dynamic,
                sourceAddresses: ['10.0.0.1'],
                protocols: [{ protocolType: 'Http', port: 443 }],
              }),
            ],
            'Deny',
          ),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.checked).toBe(2)
    expect(inspection.findings.map((item) => item.title)).toStrictEqual([
      'All hosts allowed',
      'Deny never applies',
      'Deny partly covered',
    ])
    expect(inspection.findings[1]?.detail.rule.name).toBe('category')
    expect(inspection.findings[2]?.detail.rule.name).toBe('more sources')
    expect(inspection.findings[1]?.reason).toContain('every host')
  })

  it('only uses a mixed unresolved target to cover a matching name, not unrelated addresses', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('web', 100, [
          collection('open', 100, [
            networkRule('one destination'),
            networkRule('dynamic wildcard', { destinationAddresses: ['*', 'AzureCloud'] }),
          ]),
          collection(
            'block',
            200,
            [
              networkRule('tag', { destinationAddresses: ['AzureCloud'] }),
              networkRule('dns', {
                destinationAddresses: [],
                destinationFqdns: ['blocked.example.org'],
              }),
              networkRule('other', { destinationAddresses: ['203.0.113.11'] }),
            ],
            'Deny',
          ),
          collection('apps', 300, [applicationRule('partial')]),
          collection(
            'restrict',
            400,
            [applicationRule('category', { targetFqdns: [], webCategories: ['Sports'] })],
            'Deny',
          ),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings.map((item) => item.detail.rule.name)).toStrictEqual(['tag'])
    expect(inspection.checked).toBe(4)
  })

  it('keeps target exclusions when a wildcard does not cover all inputs or inputs are unknown', () => {
    const tag = { destinationAddresses: ['AzureCloud'] }
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('open', 100, [
            networkRule('every destination', { destinationAddresses: ['*'] }),
          ]),
          collection(
            'block',
            200,
            [
              networkRule('source', { ...tag, sourceAddresses: ['10.0.0.0/23'] }),
              networkRule('mixed source', {
                ...tag,
                sourceAddresses: ['10.0.0.1', 'VirtualNetwork'],
              }),
              networkRule('geo', { ...tag, sourceGeoLocations: ['US'] }),
              networkRule('unknown port', { ...tag, destinationPorts: ['443', 'unsupported'] }),
              networkRule('more ports', { ...tag, destinationPorts: ['443', '8443'] }),
              networkRule('other protocol', { ...tag, ipProtocols: ['UDP'] }),
              networkRule('region', {
                sourceAddresses: ['*'],
                destinationAddresses: [],
                destinationGeoLocations: ['CA'],
              }),
            ],
            'Deny',
          ),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings.map((item) => [item.detail.rule.name, item.title])).toStrictEqual([
      ['source', 'Deny partly covered'],
      ['more ports', 'Deny partly covered'],
      ['region', 'Deny partly covered'],
    ])
    const region = inspection.findings.find((item) => item.detail.rule.name === 'region')
    expect(region?.earlier?.[0]?.name).toBe('every destination')
    expect(region?.detail.limit?.label).toBe('Checked only against rules for any destination')
    expect(inspection.checked).toBe(1)
  })

  it('favors definite later matches and only suggests uncertain targets after a failed expectation', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('open', 100, [networkRule('all', { destinationAddresses: ['*'] })]),
          collection(
            'blocked',
            200,
            [
              networkRule('source-unknown', { sourceAddresses: ['VirtualNetwork'] }),
              networkRule('other-port', {
                destinationAddresses: ['Storage'],
                destinationPorts: ['80'],
              }),
              networkRule('tag', { destinationAddresses: ['AzureCloud'] }),
              networkRule('confirmed'),
            ],
            'Deny',
          ),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const result = simulateFirewallTraffic(snapshot, plan, traffic)
    const match = laterMatch(plan.collections, result, traffic, [], 'Deny')
    expect(match?.ruleName).toBe('confirmed')
    expect(match?.unresolved).toBeUndefined()
    const other = { ...traffic, destinationIp: '203.0.113.11' }
    const allowed = simulateFirewallTraffic(snapshot, plan, other)
    expect(laterMatch(plan.collections, allowed, other, [], 'Any')).toBeUndefined()
    expect(laterMatch(plan.collections, allowed, other, [], 'Deny')).toMatchObject({
      ruleName: 'tag',
      unresolved: { condition: 'AzureCloud includes 203.0.113.11' },
    })
  })

  it.each([
    ['Allow', 'Deny'],
    ['Deny', 'Allow'],
  ] as const)(
    'finds the later opposite match for a certain %s verdict with an uncertain deciding rule',
    (action, opposite) => {
      const snapshot = normalizeFirewallSnapshot(
        policy(rootId, [
          group('rules', 100, [
            collection(
              'first',
              100,
              [networkRule('tag', { destinationAddresses: ['Storage'] })],
              action,
            ),
            collection(
              'other',
              200,
              [networkRule('unrelated', { destinationPorts: ['80'] })],
              opposite,
            ),
            collection('fallback', 300, [networkRule('service')], action),
            collection('last', 400, [networkRule('later')], opposite),
          ]),
        ]),
      )
      const plan = buildFirewallProcessingPlan(snapshot, rootId)
      const result = simulateFirewallTraffic(snapshot, plan, traffic)
      expect(result).toMatchObject({ cause: 'unresolved-rule', verdict: action })
      for (const expected of [opposite, 'Any'] as const) {
        expect(laterMatch(plan.collections, result, traffic, [], expected)).toMatchObject({
          collectionId: plan.collections[3]?.id,
          ruleName: 'later',
          ruleIndex: 0,
        })
      }
      expect(result.trace.map((entry) => entry.ruleName)).toStrictEqual([
        'tag',
        'unrelated',
        'service',
      ])
    },
  )

  it('keeps later-match hints out of an indeterminate verdict and a default fallback', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection(
            'first',
            100,
            [networkRule('tag', { destinationAddresses: ['Storage'] })],
            'Deny',
          ),
          collection('service', 200, [networkRule('service')]),
          collection('last', 300, [networkRule('later')], 'Deny'),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const uncertain = simulateFirewallTraffic(snapshot, plan, traffic)
    expect(uncertain.verdict).toBe('Indeterminate')
    expect(laterMatch(plan.collections, uncertain, traffic, [], 'Deny')).toBeUndefined()
    const other = {
      ...traffic,
      destinationIp: '203.0.113.11',
      applicationProtocol: 'None' as const,
    }
    const fallback = simulateFirewallTraffic(snapshot, plan, other)
    expect(fallback).toMatchObject({ cause: 'unresolved-rule', verdict: 'Deny' })
    expect(laterMatch(plan.collections, fallback, other, [], 'Allow')).toBeUndefined()
  })

  it('flags every port to one server from a very large source network', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('servers', 100, [
            networkRule('one server', { sourceAddresses: ['10.0.0.0/8'], destinationPorts: ['*'] }),
          ]),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings[0]?.title).toBe('All ports allowed')
    expect(inspection.findings[0]?.reason).toContain('16,777,216 source addresses to 203.0.113.10')
  })

  it('distinguishes all ports from management access, port gaps and overlapping small ranges', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('open', 100, [
            networkRule('any-client', {
              sourceAddresses: ['*'],
              destinationAddresses: ['10.1.0.0/16'],
              destinationPorts: ['*'],
            }),
            networkRule('split', {
              sourceAddresses: ['10.2.0.0/25', '10.2.0.128/25'],
              destinationAddresses: ['10.3.0.0/16'],
              destinationPorts: ['*'],
            }),
            networkRule('gap', {
              destinationAddresses: ['10.4.0.0/16'],
              destinationPorts: ['1-79', '81-65535'],
            }),
            networkRule('small', {
              sourceAddresses: ['10.5.0.0/25', '10.5.0.0/25'],
              destinationAddresses: ['10.6.0.0/16'],
              destinationPorts: ['*'],
            }),
          ]),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings.map((item) => [item.detail.rule.name, item.title])).toStrictEqual([
      ['any-client', 'All ports allowed'],
      ['any-client', 'SSH and RDP from any source'],
      ['split', 'All ports allowed'],
    ])
    expect(inspection.priorityCount).toBe(2)
  })

  it.each([
    'api.exmple.test',
    'api.exampel.test',
    'api.exomple.test',
    'api.exammple.test',
    'api.example.tes',
  ])('ranks the near wildcard domain first for %s without changing matching', (targetFqdn) => {
    const names = [
      '*.updates.test',
      '*.containers.test',
      '*.storage.test',
      '*.code.test',
      '*.example.test',
    ]
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('web', 100, [
          collection(
            'hosts',
            100,
            names.map((name) => applicationRule(name, { targetFqdns: [name] })),
          ),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const connection = { ...traffic, targetFqdn }
    const result = simulateFirewallTraffic(snapshot, plan, connection)
    expect(result.cause).toBe('infrastructure')
    expect(
      closestRules(inspectPolicy(plan, snapshot), result, connection, 'Allow')[0]?.entry.ruleName,
    ).toBe('*.example.test')
  })

  it('flags unrestricted access between networks without treating individual hosts as broad ranges', () => {
    const unrestricted = {
      ipProtocols: ['Any'],
      destinationPorts: ['*'],
      sourceAddresses: ['10.0.0.0/16'],
      destinationAddresses: ['10.1.0.0/16'],
    }
    const snapshot = normalizeFirewallSnapshot([
      policy(rootId, [
        group('rules', 100, [
          collection('clients', 100, [
            networkRule('between-networks', unrestricted),
            networkRule('group-range', {
              ...unrestricted,
              sourceAddresses: [],
              sourceIpGroups: [ipGroupId],
              destinationAddresses: ['10.2.0.0-10.2.0.255'],
            }),
            networkRule('single-client', { ...unrestricted, sourceAddresses: ['192.0.2.1'] }),
            networkRule('single-server', { ...unrestricted, destinationAddresses: ['192.0.2.5'] }),
            networkRule('https', {
              ...unrestricted,
              destinationAddresses: ['10.3.0.0/16'],
              destinationPorts: ['443'],
            }),
            networkRule('ping', {
              ...unrestricted,
              destinationAddresses: ['10.4.0.0/16'],
              ipProtocols: ['ICMP'],
            }),
          ]),
          collection(
            'blocked',
            200,
            [networkRule('deny', { ...unrestricted, destinationAddresses: ['10.5.0.0/16'] })],
            'Deny',
          ),
        ]),
      ]),
      {
        id: ipGroupId,
        name: 'clients',
        type: 'Microsoft.Network/ipGroups',
        ipAddresses: ['192.0.2.0/24'],
      },
    ])
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings.map((item) => [item.detail.rule.name, item.title])).toStrictEqual([
      ['between-networks', 'All ports and protocols allowed'],
      ['group-range', 'All ports and protocols allowed'],
    ])
    expect(inspection.priorityCount).toBe(2)
  })

  it('ranks adjacent network ranges above unrelated rules and only suggests DNAT for relevant traffic', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection(
            'publish',
            100,
            [
              {
                ...networkRule('incoming', {
                  sourceAddresses: ['*'],
                  destinationAddresses: ['192.0.2.1'],
                }),
                ruleType: 'NatRule',
                translatedAddress: '10.0.0.2',
                translatedPort: '443',
              },
            ],
            'DNAT',
          ),
          collection('clients', 200, [
            networkRule('unrelated', {
              sourceAddresses: ['172.16.0.0/16'],
              destinationAddresses: ['10.10.0.0/16'],
            }),
            networkRule('all sources', {
              sourceAddresses: ['*'],
              destinationAddresses: ['10.9.0.1'],
            }),
            networkRule('nearby', {
              sourceAddresses: ['10.0.1.0/24'],
              destinationAddresses: ['203.0.114.0-203.0.114.255'],
            }),
          ]),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const inspection = inspectPolicy(plan, snapshot)
    const connection = { ...traffic, applicationProtocol: 'None' as const }
    const result = simulateFirewallTraffic(snapshot, plan, connection)
    expect(
      closestRules(inspection, result, connection, 'Allow').map((row) => row.entry.ruleName),
    ).toStrictEqual(['nearby', 'all sources', 'unrelated'])
    const inbound = { ...connection, direction: 'inbound' as const }
    const attempt = simulateFirewallTraffic(snapshot, plan, inbound)
    expect(closestRules(inspection, attempt, inbound, 'DNAT')[0]?.entry.ruleName).toBe('incoming')
  })

  it('finds an effective earlier allow even after a disjoint deny and ignores a blocked overlap', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('network', 100, [
          collection(
            'excluded',
            100,
            [networkRule('first', { sourceAddresses: ['10.0.0.0/26'] })],
            'Deny',
          ),
          collection('clients', 200, [
            networkRule('already blocked', { sourceAddresses: ['10.0.0.0/26', '192.0.2.0/24'] }),
            networkRule('other clients', { sourceAddresses: ['10.0.0.64/26'] }),
            networkRule('previously allowed', { sourceAddresses: ['10.0.0.64/27'] }),
          ]),
          collection('blocked', 300, [networkRule('last')], 'Deny'),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const affected = inspectPolicy(plan, snapshot).findings.find(
      (item) => item.detail.rule.name === 'last',
    )
    expect(affected).toMatchObject({
      title: 'Deny partly covered',
      earlier: [{ name: 'other clients' }],
    })
    expect(
      simulateFirewallTraffic(snapshot, plan, { ...traffic, sourceIp: '10.0.0.65' }).verdict,
    ).toBe('Allow')
    expect(simulateFirewallTraffic(snapshot, plan, traffic).verdict).toBe('Deny')
  })

  it('flags a network allow that preempts an application deny for only some sources', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('web', 100, [
          collection('net', 100, [
            networkRule('udp', { ipProtocols: ['UDP'], destinationAddresses: ['*'] }),
            networkRule('web', { destinationAddresses: ['*'] }),
          ]),
          collection(
            'hosts',
            200,
            [
              applicationRule('blocked'),
              applicationRule('other port', { protocols: [{ protocolType: 'Http', port: 80 }] }),
            ],
            'Deny',
          ),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    expect(inspectPolicy(plan, snapshot).findings).toMatchObject([
      {
        title: 'Deny partly covered',
        earlier: [{ name: 'web' }],
        detail: { rule: { name: 'blocked' } },
      },
    ])
    expect(simulateFirewallTraffic(snapshot, plan, traffic).verdict).toBe('Allow')
    expect(
      simulateFirewallTraffic(snapshot, plan, { ...traffic, sourceIp: '192.0.2.1' }).verdict,
    ).toBe('Deny')
  })

  it('prefers a close hostname even when the last label is misspelled', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('https', 100, [
          collection('hosts', 100, [
            applicationRule('other', { targetFqdns: ['updates.test.com'] }),
            applicationRule('intended', { targetFqdns: ['api.example.com'] }),
          ]),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const typo = { ...traffic, targetFqdn: 'api.example.con' }
    const result = simulateFirewallTraffic(snapshot, plan, typo)
    expect(closestRules(inspectPolicy(plan, snapshot), result, typo)[0]?.entry.ruleName).toBe(
      'intended',
    )
  })

  it('identifies the closest pattern when a rule contains many hostnames', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('web', 100, [
          collection('hosts', 100, [
            applicationRule('many', {
              targetFqdns: ['*.other.test', '*.media.test', '*.example.test'],
            }),
          ]),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const connection = { ...traffic, targetFqdn: 'api.exmple.test' }
    const result = simulateFirewallTraffic(snapshot, plan, connection)
    const rules = closestRules(inspectPolicy(plan, snapshot), result, connection, 'Allow')
    expect(rules[0]?.misses[0]?.expected).toBe('*.example.test (+2 more)')
  })

  it('prioritizes the expected action and specific address matches for a wrong port', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('web', 100, [
          collection(
            'blocked',
            100,
            [networkRule('unrelated deny', { destinationPorts: ['22'] })],
            'Deny',
          ),
          collection('permitted', 200, [
            networkRule('any', { sourceAddresses: ['*'], destinationAddresses: ['*'] }),
            networkRule('same endpoints'),
            networkRule('protocol only', {
              sourceAddresses: ['10.99.0.0/16'],
              destinationAddresses: ['192.0.2.1'],
              destinationPorts: ['53'],
            }),
          ]),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const changed = { ...traffic, applicationProtocol: 'None' as const, destinationPort: '8080' }
    const result = simulateFirewallTraffic(snapshot, plan, changed)
    expect(
      closestRules(inspectPolicy(plan, snapshot), result, changed, 'Allow').map(
        (row) => row.entry.ruleName,
      ),
    ).toStrictEqual(['same endpoints', 'any'])
  })

  it.each([
    ['2222', '22', 'SSH'],
    ['33389', '3389', 'RDP'],
    ['22', '22', 'SSH'],
    ['22', '3389', 'RDP'],
  ])(
    'checks DNAT on TCP %s for unrestricted access to port %s (%s)',
    (published, translatedPort, service) => {
      const nat = networkRule('public', {
        ruleType: 'NatRule',
        sourceAddresses: ['*'],
        destinationPorts: [published],
        translatedFqdn: 'backend.example.org',
        translatedAddress: ' ',
        translatedPort,
      })
      const snapshot = normalizeFirewallSnapshot(
        policy(rootId, [
          group('inbound', 100, [
            collection(
              'publish',
              100,
              [
                nat,
                {
                  ...nat,
                  name: 'restricted',
                  sourceAddresses: ['192.0.2.0/24'],
                  destinationAddresses: ['203.0.113.11'],
                },
                { ...nat, name: 'web', translatedPort: '443', destinationPorts: ['8443'] },
              ],
              'Dnat',
            ),
          ]),
        ]),
      )
      const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
      expect(inspection.checked).toBe(3)
      expect(inspection.findings).toMatchObject([
        {
          title: `${service} from any source`,
          detail: { translation: `backend.example.org:${translatedPort}`, priority: true },
        },
      ])
      expect(inspection.findings[0]?.reason).toContain(
        `TCP ${published} to ${service} (${translatedPort})`,
      )
    },
  )

  it('explains management ports inside DNAT ranges and distinguishes very large sources from any source', () => {
    const nat = networkRule('range', {
      ruleType: 'NatRule',
      sourceAddresses: ['*'],
      destinationPorts: ['3000-4000'],
      translatedPort: '443',
      translatedAddress: '10.0.0.4',
    })
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection(
            'publish',
            100,
            [
              nat,
              {
                ...nat,
                name: 'large',
                sourceAddresses: ['0.0.0.0/1'],
                destinationPorts: ['443'],
                translatedPort: '3389',
              },
            ],
            'Dnat',
          ),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings[0]?.reason).toContain('RDP (3389)')
    expect(inspection.findings[1]?.title).toBe('RDP from a broad source range')
    expect(inspection.findings[1]?.reason).toContain('2,147,483,648 source addresses')
    expect(inspection.priorityCount).toBe(2)
  })

  it('recognizes all UDP ports from any source even for a single destination', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('allow', 100, [
            networkRule('wide', {
              sourceAddresses: ['*'],
              destinationPorts: ['*'],
              ipProtocols: ['UDP'],
            }),
          ]),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings.map((item) => item.title)).toStrictEqual([
      'All ports from any source',
    ])
    expect(inspection.findings[0]?.reason).toContain('203.0.113.10')
  })

  it('distinguishes overlapping translations, covered hosts and application traffic intercepted by network rules', () => {
    const nat = {
      ...networkRule('first'),
      ruleType: 'NatRule',
      translatedAddress: '10.0.0.2',
      translatedPort: '443',
    }
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('web', 100, [
          collection(
            'nat',
            100,
            [
              nat,
              { ...nat, name: 'other', translatedAddress: '10.0.0.3' },
              { ...nat, name: 'disjoint', sourceAddresses: ['192.0.2.1'] },
            ],
            'Dnat',
          ),
          collection('net', 200, [networkRule('network', { destinationAddresses: ['*'] })]),
          collection('hosts', 300, [applicationRule('wildcard')]),
          collection(
            'blocked',
            400,
            [
              applicationRule('exact', { targetFqdns: ['api.example.com'] }),
              applicationRule('other', {
                targetFqdns: ['another.test'],
                sourceAddresses: ['10.0.0.1'],
              }),
              applicationRule('different', { targetFqdns: ['otherexample.com'] }),
              applicationRule('dynamic', { targetFqdns: [], fqdnTags: ['test'] }),
            ],
            'Deny',
          ),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings.map((item) => [item.detail.rule.name, item.title])).toStrictEqual([
      ['other', 'DNAT conflict'],
      ['exact', 'Deny never applies'],
      ['other', 'Deny never applies'],
      ['different', 'Deny partly covered'],
      ['dynamic', 'Deny partly covered'],
    ])
  })

  it('requires gap-free combined coverage and flags management ports accessible from anywhere', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('network', 100, [
          collection('first', 100, [
            networkRule('low', { sourceAddresses: ['10.0.0.0/25'] }),
            networkRule('high', { sourceAddresses: ['10.0.0.128/25'] }),
            networkRule('rdp', { sourceAddresses: ['*'], destinationPorts: ['3389'] }),
            networkRule('wide', {
              sourceAddresses: ['192.0.2.1'],
              destinationAddresses: ['*'],
              destinationPorts: ['*'],
            }),
          ]),
          collection(
            'second',
            200,
            [networkRule('full'), networkRule('gap', { sourceAddresses: ['10.0.0.0/23'] })],
            'Deny',
          ),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings.map((item) => item.title)).toStrictEqual([
      'RDP from any source',
      'All ports to any destination',
      'Deny never applies',
      'Deny partly covered',
    ])
    expect(inspection.findings[3]?.detail.rule.name).toBe('gap')
    expect(inspection.groups[0]?.first.detail.rule.name).toBe('full')
    expect(inspection.findings[2]?.earlier?.map((item) => item.name)).toStrictEqual(['low', 'high'])
    expect(inspection.findings[3]?.earlier?.map((item) => item.name)).toStrictEqual(['low', 'high'])
    expect(inspection.findings[3]?.reason).toContain('low and high')
  })

  it('omits unrelated domains while preserving relevant host and port suggestions', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('web', 100, [
          collection('other', 100, [networkRule('network', { destinationPorts: ['80'] })]),
          collection('hosts', 200, [
            applicationRule('other', { targetFqdns: ['web.other.test'] }),
            applicationRule('shared-prefix', { targetFqdns: ['api.unrelated.com'] }),
            applicationRule('close', { targetFqdns: ['web.example.com'] }),
          ]),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const result = simulateFirewallTraffic(snapshot, plan, traffic)
    expect(
      closestRules(inspectPolicy(plan, snapshot), result, traffic).map((row) => row.entry.ruleName),
    ).toStrictEqual(['close', 'network'])
  })

  it('explains full coverage across inherited collections without flagging partial overlaps', () => {
    const snapshot = normalizeFirewallSnapshot([
      policy(rootId, [
        group('first', 500, [
          collection(
            'shared',
            400,
            [networkRule('parent', { destinationPorts: ['400-500'] })],
            'Deny',
          ),
        ]),
      ]),
      policy(
        childId,
        [
          group('second', 100, [
            collection(
              'repeated',
              100,
              [networkRule('same', { destinationPorts: ['400-500'] })],
              'Deny',
            ),
            collection('apps', 200, [
              networkRule('subset', { sourceAddresses: [], sourceIpGroups: [ipGroupId] }),
              networkRule('partial', { destinationPorts: ['450-600'] }),
              networkRule('other-protocol', { ipProtocols: ['UDP'] }),
              networkRule('dynamic', { destinationFqdns: ['test.example'] }),
              networkRule('tag', { destinationAddresses: ['Storage'] }),
              networkRule('broad', { sourceAddresses: ['*'], destinationAddresses: ['*'] }),
            ]),
          ]),
        ],
        rootId,
      ),
      {
        id: ipGroupId,
        name: 'clients',
        type: 'Microsoft.Network/ipGroups',
        ipAddresses: ['10.0.0.8'],
      },
    ])
    const plan = buildFirewallProcessingPlan(snapshot, childId)
    const inspection = inspectPolicy(plan, snapshot)
    expect(inspection.findings.map((item) => [item.detail.rule.name, item.title])).toStrictEqual([
      ['same', 'Duplicate rule'],
      ['subset', 'Allow never applies'],
      ['broad', 'Any-to-any allow'],
    ])
    expect(inspection.findings[1]?.earlier).toStrictEqual([
      {
        name: 'parent',
        collectionId: plan.collections[0]?.id,
        ruleIndex: 0,
      },
    ])
    expect(inspection.checked).toBe(6)
  })

  it('excludes missing and empty IP groups from coverage and distinguishes ICMP from port-limited Any', () => {
    const snapshot = normalizeFirewallSnapshot([
      policy(rootId, [
        group('rules', 100, [
          collection('network', 100, [
            networkRule('missing', { sourceIpGroups: [`${ipGroupId}-missing`] }),
            networkRule('empty', { sourceIpGroups: [ipGroupId] }),
            networkRule('ports', { ipProtocols: ['Any'] }),
            networkRule('ping', { ipProtocols: ['ICMP'], destinationPorts: ['*'] }),
          ]),
        ]),
      ]),
      { id: ipGroupId, name: 'clients', type: 'Microsoft.Network/ipGroups', ipAddresses: [] },
    ])
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings.map((item) => item.title)).toStrictEqual([
      'Missing IP group',
      'Empty IP group',
    ])
    expect(inspection.checked).toBe(2)
  })

  it('associates same-name rules with their own conditions and ranks near misses by failed checks', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('web', 100, [
            networkRule('test', { destinationPorts: ['8443'], sourceAddresses: ['192.0.2.1'] }),
            networkRule('test', { sourceAddresses: [], sourceIpGroups: [ipGroupId] }),
          ]),
        ]),
      ]),
    )
    snapshot.ipGroups.push({ id: ipGroupId, name: 'clients', addresses: ['10.0.0.1', '10.0.0.8'] })
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const inspection = inspectPolicy(plan, snapshot)
    const { trace } = simulateFirewallTraffic(snapshot, plan, traffic)
    expect(trace.map((entry) => [entry.ruleIndex, entry.status])).toStrictEqual([
      [0, 'no-match'],
      [1, 'match'],
    ])
    const decision = trace[1]
    if (!decision) {
      throw new Error('Expected the second rule to decide the connection')
    }
    expect(ruleEvidence(inspection, decision, traffic)?.checks).toContainEqual(
      expect.objectContaining({ field: 'Source', expected: 'clients · 10.0.0.8', status: 'match' }),
    )
    const changed = { ...traffic, destinationPort: '80' }
    const denied = simulateFirewallTraffic(snapshot, plan, changed)
    expect(
      closestRules(inspection, denied, changed).map((row) =>
        row.misses.map((check) => check.field),
      ),
    ).toStrictEqual([['Port'], ['Source', 'Port']])
  })
})

describe('firewall policy imports and processing order', () => {
  it('combines pasted CLI and REST documents and roundtrips them as ARM resources', () => {
    const rawPolicy = {
      ...policy(rootId, []),
      ruleCollectionGroups: [{ id: `${rootId}/ruleCollectionGroups/egress` }],
    }
    const rawGroup = {
      id: `${rootId}/ruleCollectionGroups/egress`,
      name: 'egress',
      type: 'Microsoft.Network/firewallPolicies/ruleCollectionGroups',
      properties: group('egress', 100, [
        collection('allow-clients', 100, [
          networkRule('group-rule', {
            sourceAddresses: [],
            sourceIpGroups: [ipGroupId.toUpperCase()],
          }),
        ]),
      ]),
    }
    const rawIpGroup = {
      id: ipGroupId,
      name: 'clients',
      type: 'Microsoft.Network/ipGroups',
      properties: { ipAddresses: ['10.0.0.8-10.0.0.12'] },
    }
    const snapshot = parseFirewallSnapshot(
      `${JSON.stringify(rawPolicy)}\n${JSON.stringify({ value: [rawGroup] })}\n${JSON.stringify([rawIpGroup])}`,
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId.toUpperCase())

    expect(plan.complete).toBe(true)
    expect(plan.incompleteReasons).toStrictEqual([])
    expect(plan.collections[0]?.inherited).toBe(false)
    expect(simulateFirewallTraffic(snapshot, plan, traffic).verdict).toBe('Allow')
    const reimported = parseFirewallSnapshot(JSON.stringify(exportFirewallSnapshot(snapshot)))
    expect(reimported.ipGroups).toStrictEqual(snapshot.ipGroups)
    expect(
      simulateFirewallTraffic(reimported, buildFirewallProcessingPlan(reimported, rootId), traffic)
        .verdict,
    ).toBe('Allow')
  })

  it('preserves the selected child ID across adjacent documents and a snapshot roundtrip', () => {
    const child = {
      selectedPolicyId: childId.toUpperCase(),
      resources: [policy(childId, [], rootId)],
    }
    const snapshot = parseFirewallSnapshot(
      `${JSON.stringify(policy(rootId, []))}\n${JSON.stringify(child)}`,
    )
    expect(snapshot.selectedPolicyId).toBe(childId)
    const reimported = parseFirewallSnapshot(JSON.stringify(exportFirewallSnapshot(snapshot)))
    expect(reimported.selectedPolicyId).toBe(childId)
  })

  it.each([null, '', 1, childId, 'base'])(
    'rejects invalid or absent selected policies (%s)',
    (selectedPolicyId) => {
      expect(() =>
        normalizeFirewallSnapshot({ selectedPolicyId, resources: [policy(rootId, [])] }),
      ).toThrow('selectedPolicyId')
    },
  )

  it('rejects conflicting selections in pasted bundles', () => {
    expect(() =>
      normalizeFirewallSnapshot([
        { selectedPolicyId: rootId, resources: [policy(rootId, [])] },
        { selectedPolicyId: childId, resources: [policy(childId, [])] },
      ]),
    ).toThrow('selectedPolicyId')
  })

  it.each([
    {},
    { id: '' },
    { id: ipGroupId },
    { id: 'invalid' },
    { id: "[parameters('base')]" },
    42,
  ])('rejects malformed base policy references (%j)', (basePolicy) => {
    expect(() => normalizeFirewallSnapshot({ ...policy(childId, []), basePolicy })).toThrow(
      'basePolicy',
    )
  })

  it('rejects conflicting parent IDs', () => {
    expect(() =>
      normalizeFirewallSnapshot({
        ...policy(childId, [], rootId),
        basePolicyId: siblingId,
      }),
    ).toThrow('basePolicy')
  })

  it('rejects a policy name that conflicts with its full ID', () => {
    expect(() => normalizeFirewallSnapshot({ ...policy(rootId, []), name: 'child' })).toThrow(
      'Policy name',
    )
  })

  it('does not resolve a full base policy ID by the name of an unscoped ARM resource', () => {
    const snapshot = normalizeFirewallSnapshot([
      { type: 'Microsoft.Network/firewallPolicies', name: 'base', ruleCollectionGroups: [] },
      policy(childId, [], rootId),
    ])
    expect(buildFirewallProcessingPlan(snapshot, childId).complete).toBe(false)
  })

  it.each([
    { id: `${childId}/ruleCollectionGroups/egress` },
    { name: 'child/egress' },
    { id: `${rootId}/ruleCollectionGroups/other` },
    { policyId: childId },
  ])('rejects conflicting ownership or identity on nested groups (%j)', (conflict) => {
    expect(() =>
      normalizeFirewallSnapshot(policy(rootId, [{ ...group('egress', 100, []), ...conflict }])),
    ).toThrow('collection group')
  })

  it.each([{ id: `${childId}/ruleCollectionGroups/egress` }, { name: 'egress' }])(
    'rejects foreign or incomplete references even when a local group has the same name (%j)',
    (reference) => {
      expect(() =>
        normalizeFirewallSnapshot([
          policy(rootId, [reference]),
          { id: `${rootId}/ruleCollectionGroups/egress`, ...group('egress', 100, []) },
        ]),
      ).toThrow('collection group')
    },
  )

  it('distinguishes typed references from nested ARM definitions and matches IDs case-insensitively', () => {
    const id = `${rootId}/ruleCollectionGroups/egress`
    const snapshot = normalizeFirewallSnapshot({
      ...policy(rootId, [
        { id: id.toUpperCase(), type: 'Microsoft.Network/firewallPolicies/ruleCollectionGroups' },
      ]),
      resources: [
        { type: 'ruleCollectionGroups', name: 'egress', properties: group('egress', 100, []) },
      ],
    })
    expect(buildFirewallProcessingPlan(snapshot, rootId).complete).toBe(true)
  })

  it('associates nested and fully qualified ARM template group names', () => {
    const snapshot = normalizeFirewallSnapshot({
      resources: [
        {
          type: 'Microsoft.Network/firewallPolicies',
          name: 'base',
          properties: { threatIntelMode: 'Off' },
          resources: [
            {
              type: 'ruleCollectionGroups',
              name: 'nested',
              properties: group('nested', 200, [collection('nested-allow', 100, [networkRule()])]),
            },
          ],
        },
        {
          type: 'Microsoft.Network/firewallPolicies/ruleCollectionGroups',
          name: 'base/other',
          properties: group('other', 300, [collection('other-allow', 100, [networkRule()])]),
        },
      ],
    })
    const plan = buildFirewallProcessingPlan(snapshot, 'Microsoft.Network/firewallPolicies/base')
    expect(plan.complete).toBe(false)
    expect(plan.collections.map((item) => item.name)).toStrictEqual(['nested-allow', 'other-allow'])
    expect(
      simulateFirewallTraffic(snapshot, plan, { ...traffic, applicationProtocol: 'None' }).verdict,
    ).toBe('Indeterminate')
  })

  it('orders type before ancestry, group before collection, and excludes sibling and inherited DNAT collections', () => {
    const nat = {
      ...networkRule('translate'),
      ruleType: 'NatRule',
      translatedAddress: '10.1.0.5',
      translatedPort: '443',
    }
    const snapshot = normalizeFirewallSnapshot({
      policies: [
        policy(rootId, [
          group('base-low', 600, [
            collection('base-network', 800, [networkRule()]),
            collection('base-app', 100, [applicationRule()]),
            collection('base-nat', 500, [nat], 'Dnat'),
          ]),
          group('base-high', 100, [collection('base-network-first', 500, [networkRule()])]),
        ]),
        policy(
          childId,
          [
            group('child-low', 200, [collection('child-second', 100, [networkRule()])]),
            group('child-high', 100, [
              collection('child-third', 500, [networkRule()]),
              collection('child-first', 200, [networkRule()]),
              collection('child-nat', 100, [nat], 'Dnat'),
            ]),
          ],
          rootId,
        ),
        policy(
          siblingId,
          [group('sibling', 100, [collection('sibling-network', 100, [networkRule()])])],
          rootId,
        ),
      ],
    })
    const plan = buildFirewallProcessingPlan(snapshot, childId)
    expect(plan.collections.map((item) => item.name)).toStrictEqual([
      'child-nat',
      'base-network-first',
      'base-network',
      'child-first',
      'child-third',
      'child-second',
      'base-app',
    ])
    expect(plan.warnings).toContain(
      'DNAT collection base-nat in base is not inherited by a child policy.',
    )
    expect(plan.policyChain.map((item) => item.id)).toStrictEqual([rootId, childId])
  })

  it('marks a missing ancestor indeterminate when the selected policy has a complete group list', () => {
    const snapshot = normalizeFirewallSnapshot(policy(childId, [], rootId))
    const plan = buildFirewallProcessingPlan(snapshot, childId)
    expect(plan.complete).toBe(false)
    expect(plan.incompleteReasons).toStrictEqual([
      expect.stringContaining(`Base policy ${rootId} is missing.`),
    ])
    const result = simulateFirewallTraffic(snapshot, plan, {
      ...traffic,
      applicationProtocol: 'None',
    })
    expect(result).toMatchObject({
      cause: 'incomplete-policy',
      verdict: 'Indeterminate',
    })
    expect(result.summary).toContain(`Base policy ${rootId} is missing.`)
  })

  it('preserves missing collection group references through export without a missing ancestor', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [group('present', 100, []), { id: `${rootId}/ruleCollectionGroups/missing` }]),
    )
    const reimported = parseFirewallSnapshot(JSON.stringify(exportFirewallSnapshot(snapshot)))
    for (const current of [snapshot, reimported]) {
      const plan = buildFirewallProcessingPlan(current, rootId)
      expect(plan.complete).toBe(false)
      expect(plan.incompleteReasons).toStrictEqual([
        expect.stringContaining('Collection groups for base are incomplete.'),
      ])
      const result = simulateFirewallTraffic(current, plan, {
        ...traffic,
        applicationProtocol: 'None',
      })
      expect(result).toMatchObject({
        cause: 'incomplete-policy',
        verdict: 'Indeterminate',
      })
      expect(result.summary).toContain('Collection groups for base are incomplete.')
    }
  })

  it.each([undefined, []])(
    'keeps undeclared standalone groups indeterminate across export with references %j',
    (ruleCollectionGroups) => {
      const snapshot = normalizeFirewallSnapshot([
        {
          id: rootId,
          name: 'base',
          type: 'Microsoft.Network/firewallPolicies',
          properties: { threatIntelMode: 'Off', ruleCollectionGroups },
        },
        {
          id: `${rootId}/ruleCollectionGroups/allow-only`,
          ...group('allow-only', 200, [collection('allow', 100, [networkRule()])]),
        },
      ])
      const reimported = parseFirewallSnapshot(JSON.stringify(exportFirewallSnapshot(snapshot)))
      for (const current of [snapshot, reimported]) {
        const plan = buildFirewallProcessingPlan(current, rootId)
        const result = simulateFirewallTraffic(current, plan, {
          ...traffic,
          applicationProtocol: 'None',
        })
        expect(result).toMatchObject({
          cause: 'incomplete-policy',
          verdict: 'Indeterminate',
        })
        expect(result.summary).toContain('Collection groups for base are incomplete.')
        expect(plan.complete).toBe(false)
      }
    },
  )

  it('marks nested base policies indeterminate, matching the Azure hierarchy constraint', () => {
    const grandchildId = `${childId}-nested`
    const snapshot = normalizeFirewallSnapshot([
      policy(rootId, []),
      policy(childId, [], rootId),
      policy(
        grandchildId,
        [group('allow', 100, [collection('allow', 100, [networkRule()])])],
        childId,
      ),
    ])
    const plan = buildFirewallProcessingPlan(snapshot, grandchildId)
    expect(plan.complete).toBe(false)
    expect(plan.incompleteReasons).toStrictEqual([expect.stringContaining('nests base policies')])
    expect(plan.warnings.join(' ')).toContain('nests base policies')
    const result = simulateFirewallTraffic(snapshot, plan, traffic)
    expect(result).toMatchObject({
      cause: 'incomplete-policy',
      verdict: 'Indeterminate',
    })
    expect(result.summary).toContain('nests base policies')
  })

  it('rejects ambiguous imports and invalid rules and detects inheritance cycles', () => {
    expect(() => parseFirewallSnapshot('Name Priority\nbase 100')).toThrow('Expected JSON')
    expect(() => parseFirewallSnapshot('{"policies":[')).toThrow('Incomplete JSON')
    expect(() =>
      normalizeFirewallSnapshot(
        policy(rootId, [group('invalid', 100, [collection('bad', 99, [networkRule()])])]),
      ),
    ).toThrow('priority')
    expect(() =>
      normalizeFirewallSnapshot(
        policy(rootId, [
          group('invalid', 100, [collection('mixed', 100, [networkRule(), applicationRule()])]),
        ]),
      ),
    ).toThrow('single supported rule type')
    expect(() =>
      normalizeFirewallSnapshot(
        policy(rootId, [
          group('invalid', 100, [
            {
              ...collection('unsupported', 100, [
                networkRule('new-type', { ruleType: 'UnknownRule' }),
              ]),
              ruleType: 'Network',
            },
          ]),
        ]),
      ),
    ).toThrow('unsupported ruleType')
    const snapshot = normalizeFirewallSnapshot([
      policy(rootId, [], childId),
      policy(childId, [], rootId),
    ])
    const plan = buildFirewallProcessingPlan(snapshot, childId)
    expect(plan.complete).toBe(false)
    expect(plan.incompleteReasons).toStrictEqual([expect.stringContaining('cycle')])
    expect(plan.warnings.join(' ')).toContain('cycle')
  })
})

describe('IP group connections', () => {
  const destinations = `${ipGroupId}-targets`
  const exception = `${ipGroupId}-special`
  const input = {
    ...traffic,
    applicationProtocol: 'None',
    sourceIp: '',
    destinationIp: '',
    sourceGroup: ipGroupId,
    destinationGroup: destinations,
  } as const

  it('counts unique pairs across both ranges and keeps the deciding exception traceable', () => {
    const snapshot = normalizeFirewallSnapshot([
      policy(rootId, [
        group('rules', 100, [
          collection(
            'exceptions',
            100,
            [
              networkRule('restricted', {
                sourceAddresses: [],
                sourceIpGroups: [`${exception.toUpperCase()}/`],
                destinationAddresses: ['203.0.113.10-203.0.113.11'],
              }),
            ],
            'Deny',
          ),
          collection('normal', 200, [
            networkRule('rest', { sourceAddresses: ['*'], destinationAddresses: ['*'] }),
          ]),
        ]),
      ]),
      { id: ipGroupId, ipAddresses: ['10.0.0.0/30', '10.0.0.1'] },
      { id: destinations, ipAddresses: ['203.0.113.8-203.0.113.11', '203.0.113.9'] },
      { id: exception, ipAddresses: ['10.0.0.2'] },
    ])
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const result = simulateConnection(snapshot, plan, input)
    assert('paths' in result)
    expect(result.totals.get('Allow')).toBe(14n)
    expect(result.totals.get('Deny')).toBe(2n)
    expect(verification(result, 'Allow')).toBe('Fail')
    const denied = result.paths.find((path) => path.rule === 'restricted')
    assert.isDefined(denied)
    expect(simulateFirewallTraffic(snapshot, plan, exampleConnection(input, denied)).verdict).toBe(
      'Deny',
    )
  })

  it('only splits groups on address conditions relevant to this connection', () => {
    const rules = Array.from({ length: 64 }, (_, index) => ({
      sourceAddresses: [`10.0.0.${index}`],
      destinationAddresses: [`10.0.0.${index}`],
    }))
    const snapshot = normalizeFirewallSnapshot([
      policy(rootId, [
        group('rules', 100, [
          collection(
            'ssh',
            100,
            rules.map((addresses, i) =>
              networkRule(`ssh-${i}`, { ...addresses, destinationPorts: ['22'] }),
            ),
          ),
          collection(
            'dns',
            200,
            rules.map((addresses, i) =>
              networkRule(`udp-${i}`, { ...addresses, ipProtocols: ['UDP'] }),
            ),
          ),
          collection(
            'web',
            300,
            rules.map((addresses, i) => applicationRule(`web-${i}`, addresses)),
          ),
        ]),
      ]),
      { id: ipGroupId, ipAddresses: ['10.0.0.0/8'] },
    ])
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const groups = { ...input, destinationGroup: ipGroupId }
    const result = simulateConnection(snapshot, plan, groups)
    assert('paths' in result)
    expect(result.totals.get('Deny')).toBe(2n ** 48n)
    const https = simulateConnection(snapshot, plan, { ...groups, applicationProtocol: 'Https' })
    assert('paths' in https)
    expect(https.totals.get('Indeterminate')).toBe(2n ** 48n)
    expect(https.paths).toHaveLength(65)
  })

  it('excludes disjoint and skipped rules before counting address combinations', () => {
    const rules = Array.from({ length: 64 }, (_, i) => {
      const inside = [`10.0.0.${i}`]
      const outside = [`192.168.0.${i}`]
      return [
        networkRule(`from-outside-${i}`, {
          sourceAddresses: outside,
          destinationAddresses: inside,
        }),
        networkRule(`to-outside-${i}`, { sourceAddresses: inside, destinationAddresses: outside }),
        networkRule(`from-empty-${i}`, {
          sourceAddresses: [],
          sourceIpGroups: [exception],
          destinationAddresses: inside,
        }),
        networkRule(`to-empty-${i}`, {
          sourceAddresses: inside,
          destinationAddresses: [],
          destinationIpGroups: [exception],
        }),
      ]
    }).flat()
    const snapshot = normalizeFirewallSnapshot([
      policy(rootId, [group('rules', 100, [collection('outbound', 100, rules)])]),
      { id: ipGroupId, ipAddresses: ['10.0.0.0/8'] },
      { id: exception, ipAddresses: [] },
    ])
    const result = simulateConnection(snapshot, buildFirewallProcessingPlan(snapshot, rootId), {
      ...input,
      destinationGroup: ipGroupId,
    })
    assert('paths' in result)
    expect(result.paths).toMatchObject([{ cause: 'default-deny', pairs: 2n ** 48n }])
  })

  it('keeps possible DNS matches even when the explicit destination is disjoint', () => {
    const rule = networkRule('dns', {
      sourceAddresses: ['10.0.0.1'],
      destinationFqdns: ['api.example.com'],
    })
    const snapshot = normalizeFirewallSnapshot([
      policy(rootId, [group('rules', 100, [collection('outbound', 100, [rule])])]),
      { id: ipGroupId, ipAddresses: ['10.0.0.0/30'] },
    ])
    const result = simulateConnection(snapshot, buildFirewallProcessingPlan(snapshot, rootId), {
      ...input,
      destinationGroup: '',
      destinationIp: '192.0.2.1',
    })
    assert('paths' in result)
    expect(result.totals.get('Indeterminate')).toBe(1n)
    expect(result.totals.get('Deny')).toBe(3n)
  })

  it('separates private destinations from unresolved public service tags without enumerating IPv4 pairs', () => {
    const snapshot = normalizeFirewallSnapshot([
      policy(rootId, [
        group('rules', 100, [
          collection('outbound', 100, [
            networkRule('tag', { sourceAddresses: ['*'], destinationAddresses: ['Storage'] }),
          ]),
        ]),
      ]),
      { id: ipGroupId, ipAddresses: ['0.0.0.0/0'] },
    ])
    const result = simulateConnection(snapshot, buildFirewallProcessingPlan(snapshot, rootId), {
      ...input,
      destinationGroup: ipGroupId,
    })
    assert('paths' in result)
    const denied = (2n ** 24n + 2n ** 20n + 2n ** 16n) * 2n ** 32n
    expect(result.totals.get('Deny')).toBe(denied)
    expect(result.totals.get('Indeterminate')).toBe(2n ** 64n - denied)
    expect(verification(result, 'Deny')).toBe('Unverified')
  })
})

describe('firewall traffic simulation', () => {
  it('stops at the first matching network deny before later rules and application allow', () => {
    const result = evaluate(
      policy(rootId, [
        group('egress', 100, [
          collection('application-first-numerically', 100, [applicationRule()]),
          collection(
            'deny',
            200,
            [networkRule('miss', { destinationPorts: ['22'] }), networkRule('hit')],
            'Deny',
          ),
          collection('allow-later', 300, [networkRule()]),
        ]),
      ]),
    )
    expect(result.verdict).toBe('Deny')
    expect(result.cause).toBe('rule-match')
    expect(result.trace.map((entry) => [entry.ruleName, entry.status])).toStrictEqual([
      ['miss', 'no-match'],
      ['hit', 'match'],
    ])
  })

  it('resolves CIDR, range and IP-group address conditions with port ranges', () => {
    const result = evaluate({
      policies: [
        policy(rootId, [
          group('egress', 100, [
            collection('allow', 100, [
              networkRule('ip-group', {
                sourceAddresses: [],
                sourceIpGroups: [ipGroupId],
                destinationAddresses: ['203.0.113.0/24'],
                destinationPorts: ['440-450'],
              }),
            ]),
          ]),
        ]),
      ],
      ipGroups: [{ id: ipGroupId, ipAddresses: ['10.0.0.8-10.0.0.10'] }],
    })
    expect(result.verdict).toBe('Allow')
    expect(result.trace[0]?.ruleName).toBe('ip-group')
  })

  it('skips rules referencing an empty IP group, but keeps missing groups indeterminate', () => {
    const rawPolicy = policy(rootId, [
      group('egress', 100, [
        collection(
          'guard',
          100,
          [networkRule('group', { sourceAddresses: [], sourceIpGroups: [ipGroupId] })],
          'Deny',
        ),
        collection('fallback', 200, [networkRule()]),
      ]),
    ])
    const empty = evaluate({
      policies: [rawPolicy],
      ipGroups: [{ id: ipGroupId, ipAddresses: [] }],
    })
    expect(empty.verdict).toBe('Allow')
    expect(empty.trace[0]?.status).toBe('skipped')
    const missingSnapshot = normalizeFirewallSnapshot(rawPolicy)
    const missingPlan = buildFirewallProcessingPlan(missingSnapshot, rootId)
    expect(missingPlan.complete).toBe(true)
    expect(missingPlan.missingIpGroupIds).toStrictEqual([ipGroupId])
    const missing = simulateFirewallTraffic(missingSnapshot, missingPlan, traffic)
    expect(missing.verdict).toBe('Indeterminate')
    expect(missing.cause).toBe('unresolved-rule')
    expect(missing.summary).toContain('guard / group')
    expect(missing.summary).toContain('Source IP group clients is missing')
    expect(missing.trace.map((entry) => entry.status)).toStrictEqual(['unknown', 'match'])
    const earlierMatch = evaluate(
      policy(rootId, [
        group('egress', 100, [
          collection('first', 100, [networkRule()]),
          collection('unreached', 200, [networkRule('group', { sourceIpGroups: [ipGroupId] })]),
        ]),
      ]),
    )
    expect(earlierMatch.verdict).toBe('Allow')
    expect(earlierMatch.trace.map((entry) => entry.ruleName)).toStrictEqual(['network'])
  })

  it('rejects unresolved ARM targets before an application deny can be skipped', () => {
    const deny = applicationRule('block', { targetFqdns: ["[parameters('host')]"] })
    expect(() =>
      evaluate(
        policy(rootId, [
          group('web', 100, [
            collection('deny', 100, [deny], 'Deny'),
            collection('allow', 200, [applicationRule()]),
          ]),
        ]),
      ),
    ).toThrow('unresolved ARM expression')
  })

  it('keeps an unsupported host pattern unresolved before a later allow', () => {
    const deny = applicationRule('block', { targetFqdns: ['https://api.example.com'] })
    const result = evaluate(
      policy(rootId, [
        group('web', 100, [
          collection('deny', 100, [deny], 'Deny'),
          collection('allow', 200, [applicationRule()]),
        ]),
      ]),
    )
    expect(result).toMatchObject({ verdict: 'Indeterminate', cause: 'unresolved-rule' })
    expect(result.trace[0]?.status).toBe('unknown')
  })

  it.each([
    { translatedPort: undefined },
    { translatedPort: '0' },
    { translatedPort: '65536' },
    { translatedPort: '80-81' },
    { translatedPort: "[parameters('port')]" },
    { translatedAddress: '10.20.30.999' },
    { translatedAddress: "[parameters('host')]" },
    { translatedAddress: undefined },
    { translatedAddress: ' ', translatedFqdn: '' },
    { translatedFqdn: false },
    { translatedFqdn: 'backend.example.org' },
    { translatedAddress: undefined, translatedFqdn: 'https://backend.example.org' },
  ])('rejects invalid DNAT translations (%j)', (overrides) => {
    const nat = networkRule('publish', {
      ruleType: 'NatRule',
      translatedAddress: '10.1.0.5',
      translatedPort: '8443',
      ...overrides,
    })
    expect(() =>
      normalizeFirewallSnapshot(
        policy(rootId, [group('inbound', 100, [collection('publish', 100, [nat], 'Dnat')])]),
      ),
    ).toThrow('translated')
  })

  it.each([
    [null, 'backend.example.org', 'backend.example.org:8443'],
    ['  ', 'backend.example.org', 'backend.example.org:8443'],
    ['10.0.0.4', '', '10.0.0.4:8443'],
  ] as const)(
    'accepts exactly one populated DNAT target (%s, %s)',
    (translatedAddress, translatedFqdn, expected) => {
      const nat = networkRule('publish', {
        ruleType: 'NatRule',
        translatedAddress,
        translatedFqdn,
        translatedPort: '8443',
      })
      const result = evaluate(
        policy(rootId, [group('inbound', 100, [collection('publish', 100, [nat], 'Dnat')])]),
        { ...traffic, direction: 'inbound' },
      )
      expect(result.translation).toBe(expected)
    },
  )

  it('terminates DNAT with a translated endpoint before network filtering', () => {
    const nat = {
      ...networkRule('publish'),
      ruleType: 'NatRule',
      translatedAddress: '10.1.0.5',
      translatedPort: '8443',
    }
    const result = evaluate(
      policy(rootId, [
        group('inbound', 100, [
          collection('network-deny', 100, [networkRule()], 'Deny'),
          collection('publish', 200, [nat], 'Dnat'),
        ]),
      ]),
      { ...traffic, direction: 'inbound' },
    )
    expect(result.verdict).toBe('DNAT')
    expect(result.translation).toBe('10.1.0.5:8443')
    expect(result.trace).toHaveLength(1)
  })

  it('matches application protocol, port and suffix wildcards while skipping inbound application evaluation', () => {
    const resource = policy(rootId, [
      group('egress', 100, [
        collection('https', 100, [applicationRule('site', { targetFqdns: ['*example.com'] })]),
      ]),
    ])
    expect(evaluate(resource, { ...traffic, targetFqdn: 'myexample.com' }).verdict).toBe('Allow')
    const inbound = evaluate(resource, { ...traffic, direction: 'inbound' })
    expect(inbound.verdict).toBe('Deny')
    expect(inbound.trace[0]?.status).toBe('skipped')
    const noApplication = evaluate(resource, { ...traffic, applicationProtocol: 'None' })
    expect(noApplication.verdict).toBe('Deny')
    expect(noApplication.trace[0]?.status).toBe('skipped')
    expect(noApplication.summary).toContain('Application rules were not evaluated')
    expect(() => evaluate(resource, { ...traffic, targetFqdn: '' })).toThrow(
      'Enter the HTTP Host, HTTPS SNI, or MSSQL target FQDN',
    )
  })

  it.each([
    {
      name: 'application destination addresses',
      rule: applicationRule('restricted', { destinationAddresses: ['192.0.2.1'] }),
    },
    {
      name: 'application IP-only target',
      rule: applicationRule('restricted', { destinationAddresses: ['192.0.2.1'], targetFqdns: [] }),
    },
    {
      name: 'network source geography',
      rule: networkRule('restricted', { sourceGeoLocations: ['US'] }),
    },
    {
      name: 'network destination geography',
      rule: networkRule('restricted', { destinationGeoLocations: ['CA'] }),
    },
    {
      name: 'network Kubernetes source',
      rule: networkRule('restricted', {
        sourceAddresses: [],
        sourceKubeSelectorGroups: ['/selector-groups/clients'],
      }),
    },
    {
      name: 'application Kubernetes source',
      rule: applicationRule('restricted', {
        sourceAddresses: [],
        sourceKubeSelectorGroups: ['/selector-groups/clients'],
      }),
    },
  ])('does not ignore unmodeled $name', ({ rule }) => {
    const result = evaluate(
      policy(rootId, [group('restricted', 100, [collection('restricted', 100, [rule])])]),
    )
    expect(result.verdict).toBe('Indeterminate')
    expect(result.trace[0]?.status).toBe('unknown')
  })

  it('does not treat an Any rule with explicit ports as matching ICMP', () => {
    const resource = policy(rootId, [
      group('egress', 100, [
        collection('any-port', 100, [
          networkRule('any', { ipProtocols: ['Any'], destinationPorts: ['443'] }),
        ]),
      ]),
    ])
    expect(
      evaluate(resource, {
        ...traffic,
        applicationProtocol: 'None',
        protocol: 'ICMP',
        destinationPort: '',
      }).verdict,
    ).toBe('Deny')
    expect(
      evaluate(resource, { ...traffic, applicationProtocol: 'None', protocol: 'UDP' }).verdict,
    ).toBe('Allow')
    expect(
      evaluate(
        policy(rootId, [
          group('egress', 100, [
            collection('icmp', 100, [
              networkRule('icmp', { ipProtocols: ['ICMP'], destinationPorts: ['*'] }),
            ]),
          ]),
        ]),
        { ...traffic, protocol: 'ICMP', applicationProtocol: 'None', destinationPort: '' },
      ).verdict,
    ).toBe('Allow')
  })

  it.each([
    ['Allow', 'Deny', '443'],
    ['Deny', 'Allow', '445'],
  ])(
    'keeps the %s verdict when a later %s repeats the same tag on port %s',
    (action, opposite, port) => {
      const tag = { destinationAddresses: ['Storage'], destinationPorts: [port] }
      const snapshot = normalizeFirewallSnapshot([
        policy(rootId, [
          group('root', 200, [collection('first', 100, [networkRule('original', tag)], action)]),
        ]),
        policy(
          childId,
          [
            group('child', 100, [
              collection(
                'second',
                100,
                [networkRule('repeated', { ...tag, destinationAddresses: ['storage'] })],
                opposite,
              ),
              collection(
                'third',
                200,
                [
                  networkRule('fallback', {
                    destinationAddresses: ['*'],
                    destinationPorts: [port],
                  }),
                ],
                action,
              ),
            ]),
          ],
          rootId,
        ),
      ])
      const plan = buildFirewallProcessingPlan(snapshot, childId)
      const result = simulateFirewallTraffic(snapshot, plan, { ...traffic, destinationPort: port })
      expect(result.verdict).toBe(action)
      expect(result.trace.map((entry) => entry.status)).toStrictEqual([
        'unknown',
        'skipped',
        'match',
      ])
      expect(result.trace[1]?.reason).toContain('earlier')
      const inspection = inspectPolicy(plan, snapshot)
      expect(inspection.findings).toHaveLength(1)
      expect(inspection.findings[0]).toMatchObject({
        title: `${opposite} never applies`,
        earlier: [{ name: 'original' }],
        detail: { rule: { name: 'repeated' } },
      })
    },
  )

  it.each([
    [
      networkRule('broad', { destinationAddresses: ['Storage', 'Sql'] }),
      networkRule('subset', { destinationAddresses: ['Storage'] }),
    ],
    [
      networkRule('broad', {
        destinationAddresses: [],
        destinationFqdns: ['API.example.org', 'mail.example.org'],
      }),
      networkRule('subset', { destinationAddresses: [], destinationFqdns: ['api.example.org.'] }),
    ],
    [
      applicationRule('broad', { targetFqdns: [], fqdnTags: ['ExampleTag'] }),
      applicationRule('subset', { targetFqdns: [], fqdnTags: ['ExampleTag'] }),
    ],
    [
      applicationRule('broad', { targetFqdns: [], webCategories: ['Sports'] }),
      applicationRule('subset', { targetFqdns: [], webCategories: ['Sports'] }),
    ],
  ])('recognizes a covered subset of named targets in %j', (broad, subset) => {
    const fallback =
      broad.ruleType === 'NetworkRule' ? networkRule('fallback') : applicationRule('fallback')
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('first', 100, [broad]),
          collection('second', 200, [{ ...subset, sourceAddresses: ['10.0.0.8'] }], 'Deny'),
          collection('third', 300, [fallback]),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    expect(inspectPolicy(plan, snapshot).findings[0]).toMatchObject({
      title: 'Deny never applies',
      earlier: [{ name: 'broad' }],
    })
    const result = simulateFirewallTraffic(snapshot, plan, traffic)
    expect(result.verdict).toBe('Allow')
    expect(result.trace.map((entry) => entry.status)).toStrictEqual(['unknown', 'skipped', 'match'])
  })

  it.each([
    ['Storage', 'Storage.WestEurope', 'Allow', 'Deny never applies'],
    ['sql', 'Sql.EastUS', 'Allow', 'Deny never applies'],
    ['AzureCloud', 'AzureCloud.germanywc', 'Allow', 'Deny never applies'],
    ['Storage.WestEurope', 'Storage', 'Indeterminate', 'Deny partly covered'],
    ['Storage.WestEurope', 'Storage.EastUS', 'Indeterminate', undefined],
    ['AzureFrontDoor', 'AzureFrontDoor.Backend', 'Indeterminate', undefined],
    ['Storage', 'StorageSyncService', 'Indeterminate', undefined],
  ])('compares service tags %s and %s in processing order', (first, second, verdict, title) => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('first', 100, [networkRule('first', { destinationAddresses: [first] })]),
          collection(
            'second',
            200,
            [networkRule('second', { destinationAddresses: [second] })],
            'Deny',
          ),
          collection('fallback', 300, [networkRule('fallback', { destinationAddresses: ['*'] })]),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const result = simulateFirewallTraffic(snapshot, plan, traffic)
    expect(result.verdict).toBe(verdict)
    expect(result.trace[1]?.status).toBe(verdict === 'Allow' ? 'skipped' : 'unknown')
    const inspection = inspectPolicy(plan, snapshot)
    expect(inspection.findings.map((item) => item.title)).toStrictEqual(
      title === undefined ? [] : [title],
    )
  })

  it.each([
    [
      networkRule('earlier', { destinationAddresses: ['Storage'] }),
      networkRule('later', {
        destinationAddresses: ['Storage'],
        sourceAddresses: ['*'],
        destinationPorts: ['*'],
      }),
    ],
    [
      networkRule('earlier', { destinationAddresses: ['*'] }),
      networkRule('later', { destinationAddresses: ['Storage'], sourceAddresses: ['*'] }),
    ],
    [
      applicationRule('earlier', {
        sourceAddresses: ['10.0.0.0/8'],
        targetFqdns: [],
        fqdnTags: ['WindowsUpdate'],
      }),
      applicationRule('later', { targetFqdns: [], fqdnTags: ['WindowsUpdate'] }),
    ],
    [
      networkRule('earlier', { destinationAddresses: ['*'] }),
      applicationRule('later', { targetFqdns: [], fqdnTags: ['WindowsUpdate'] }),
    ],
    [
      networkRule('earlier', { destinationAddresses: [], destinationFqdns: ['api.example.org'] }),
      networkRule('later', {
        destinationAddresses: [],
        destinationFqdns: ['api.example.org'],
        destinationPorts: ['443', '445'],
      }),
    ],
  ])('links an earlier allow to a partially covered named deny in case %#', (allow, deny) => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('open', 100, [allow]),
          collection('restrict', 200, [deny], 'Deny'),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings).toMatchObject([
      {
        title: 'Deny partly covered',
        earlier: [{ name: 'earlier' }],
        detail: { rule: { name: 'later' } },
      },
    ])
  })

  it.each([
    [['10.0.0.0/9'], ['10.128.0.0/9'], ['443'], ['443'], 'Deny never applies'],
    [['10.0.0.0/9'], ['10.128.0.0/10'], ['443'], ['443'], 'Deny partly covered'],
    [['10.0.0.0/9'], ['10.128.0.0/9'], ['443'], ['444'], 'Deny partly covered'],
    [['10.0.0.0/8'], ['10.0.0.0/8'], ['443'], ['444'], 'Deny never applies'],
  ] as const)(
    'combines only complete ranges for the same target in case %#',
    (left, right, ports, otherPorts, title) => {
      const snapshot = normalizeFirewallSnapshot(
        policy(rootId, [
          group('rules', 100, [
            collection('open', 100, [
              networkRule('first', {
                destinationAddresses: ['*'],
                sourceAddresses: left,
                destinationPorts: ports,
              }),
              networkRule('second', {
                destinationAddresses: ['Storage'],
                sourceAddresses: right,
                destinationPorts: otherPorts,
              }),
            ]),
            collection(
              'restrict',
              200,
              [
                networkRule('later', {
                  destinationAddresses: ['Storage.WestEurope'],
                  sourceAddresses: ['10.0.0.0/8'],
                  destinationPorts: [...new Set([...ports, ...otherPorts])],
                }),
              ],
              'Deny',
            ),
          ]),
        ]),
      )
      const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
      expect(inspection.findings).toMatchObject([
        { title, earlier: [{ name: 'first' }, { name: 'second' }] },
      ])
    },
  )

  it('reports the effective named allow before a wildcard deny, but not a blocked one', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection(
            'first',
            100,
            [networkRule('block-storage', { destinationAddresses: ['Storage'] })],
            'Deny',
          ),
          collection('second', 200, [
            networkRule('regional', { destinationAddresses: ['Storage.WestEurope'] }),
            networkRule('sql', { destinationAddresses: ['Sql'] }),
          ]),
          collection('third', 300, [networkRule('all', { destinationAddresses: ['*'] })], 'Deny'),
        ]),
      ]),
    )
    const inspection = inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot)
    expect(inspection.findings).toMatchObject([
      { title: 'Allow never applies', detail: { rule: { name: 'regional' } } },
      {
        title: 'Deny partly covered',
        detail: { rule: { name: 'all' } },
        earlier: [{ name: 'sql' }],
      },
    ])
  })

  it('compares both named and explicit hosts with earlier network rules', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('earlier', 100, [networkRule('open', { destinationAddresses: ['*'] })]),
          collection(
            'later',
            200,
            [
              applicationRule('mixed', {
                fqdnTags: ['WindowsUpdate'],
                sourceAddresses: ['10.0.0.0/24'],
              }),
            ],
            'Deny',
          ),
        ]),
      ]),
    )
    expect(
      inspectPolicy(buildFirewallProcessingPlan(snapshot, rootId), snapshot).findings,
    ).toMatchObject([{ title: 'Deny never applies', earlier: [{ name: 'open' }] }])
  })

  it('links each rule that decides a later list of named destinations', () => {
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('first', 100, [
            networkRule('cloud', { destinationAddresses: ['Storage'] }),
            networkRule('db', { destinationAddresses: ['Sql'] }),
          ]),
          collection(
            'second',
            200,
            [
              networkRule('both', { destinationAddresses: ['Storage', 'Sql'] }),
              networkRule('more', {
                destinationAddresses: ['Storage', 'Sql', 'AzureMonitor'],
                sourceAddresses: ['10.0.0.0/23'],
              }),
            ],
            'Deny',
          ),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const result = simulateFirewallTraffic(snapshot, plan, traffic)
    expect(result.trace.map((entry) => entry.status)).toStrictEqual([
      'unknown',
      'unknown',
      'skipped',
      'unknown',
    ])
    const inspection = inspectPolicy(plan, snapshot)
    expect(inspection.findings).toHaveLength(2)
    expect(inspection.findings[1]).toMatchObject({
      title: 'Deny partly covered',
      detail: { rule: { name: 'more' } },
      earlier: [{ name: 'cloud' }, { name: 'db' }],
    })
    expect(inspection.findings[0]).toMatchObject({
      title: 'Deny never applies',
      detail: { rule: { name: 'both' } },
      earlier: [{ name: 'cloud' }, { name: 'db' }],
    })
  })

  it('keeps independent targets and unknown non-target conditions possible', () => {
    const storage = { destinationAddresses: ['Storage'] }
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('first', 100, [
            networkRule('unknown source', { ...storage, sourceAddresses: ['VirtualNetwork'] }),
            networkRule('wrong port', { ...storage, destinationPorts: ['80'] }),
          ]),
          collection('second', 200, [networkRule('storage', storage)], 'Deny'),
          collection('third', 300, [
            networkRule('same target unknown source', {
              ...storage,
              sourceAddresses: ['VirtualNetwork'],
            }),
            networkRule('regional', { destinationAddresses: ['Storage.WestEurope'] }),
            networkRule('extra target', { destinationAddresses: ['Storage', 'Sql'] }),
            networkRule('extra IP', { destinationAddresses: ['Storage', traffic.destinationIp] }),
          ]),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const result = simulateFirewallTraffic(snapshot, plan, traffic)
    expect(result.verdict).toBe('Indeterminate')
    expect(result.trace.map((entry) => entry.status)).toStrictEqual([
      'unknown',
      'no-match',
      'unknown',
      'skipped',
      'skipped',
      'unknown',
      'match',
    ])
    expect(inspectPolicy(plan, snapshot).findings).toMatchObject([
      { title: 'Allow never applies', detail: { rule: { name: 'regional' } } },
    ])
  })

  it('distinguishes a wider rule from a repeated target on one specific connection', () => {
    const tag = { destinationAddresses: ['Storage'] }
    const snapshot = normalizeFirewallSnapshot(
      policy(rootId, [
        group('rules', 100, [
          collection('first', 100, [networkRule('first', tag)], 'Deny'),
          collection('second', 200, [
            networkRule('wider', { ...tag, sourceAddresses: ['10.0.0.0/16'] }),
            networkRule('extra port', { ...tag, destinationPorts: ['443', '445'] }),
            networkRule('udp', { ...tag, ipProtocols: ['UDP'] }),
          ]),
        ]),
      ]),
    )
    const plan = buildFirewallProcessingPlan(snapshot, rootId)
    const connection = { ...traffic, applicationProtocol: 'None' as const }
    expect(inspectPolicy(plan, snapshot).findings).toHaveLength(0)
    expect(simulateFirewallTraffic(snapshot, plan, connection).verdict).toBe('Deny')
    expect(
      simulateFirewallTraffic(snapshot, plan, { ...connection, destinationPort: '445' }).verdict,
    ).toBe('Indeterminate')
    expect(
      simulateFirewallTraffic(snapshot, plan, { ...connection, sourceIp: '10.0.1.1' }).verdict,
    ).toBe('Indeterminate')
  })

  it('resolves only outcomes shared by every possible first match including default deny', () => {
    const dynamic = networkRule('tag', { destinationAddresses: ['AzureMonitor'] })
    const same = evaluate(
      policy(rootId, [group('network', 100, [collection('web', 100, [dynamic, networkRule()])])]),
    )
    expect(same).toMatchObject({ verdict: 'Allow', cause: 'unresolved-rule' })
    expect(same.trace.map((item) => item.status)).toStrictEqual(['unknown', 'match'])
    expect(
      evaluate(
        policy(rootId, [
          group('network', 100, [
            collection('first', 100, [dynamic]),
            collection(
              'second',
              200,
              [networkRule('tag2', { destinationAddresses: ['AzureCloud'] })],
              'Deny',
            ),
            collection('third', 300, [networkRule()]),
          ]),
        ]),
      ).verdict,
    ).toBe('Indeterminate')
    const blocked = policy(rootId, [
      group('network', 100, [collection('blocked', 100, [dynamic], 'Deny')]),
    ])
    expect(evaluate(blocked, { ...traffic, applicationProtocol: 'None' }).verdict).toBe('Deny')
    expect(evaluate(blocked).verdict).toBe('Indeterminate')
  })

  it('requires matching translations on all possible DNAT paths', () => {
    const first = {
      ...networkRule('maybe'),
      ruleType: 'NatRule',
      translatedAddress: '10.0.0.1',
      translatedPort: '443',
    }
    function testNat(translatedPort: string) {
      return evaluate(
        policy(rootId, [
          group('inbound', 100, [
            collection(
              'translate',
              100,
              [
                { ...first, sourceAddresses: [], sourceIpGroups: [ipGroupId] },
                { ...first, name: 'fallback', translatedPort },
              ],
              'Dnat',
            ),
          ]),
        ]),
        { ...traffic, direction: 'inbound' },
      )
    }
    expect(testNat('443')).toMatchObject({ verdict: 'DNAT', translation: '10.0.0.1:443' })
    expect(testNat('8443').verdict).toBe('Indeterminate')
    expect(testNat('8443').translation).toBeUndefined()
  })

  it('rules out RFC 1918 destinations only for known public service tags', () => {
    const connection = { ...traffic, applicationProtocol: 'None' as const }
    function testTag(destinationIp: string, tag: string) {
      return evaluate(
        policy(rootId, [
          group('tags', 100, [
            collection('tag', 100, [networkRule('tag', { destinationAddresses: [tag] })]),
          ]),
        ]),
        { ...connection, destinationIp },
      )
    }
    for (const ip of ['10.0.0.1', '172.31.255.255', '192.168.10.1']) {
      expect(testTag(ip, 'AzureMonitor').trace[0]?.status).toBe('no-match')
      expect(testTag(ip, 'VirtualNetwork').verdict).toBe('Indeterminate')
    }
    expect(testTag('172.32.0.1', 'AzureMonitor').verdict).toBe('Indeterminate')
    for (const tag of [
      'Storage.WestEurope',
      'AzureCloud.eastus2',
      'Sql.WestUS',
      'AzureMonitor.EastUS',
    ]) {
      expect(testTag('192.168.10.1', tag).trace[0]?.status).toBe('no-match')
      expect(testTag('203.0.113.10', tag).verdict).toBe('Indeterminate')
    }
    expect(testTag('10.0.0.1', 'Storage.WestUS.example').verdict).toBe('Indeterminate')
  })

  it('preserves dynamic destination uncertainty before later definitive matches', () => {
    const resource = policy(rootId, [
      group('egress', 100, [
        collection('service-tag', 100, [
          networkRule('tag', { destinationAddresses: ['AzureCloud'] }),
        ]),
        collection('deny', 200, [networkRule()], 'Deny'),
      ]),
    ])
    const result = evaluate(resource)
    expect(result.verdict).toBe('Indeterminate')
    expect(result.trace[0]?.reason).toContain('service tag')
    const networkDns = policy(rootId, [
      group('egress', 100, [
        collection('dns', 100, [
          networkRule('dns', { destinationAddresses: [], destinationFqdns: ['api.example.com'] }),
        ]),
      ]),
    ])
    const unresolvedDns = evaluate(networkDns, { ...traffic, applicationProtocol: 'None' })
    expect(unresolvedDns.verdict).toBe('Indeterminate')
    expect(unresolvedDns.cause).toBe('unresolved-rule')
    expect(unresolvedDns.summary).toContain('Network FQDN rules depend on the firewall DNS cache.')
    expect(unresolvedDns.trace[0]?.status).toBe('unknown')
  })

  it.each(['AzureKeyVault', 'AzureActiveDirectory', 'AzureContainerRegistry'])(
    'explains the unresolved destination for %s without assuming tag membership',
    (tag) => {
      const result = evaluate(
        policy(rootId, [
          group('services', 100, [
            collection('tags', 100, [networkRule('service', { destinationAddresses: [tag] })]),
          ]),
        ]),
      )
      expect(result.verdict).toBe('Indeterminate')
      expect(result.trace[0]?.checks).toContainEqual(
        expect.objectContaining({
          field: 'Destination',
          status: 'unknown',
          condition: `${tag} includes ${traffic.destinationIp}`,
        }),
      )
    },
  )

  it('reports external inspection and infrastructure limits without inventing an application default deny', () => {
    const resource = {
      ...policy(rootId, []),
      threatIntelMode: 'Deny',
      intrusionDetection: { mode: 'Deny' },
      transportSecurity: { certificateAuthority: { name: 'ca' } },
    }
    const result = evaluate(resource)
    expect(result.verdict).toBe('Indeterminate')
    expect(result.cause).toBe('infrastructure')
    expect(result.summary).toContain('No configured rule matches.')
    expect(result.summary).toContain('built-in infrastructure collection')
    expect(result.warnings.join(' ')).toContain('threat intelligence Deny runs before')
    expect(result.warnings.join(' ')).toContain('IDPS Deny')
    expect(result.warnings.join(' ')).toContain('built-in infrastructure')
    expect(
      evaluate(resource, { ...traffic, protocol: 'UDP', applicationProtocol: 'None' }),
    ).toMatchObject({ verdict: 'Deny', cause: 'default-deny' })
  })

  it('rejects invalid concrete flow addresses and ports', () => {
    const resource = policy(rootId, [])
    expect(() => evaluate(resource, { ...traffic, sourceIp: '999.0.0.1' })).toThrow('valid IPv4')
    expect(() => evaluate(resource, { ...traffic, destinationPort: '65536' })).toThrow(
      'destination port',
    )
  })
})

const webGroups = (ports: string[], action = 'Allow') => [
  group('edge', 100, [
    collection('web', 200, [networkRule('site', { destinationPorts: ports })], action),
  ]),
]

const orderedSnapshot = (names: string[], priority: number, action: string) =>
  normalizeFirewallSnapshot([
    policy(rootId, [
      group('edge', 100, [
        collection(
          'web',
          priority,
          names.map((name) => networkRule(name)),
          action,
        ),
      ]),
    ]),
  ])

describe('configuration comparison', () => {
  it('matches rules within their own policy and reports only changed values', () => {
    const before = normalizeFirewallSnapshot([
      policy(rootId, webGroups(['443'])),
      policy(childId, webGroups(['443', '80']), rootId),
      { id: ipGroupId, ipAddresses: ['192.0.2.1', '192.0.2.2'] },
    ])
    const after = normalizeFirewallSnapshot([
      { id: ipGroupId.toUpperCase(), ipAddresses: ['192.0.2.2', '192.0.2.3'] },
      policy(childId, webGroups(['8443', '443']), rootId),
      policy(rootId, webGroups(['443'])),
    ])
    expect(compareConfigurations(before, after).changes).toMatchObject([
      {
        kind: 'Rule',
        status: 'Changed',
        name: 'site',
        path: ['child', 'edge', 'web'],
        fields: [{ label: 'Destination ports', before: ['80'], after: ['8443'], common: ['443'] }],
      },
      {
        kind: 'IP group',
        status: 'Changed',
        fields: [{ label: 'IP addresses', before: ['192.0.2.1'], after: ['192.0.2.3'] }],
      },
    ])
  })

  it('keeps processing changes distinct from rule additions and removals', () => {
    const before = orderedSnapshot(['old', 'api', 'web'], 200, 'Allow')
    const after = orderedSnapshot(['web', 'api', 'new'], 300, 'Deny')
    expect(compareConfigurations(before, after).changes).toMatchObject([
      {
        kind: 'Collection',
        fields: [
          { label: 'Action', before: ['Allow'], after: ['Deny'] },
          { label: 'Priority', before: ['200'], after: ['300'] },
        ],
      },
      {
        name: 'web',
        status: 'Changed',
        fields: [
          { label: 'Action', before: ['Allow'], after: ['Deny'] },
          { label: 'Rule order', before: ['#3'], after: ['#1'], order: true },
        ],
      },
      {
        name: 'api',
        status: 'Changed',
        fields: [{ label: 'Action', before: ['Allow'], after: ['Deny'] }],
      },
      { name: 'new', status: 'Added', action: 'Deny' },
      { name: 'old', status: 'Removed', action: 'Allow' },
    ])
    expect(
      compareConfigurations(before, orderedSnapshot(['api', 'web'], 200, 'Allow')).changes,
    ).toMatchObject([{ name: 'old', status: 'Removed' }])
  })

  it('shows nested settings and the action switch alongside a port change', () => {
    const configuration = { privateRanges: ['192.0.2.0/24'] }
    const before = normalizeFirewallSnapshot([
      {
        ...policy(rootId, webGroups(['443'])),
        intrusionDetection: { mode: 'Alert', configuration },
      },
    ])
    const after = normalizeFirewallSnapshot([
      {
        ...policy(rootId, webGroups(['9443'], 'Deny')),
        intrusionDetection: { mode: 'Deny', configuration },
      },
    ])
    const changes = compareConfigurations(before, after).changes
    expect(changes).toMatchObject([
      {
        kind: 'Policy',
        fields: [{ label: 'Intrusion detection / Mode', before: ['Alert'], after: ['Deny'] }],
      },
      { kind: 'Collection', fields: [{ label: 'Action', before: ['Allow'], after: ['Deny'] }] },
      {
        kind: 'Rule',
        previousAction: 'Allow',
        action: 'Deny',
        fields: [
          { label: 'Action', before: ['Allow'], after: ['Deny'] },
          { label: 'Destination ports', before: ['443'], after: ['9443'] },
        ],
      },
    ])
  })

  it('ignores volatile export metadata, selected policy, property and membership order', () => {
    const snapshot = normalizeFirewallSnapshot([
      {
        ...policy(rootId, [
          group('edge', 100, [collection('web', 200, [applicationRule('site')])]),
        ]),
        etag: 'a',
        dnsSettings: { enableProxy: true, servers: ['192.0.2.1'] },
      },
      policy(childId, [], rootId),
      { id: ipGroupId, ipAddresses: ['192.0.2.1', '192.0.2.2'] },
    ])
    const exported = exportFirewallSnapshot(snapshot)
    const updated = parseFirewallSnapshot(
      JSON.stringify({ ...exported, selectedPolicyId: childId })
        .replace('"etag":"a"', '"etag":"b"')
        .replace(
          '"enableProxy":true,"servers":["192.0.2.1"]',
          '"servers":["192.0.2.1"],"enableProxy":true',
        )
        .replace('"192.0.2.1","192.0.2.2"', '"192.0.2.2","192.0.2.1"'),
    )
    expect(compareConfigurations(snapshot, updated).changes).toStrictEqual([])
  })

  it('keeps unchanged and deleted branches in the table and resolves each side’s addresses', () => {
    const shared = policy(rootId, webGroups(['443']))
    const rules = [
      group('office', 100, [
        collection('web', 200, [
          networkRule('legacy', { sourceAddresses: [], sourceIpGroups: [ipGroupId] }),
        ]),
      ]),
    ]
    const left = normalizeFirewallSnapshot([
      shared,
      policy(childId, rules, rootId),
      { id: ipGroupId, ipAddresses: ['192.0.2.1'] },
    ])
    const right = normalizeFirewallSnapshot([
      shared,
      policy(siblingId, rules, rootId),
      { id: ipGroupId, ipAddresses: ['192.0.2.2'] },
    ])
    const table = compareConfigurations(left, right)
    expect(table.total).toBe(3)
    expect(
      table.collections.map((row) => [
        row.collection.policyName,
        row.collection.inherited,
        table.collectionChanges.get(row.collection.id)?.status,
      ]),
    ).toStrictEqual([
      ['base', true, undefined],
      ['sibling', false, 'Added'],
      ['child', false, 'Removed'],
    ])
    expect(
      table.collections.flatMap((row) =>
        row.rules.map((detail) => [
          detail.from[0]?.values,
          table.ruleChanges.get(detail.rule)?.status,
        ]),
      ),
    ).toStrictEqual([
      [['10.0.0.0/24'], undefined],
      [['192.0.2.2'], 'Added'],
      [['192.0.2.1'], 'Removed'],
    ])
    expect(
      compareConfigurations(right, left).collections.map((row) => row.collection.policyName),
    ).toStrictEqual(['base', 'child', 'sibling'])
    expect(compareConfigurations(left, left).total).toBe(2)
  })

  it('marks a single move in a long collection, ignoring the resulting index shifts', () => {
    const names = Array.from({ length: 50 }, (_, index) => `entry-${index}`)
    const left = orderedSnapshot(names, 100, 'Allow')
    const right = orderedSnapshot([...names.slice(1), 'entry-0'], 100, 'Allow')
    expect(compareConfigurations(left, right).changes).toMatchObject([
      { name: 'entry-0', fields: [{ label: 'Rule order', before: ['#1'], after: ['#50'] }] },
    ])
    expect(compareConfigurations(right, left).changes).toMatchObject([
      { name: 'entry-0', fields: [{ label: 'Rule order', before: ['#50'], after: ['#1'] }] },
    ])
  })

  it('shows both moves in a reversal even when the middle rule keeps its position', () => {
    const left = orderedSnapshot(['one', 'two', 'three'], 100, 'Allow')
    const right = orderedSnapshot(['three', 'two', 'one'], 100, 'Allow')
    expect(compareConfigurations(left, right).changes).toMatchObject([
      { name: 'three', fields: [{ label: 'Rule order', before: ['#3'], after: ['#1'] }] },
      {
        name: 'two',
        fields: [{ label: 'Rule order', before: ['Before three'], after: ['After three'] }],
      },
    ])
  })

  it('detects an order change even when a new rule offsets the move', () => {
    const left = orderedSnapshot(['one', 'two'], 100, 'Allow')
    const right = orderedSnapshot(['added', 'two', 'one'], 100, 'Allow')
    const table = compareConfigurations(left, right)
    expect(table.changes.map((change) => change.status)).toStrictEqual(['Added', 'Changed'])
  })

  it('distinguishes a referenced group update from editing a rule', () => {
    const resources = [
      policy(rootId, [
        group('office', 100, [
          collection('web', 200, [
            networkRule('site', { sourceAddresses: [], sourceIpGroups: [ipGroupId] }),
          ]),
        ]),
      ]),
    ]
    const left = normalizeFirewallSnapshot([
      ...resources,
      { id: ipGroupId, ipAddresses: ['192.0.2.1'] },
    ])
    const right = normalizeFirewallSnapshot([
      ...resources,
      { id: ipGroupId, ipAddresses: ['0.0.0.0/0'] },
    ])
    const table = compareConfigurations(left, right)
    expect(table.ruleChanges.size).toBe(0)
    expect([...table.groupImpacts.values()]).toMatchObject([
      [{ kind: 'IP group', fields: [{ before: ['192.0.2.1'], after: ['0.0.0.0/0'] }] }],
    ])
  })

  it('keeps global groups first and the current priority across removed stages and ID casing', () => {
    const left = normalizeFirewallSnapshot([
      policy(childId, webGroups(['80']), rootId),
      policy(rootId, [
        group('edge', 100, [
          collection('web', 200, [networkRule('site')]),
          collection('old', 300, [applicationRule()]),
        ]),
      ]),
    ])
    const right = normalizeFirewallSnapshot([
      policy(childId, webGroups(['80']), rootId),
      policy(rootId.toUpperCase(), [
        group('EDGE', 500, [collection('WEB', 200, [networkRule('SITE')])]),
      ]),
    ])
    const table = compareConfigurations(left, right)
    expect(
      table.collections.map(({ collection: c }) => [
        c.name,
        c.policyId,
        c.groupName,
        c.groupPriority,
      ]),
    ).toStrictEqual([
      ['WEB', rootId.toUpperCase(), 'EDGE', 500],
      ['old', rootId.toUpperCase(), 'EDGE', 500],
      ['web', childId, 'edge', 100],
    ])
    expect(table.changes.filter((change) => change.status === 'Added')).toStrictEqual([])
  })

  it('flags missing references even on sibling policies outside the active plan', () => {
    const before = normalizeFirewallSnapshot([policy(rootId, []), policy(childId, [], rootId)])
    const after = normalizeFirewallSnapshot([policy(rootId, []), policy(childId, [], siblingId)])
    expect(configurationGaps(before)).toStrictEqual([])
    expect(configurationGaps(after)).toStrictEqual([expect.stringContaining(siblingId)])
    expect(compareConfigurations(before, after).changes).toMatchObject([
      { name: 'child', fields: [{ label: 'Base policy', before: [rootId], after: [siblingId] }] },
    ])
  })
})
