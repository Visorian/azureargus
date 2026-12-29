import { AZURE_FIREWALL_API_VERSION } from '../../shared/utils/azureFirewallReader'

const LINE_BREAKS = /[\r\n]/u
const WILDCARDS = /[*?[\]]/u
const SOURCE_REVISION = /^[a-f0-9]{40}$/iu
const POWERSHELL_QUOTES = /['‘’‚‛]/gu

type FirewallExportEnvironment = 'bash-cli' | 'azure-powershell' | 'powershell-cli'

export interface FirewallExportCommandOptions {
  environment: FirewallExportEnvironment
  script: 'inline' | 'download'
  subscription: string
  resourceGroup: string
  firewallName: string
  policyName: string
  output: 'file' | 'text'
}

export function firewallExportNameError(value: string): string | undefined {
  return WILDCARDS.test(value) ? 'Enter an exact name. Wildcards are not supported.' : undefined
}

export function firewallExportSourceError(sourceRevision: string | undefined): string | undefined {
  if (sourceRevision === undefined || !SOURCE_REVISION.test(sourceRevision)) {
    return 'This build has no published Git revision. Choose Self-contained to run the export directly.'
  }
  return undefined
}

function bashLiteral(value: string): string {
  if (LINE_BREAKS.test(value)) {
    const escaped = value
      .replaceAll('\\', String.raw`\\`)
      .replaceAll("'", String.raw`\'`)
      .replaceAll('\r', String.raw`\r`)
      .replaceAll('\n', String.raw`\n`)
    return `$'${escaped}'`
  }
  return `'${value.replaceAll("'", String.raw`'\''`)}'`
}

function powershellLiteral(value: string): string {
  const quoted = `'${value.replaceAll(POWERSHELL_QUOTES, '$&$&').replaceAll('\r', "'+[char]13+'").replaceAll('\n', "'+[char]10+'")}'`
  return LINE_BREAKS.test(value) ? `(${quoted})` : quoted
}

function parameter(flag: string, value: string, quote: (value: string) => string): string {
  const trimmed = value.trim()
  return trimmed === '' ? '' : `${flag} ${quote(trimmed)}`
}

export function createFirewallExportCommand(
  options: FirewallExportCommandOptions,
  sourceRevision: string | undefined,
): string {
  if (
    (options.firewallName.trim() === '' && options.policyName.trim() === '') ||
    firewallExportNameError(options.firewallName) !== undefined ||
    firewallExportNameError(options.policyName) !== undefined
  ) {
    return ''
  }
  const bash = options.environment === 'bash-cli'
  if (options.script === 'inline') {
    return bash ? bashExport(options) : powershellExport(options)
  }
  if (sourceRevision === undefined || firewallExportSourceError(sourceRevision) !== undefined) {
    return ''
  }
  const quote = bash ? bashLiteral : powershellLiteral
  const flags = bash
    ? {
        firewall: '--firewall',
        policy: '--policy',
        subscription: '--subscription',
        resourceGroup: '--resource-group',
        output: '--output',
      }
    : {
        firewall: '-FirewallName',
        policy: '-PolicyName',
        subscription: '-Subscription',
        resourceGroup: '-ResourceGroup',
        output: '-OutputFile',
      }
  const target = [
    parameter(flags.firewall, options.firewallName, quote),
    parameter(flags.policy, options.policyName, quote),
  ]
    .filter((value) => value !== '')
    .join(' ')
  const scope = [
    parameter(flags.subscription, options.subscription, quote),
    parameter(flags.resourceGroup, options.resourceGroup, quote),
  ]
    .filter((value) => value !== '')
    .join(' ')
  const output =
    options.output === 'file' ? parameter(flags.output, 'firewall-configuration.json', quote) : ''
  const groups = [target, scope, output].filter((value) => value !== '')
  const runner = bash
    ? 'bash azureargus-export.sh'
    : `./azureargus-export.ps1${options.environment === 'powershell-cli' ? ' -UseAzureCli' : ''}`
  const continuation = bash ? ' \\' : ' `'
  const invocation = groups
    .map((group, index) => `${index === 0 ? `${runner} ` : '  '}${group}`)
    .join(`${continuation}\n`)
  const source = `https://raw.githubusercontent.com/Visorian/azureargus/${sourceRevision.toLowerCase()}/public/cloud-shell`
  const assignment = bash ? `src=${quote(source)}` : `$src = ${quote(source)}`
  const download = bash
    ? 'curl -fsSL "$src/export-firewall.sh" -o azureargus-export.sh &&'
    : 'Invoke-WebRequest "$src/export-firewall.ps1" -OutFile azureargus-export.ps1 -ErrorAction Stop &&'
  return [assignment, download, invocation].join('\n')
}

function resourceLookup(
  options: FirewallExportCommandOptions,
  kind: 'azureFirewalls' | 'firewallPolicies',
): string {
  const name = kind === 'azureFirewalls' ? options.firewallName : options.policyName
  const quote = options.environment === 'bash-cli' ? bashLiteral : powershellLiteral
  if (options.environment === 'azure-powershell') {
    const group = parameter('-ResourceGroupName', options.resourceGroup, quote)
    const query = [
      `Get-AzResource -ResourceType Microsoft.Network/${kind}`,
      parameter('-Name', name, quote),
      group,
    ]
    return `(${query.filter(Boolean).join(' ')}).ResourceId`
  }
  return [
    'az resource list',
    `--resource-type Microsoft.Network/${kind}`,
    parameter('--name', name, quote),
    parameter('--subscription', options.subscription, quote),
    parameter('--resource-group', options.resourceGroup, quote),
    "--query '[].id' -o tsv",
  ]
    .filter(Boolean)
    .join(' ')
}

function bashExport(options: FirewallExportCommandOptions): string {
  const firewall = options.firewallName.trim()
  const policy = options.policyName.trim()
  const lines = [
    '(set -euo pipefail',
    `get() { az resource show --ids "$@" --api-version ${AZURE_FIREWALL_API_VERSION} -o json; }`,
  ]
  if (firewall) {
    lines.push(
      `fw=$(${resourceLookup(options, 'azureFirewalls')})`,
      `[[ -n $fw && $fw != *$'\\n'* ]] || { echo 'Expected one firewall' >&2; exit 1; }`,
      `attached=$(get "$fw" | jq -er '.properties.firewallPolicy.id // error("No attached policy")')`,
    )
  }
  if (policy) {
    lines.push(
      `policy=$(${resourceLookup(options, 'firewallPolicies')})`,
      `[[ -n $policy && $policy != *$'\\n'* ]] || { echo 'Expected one policy' >&2; exit 1; }`,
      `next=$(get "$policy" | jq -er '.id, .properties.childPolicies[]?.id')`,
    )
    if (firewall) {
      lines.push(`next+=$'\\n'"$attached"`)
    }
  }
  const selected = policy ? '$policy' : '$attached'
  const output =
    firewall && policy
      ? `jq -c '{resources: .}' <<< "$data"`
      : `jq -c --arg id "${selected}" '{selectedPolicyId: $id, resources: .}' <<< "$data"`
  lines.push(
    policy ? `data='[]'` : `data='[]'; next=$attached`,
    'while [[ -n $next ]]; do',
    '  mapfile -t ids <<< "$next"',
    `  data=$({ printf '%s\\n' "$data"; get "\${ids[@]}"; } | jq -cs 'flatten | unique_by(.id | ascii_downcase)')`,
    `  next=$(jq -r 'map(.id | ascii_downcase) as $seen |`,
    `    if ($ARGS.positional | map(ascii_downcase) - $seen) == [] then . else error("Missing resource") end |`,
    `    [.[].properties | .basePolicy.id, .ruleCollectionGroups[]?.id,`,
    `      (.ruleCollections[]?.rules[]? | .sourceIpGroups[]?, .destinationIpGroups[]?)]`,
    `    | map(select(.) | ascii_downcase) - $seen | unique[]' --args "\${ids[@]}" <<< "$data")`,
    'done',
    options.output === 'file' ? `set -C; ${output} > firewall-configuration.json)` : `${output})`,
  )
  return lines.join('\n')
}

function powershellExport(options: FirewallExportCommandOptions): string {
  const cli = options.environment === 'powershell-cli'
  const firewall = options.firewallName.trim()
  const policy = options.policyName.trim()
  const subscription = cli ? '' : options.subscription.trim()
  const lines = [
    cli
      ? "& { $ErrorActionPreference = 'Stop'; $PSNativeCommandUseErrorActionPreference = $true"
      : "& { $ErrorActionPreference = 'Stop'",
    cli
      ? `function Read-Arm($ids) { az resource show --ids $ids --api-version ${AZURE_FIREWALL_API_VERSION} -o json | ConvertFrom-Json }`
      : `function Read-Arm($ids) {
  foreach ($id in $ids) {
    $r = Get-AzResource -ResourceId $id -ApiVersion '${AZURE_FIREWALL_API_VERSION}' -ExpandProperties
    @{ id=$r.ResourceId; name=$r.Name; type=$r.ResourceType; properties=$r.Properties }
  }
}`,
  ]
  if (subscription) {
    lines.push(
      '$original = Get-AzContext',
      'try {',
      `Set-AzContext -Subscription ${powershellLiteral(subscription)} -Scope Process | Out-Null`,
    )
  }
  if (firewall) {
    lines.push(
      `$fw = @(${resourceLookup(options, 'azureFirewalls')})`,
      "if (!$fw -or $fw.Count -ne 1) { throw 'Expected one firewall' }",
      '$attached = (Read-Arm $fw).properties.firewallPolicy.id',
      "if (!$attached) { throw 'No attached policy' }",
    )
  }
  if (policy) {
    lines.push(
      `$policy = @(${resourceLookup(options, 'firewallPolicies')})`,
      "if (!$policy -or $policy.Count -ne 1) { throw 'Expected one policy' }",
      `$next = @($policy; (Read-Arm $policy).properties.childPolicies.id${firewall ? '; $attached' : ''}) | Where-Object { $_ } | Sort-Object -Unique`,
    )
  }
  const selected = policy ? '$policy[0]' : '$attached'
  const selection = firewall && policy ? '' : `; selectedPolicyId=${selected}`
  const output =
    options.output === 'file' ? ' | Out-File firewall-configuration.json -NoClobber' : ''
  lines.push(
    policy ? '$data = @()' : '$data = @(); $next = $attached',
    'while ($next) {',
    '  $batch = @(Read-Arm $next)',
    "  if ($next | Where-Object { $_ -notin $batch.id }) { throw 'Missing resource' }",
    '  $data += $batch; $p = $batch.properties; $rules = $p.ruleCollections.rules',
    '  $next = @($p.basePolicy.id; $p.ruleCollectionGroups.id; $rules.sourceIpGroups; $rules.destinationIpGroups) |',
    '    Where-Object { $_ -and $_ -notin $data.id } | Sort-Object -Unique',
    '}',
    `@{ resources=$data${selection} } | ConvertTo-Json -Depth 100 -Compress${output}`,
  )
  if (subscription) {
    lines.push('} finally { Select-AzContext -Name $original.Name -Scope Process | Out-Null }')
  }
  lines.push('}')
  return lines.join('\n')
}
