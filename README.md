![Azure Argus — Azure Firewall Analytics](./docs/assets/azure-argus-social-preview.svg)

# Azure Argus

Browser workspace for receiving, inspecting, and querying Azure Firewall logs. Use the
[public hosted instance](#use-public-hosted-instance) or [deploy Azure Argus](#deploy-your-own-instance)
into your own Azure environment.

## Contents

- [Features](#features)
- [Live Event Hub streaming](#live-event-hub-streaming)
- [DNS analytics](#dns-analytics)
- [Firewall rule analyzer](#firewall-rule-analyzer)
- [Quick start](#quick-start)
  - [Use public hosted instance](#use-public-hosted-instance)
  - [Deploy your own instance](#deploy-your-own-instance)
- [Set up Azure data sources](#set-up-azure-data-sources)
  - [Event Hub and firewall diagnostics](#event-hub-and-firewall-diagnostics)
  - [Log Analytics and DNS](#log-analytics-and-dns)
- [Deployment modes](#deployment-modes)
  - [Temporary mode](#temporary-mode)
  - [Managed mode](#managed-mode)
- [Configuration reference](#configuration-reference)
  - [Application deployment](#application-deployment)
  - [Custom domains](#custom-domains)
  - [Important settings](#important-settings)
  - [IP geolocation](#ip-geolocation)
- [Development and contributing](#development-and-contributing)
- [License](#license)

## Features

- Stream live Azure Firewall logs from Event Hubs with pause, resume, filtering, and wall-time lag.
- Query historical network, application, NAT, and DNS data through Azure Log Analytics.
- Search, sort, filter, and inspect raw records in a virtualized high-volume table.
- Add or remove filters directly from filterable table values.
- Optionally retain normalized logs in browser storage for local analysis.
- Resolve public destination IPs to country flags.
- Inspect effective firewall policy order and trace new connections, including inherited rules and IP groups.
- Run without application login in [temporary mode](#temporary-mode), or use fixed data sources and
  OIDC login in [managed mode](#managed-mode).

## Live Event Hub streaming

![Azure Argus showing live Azure Firewall logs streamed from Event Hub](./docs/assets/azure-argus-eventhub-streaming.png)

## DNS analytics

![Azure Argus showing DNS activity and analysis controls](./docs/assets/azure-argus-dns-analytics.png)

## Firewall rule analyzer

Open **Rule analyzer** to see collections in processing order and test a new connection. Select a
child policy to combine it with its base policy. Sibling policies remain separate. Azure rejects
a base policy that itself inherits from another policy; deeper imported chains are flagged as
indeterminate.

Enter one source IPv4 address, destination IPv4 address, and port, then select **Simulate connection**.
For application rules, choose the application protocol and enter the client's hostname in **Host / SNI**.
**Inspect evaluation** opens the relevant collection; search filters the list without changing its
processing positions. CIDRs and ranges are supported in policy rules and IP groups, while each
connection test uses a single source address.
Each import starts with blank source and destination fields. **Use example** fills a sample connection.
When a bundle contains several policies and no selected target, choose a policy before simulating.
**Download snapshot** saves the selected policy ID so you can test the same policy after reimport.

### Compare configurations

Choose **Compare configurations**. The active configuration starts on the left. You can also
start with two empty slots. Choose, drop or paste JSON on either side, then select **Compare**.

The **Rules** table shows both exports across all policies. Green marks additions on the right,
red marks removals from the left and blue marks changes. Expand a rule to compare its values.
Select **Changes only** to include rules affected by IP group updates alongside direct edits.
The **Added**, **Changed** and **Removed** filters count rules separately from other resources.

Use **Edit comparison** to swap, discard or replace files. **Exit comparison** returns to the
original configuration and connection test. The browser processes both files locally.

The analyzer matches policies and IP groups by resource ID and rules by name within their
collection. A change in capitalization counts as an edit. Other renames and moves between
collections appear as a removal and an addition. Check incomplete exports before treating a missing resource as a deletion.

### Import configurations

Paste Azure CLI or REST JSON, upload JSON files together, or connect to Azure and enter policy or
policy-backed firewall resource IDs. Live loading reads each selected policy, its ancestors, all
collection groups, and referenced IP groups. It uses the same browser Azure sign-in configuration
as delegated Log Analytics in temporary mode and requires read access to those resources. Managed
deployments support file and text imports. Import and simulation work without signing in to Azure.

For offline imports, choose **Get export command**. Under **Export by**, choose **Policy** and
enter just the policy name, or choose **Firewall** to use the firewall's attached policy.
The export follows parent policies to the root. On import, the analyzer selects the named
or attached policy automatically. Subscription and resource group are optional.

If you name a base policy, the export also includes its child policies. To compare a firewall's
attached policy with another policy, choose **Both**, enter both names and select the policy
to evaluate after import.

Choose Azure CLI in Bash, Azure PowerShell, or Azure CLI in PowerShell. Copy the **Self-contained**
script and paste it into Azure Cloud Shell. It reads the configuration and referenced IP groups
directly from Azure. For a shorter command, **Download helper** fetches and runs the export script
from the application's Git revision on GitHub.

Choose **Text to paste** to copy the JSON into the analyzer, or **JSON file to upload** to save
`firewall-configuration.json` in Cloud Shell. The export preserves any existing file with that name.
Rename or remove it before running another file export.

For manual imports, include the policies, their complete collection groups, and the IP groups.
A raw policy response contains references rather than the rules. Separate JSON responses can be
pasted one after another or wrapped in a `resources` array. ARM template imports require resolved
values. Definite results require a complete `ruleCollectionGroups` reference list on every policy.
A template or projection without that list remains indeterminate, even if it contains nested groups.
The export command and live loader include the list. The declared group IDs must match the loaded
groups for each policy. Resolve ARM expressions and supply a valid translation target and port for
each DNAT rule before importing.

The analyzer evaluates new connections against configured DNAT, network, and application rules.
It shows unresolved matches when a result depends on missing data, service tags, firewall DNS,
URL or category classification, application destination addresses, geography, Kubernetes selectors,
or built-in infrastructure rules. Threat intelligence, IDPS, TLS
inspection, routing, and established connection state can affect actual traffic. Results describe
configured-rule decisions rather than a guarantee that a connection will succeed.

Collection order follows Microsoft's [rule processing documentation](https://learn.microsoft.com/en-us/azure/firewall/rule-processing).
Parent DNAT collections are excluded from a child's effective rules according to the explicit
[policy inheritance documentation](https://learn.microsoft.com/en-us/azure/firewall-manager/policy-overview),
which conflicts with the parent DNAT entries in Microsoft's processing example.

## Quick start

### Use public hosted instance

Open [azureargus.vsrn.cc](https://azureargus.vsrn.cc). Public instance uses
[temporary mode](#temporary-mode), so no Azure Argus deployment or application login is required.

Choose data source:

- For live firewall events, [deploy Event Hub and firewall diagnostics](#event-hub-and-firewall-diagnostics),
  copy generated listen-only connection string, then connect it in **Live Event Hub settings**.
- For historical logs and DNS analysis, first [configure Log Analytics ingestion](#log-analytics-and-dns),
  then [connect delegated Log Analytics access](#use-delegated-log-analytics-as-an-operator).

### Deploy your own instance

[![Deploy Azure Argus to Azure](https://aka.ms/deploytoazurebutton)](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2FVisorian%2Fazureargus%2Fmain%2Finfrastructure%2Fapplication%2Fazuredeploy.json)

Template deploys Azure Argus to Azure Container Apps in [temporary mode](#temporary-mode). After
deployment, [prepare data sources](#set-up-azure-data-sources). For fixed server-side data sources and
application login, use [managed mode](#managed-mode).

Review [application deployment details](#application-deployment) and
[Azure Container Apps pricing](https://azure.microsoft.com/pricing/details/container-apps/) before
deployment.

## Set up Azure data sources

Data-source setup is shared by public, self-hosted temporary, and managed deployments. Temporary mode
uses credentials supplied by operator in browser. Managed mode keeps fixed credentials server-side.

### Event Hub and firewall diagnostics

Choose whether to create only Event Hub resources or also configure diagnostic forwarding from
existing Azure Firewall. Both templates create one-throughput-unit Standard Event Hubs namespace,
Event Hub, and entity-level `azureargus-listen` policy.

**Event Hub only**

[![Deploy Event Hub only to Azure](https://aka.ms/deploytoazurebutton)](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2FVisorian%2Fazureargus%2Fmain%2Finfrastructure%2Fevent-hub%2Fazuredeploy-event-hub-only.json)

**Event Hub and firewall diagnostics**

[![Deploy Event Hub and firewall diagnostics to Azure](https://aka.ms/deploytoazurebutton)](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2FVisorian%2Fazureargus%2Fmain%2Finfrastructure%2Fevent-hub%2Fazuredeploy.json)

#### Before deployment

- For firewall diagnostics, select subscription containing firewall. Event Hubs and firewall resource
  groups must be in same subscription.
- Verify Event Hubs Standard is available in firewall region. Template creates namespace in that
  region because regional diagnostic destinations must match.
- Firewall supports at most five diagnostic settings. Diagnostics deployment uses one.
- Standard namespace incurs charges until deleted. Check current
  [regional pricing](https://azure.microsoft.com/pricing/details/event-hubs/).

#### Required permissions

Deploying identity needs these control-plane permissions, directly or through broader roles:

- On selected Event Hubs resource group: `Microsoft.Resources/deployments/*`; resource management
  access for Event Hubs namespaces, event hubs, and authorization rules;
  `Microsoft.EventHub/namespaces/authorizationRules/listkeys/action`; and
  `Microsoft.EventHub/namespaces/eventhubs/authorizationRules/listkeys/action`.
- For firewall diagnostics, on firewall resource group: `Microsoft.Resources/deployments/*`,
  `Microsoft.Network/azureFirewalls/read`, `Microsoft.Insights/diagnosticSettings/read`, and
  `Microsoft.Insights/diagnosticSettings/write`.

#### Deployment parameters and outputs

In portal, choose Event Hubs resource group as deployment resource group. Both templates accept:

- **Event Hub name** (default `azureargus`).
- **Event Hub retention hours** (default `1`, range `1`–`168`).

For Event Hub only, **Location** defaults to the resource group's region. Choose the firewall's
region if you plan to add forwarding later. To attach diagnostics to a compatible existing hub,
deploy [the diagnostic setting](./infrastructure/event-hub/diagnostic-setting.bicep) in the firewall
resource group. Supply the firewall name, a new diagnostic setting name, the hub name and a namespace
authorization rule ID for Azure Monitor. The hub-only deployment provides that ID as
`diagnosticAuthorizationRuleResourceId`. Keep using the separate listen-only policy in Azure Argus.

Diagnostics template also requires:

- **Firewall resource group name**.
- **Firewall name**.

Both deployments output generated namespace and Event Hub identities. Diagnostics deployment also
outputs exact diagnostic-setting name and resource ID. It uses namespace
`RootManageSharedAccessKey` only for Azure Monitor diagnostic delivery. Both deployments create
separate event-hub-level `azureargus-listen` policy with only `Listen` permission for Azure Argus.

#### Connect Azure Argus

1. Open generated namespace, select Event Hub, then open **Shared access policies** >
   **azureargus-listen**.
2. Copy **Primary Connection String**. It must contain `EntityPath=<event-hub-name>`. Never use
   namespace-level or `RootManageSharedAccessKey` connection string in Azure Argus.
3. In temporary mode, paste connection string into **Live Event Hub settings** and connect. Leave
   consumer group as `$Default` unless another consumer group is intentional. In
   [managed mode](#configure-fixed-data-sources), set connection string server-side instead.

Treat connection string as secret: do not include it in screenshots, logs, issues, or chat. It
remains in memory unless **Remember connection string** stores it unencrypted in browser storage.

#### Retention and delivery

Event Hub retention controls how long Azure retains unread broker events; default is one hour. Event
Hub lookback controls where Azure Argus starts reading within retained stream and remains 1–15
minutes. Local log retention separately stores records already received by browser, optionally up to
100,000 records for 24 hours.

After diagnostic-setting creation, check once per minute for incoming events; they usually start
flowing within 20 minutes. See
[Azure Monitor diagnostic settings](https://learn.microsoft.com/azure/azure-monitor/platform/diagnostic-settings)
and [Event Hubs connection-string guidance](https://learn.microsoft.com/azure/event-hubs/event-hubs-get-connection-string).

#### Cleanup

1. Disconnect Azure Argus, uncheck **Remember connection string**, reload page, and confirm connection
   string remains cleared. Complete this before deleting `azureargus-listen` or Event Hubs resources.
2. If firewall diagnostics were deployed, record `diagnosticSettingName` and
   `diagnosticSettingResourceId` from deployment outputs. On firewall, delete only that exact
   diagnostic setting. Do not remove unrelated firewall settings. Check once per minute and continue
   after setting is absent twice in row. Event Hub-only deployments skip this step.
3. Delete generated namespace identified by `eventHubNamespaceName` to stop Standard namespace
   charges. Delete selected resource group only when dedicated to this deployment and empty of
   unrelated resources. To revoke browser access while retaining forwarding, delete only
   event-hub-level `azureargus-listen` policy.

Cleanup requires delete permission for exact diagnostic setting and listener policy or namespace
being removed.

### Log Analytics and DNS

Log Analytics provides historical queries and DNS analysis. If workspace already receives required
Azure Firewall resource-specific logs, continue with authorization for [temporary mode](#temporary-mode)
or [managed mode](#managed-mode).

#### Configure Azure Firewall ingestion

1. Create or select Log Analytics workspace. Record workspace ID GUID, not ARM resource ID.
2. On Azure Firewall, add separate diagnostic setting, select **Send to Log Analytics workspace**,
   choose workspace, and use **Resource specific** destination tables.
3. Select structured Network Rule (`AZFWNetworkRule`), Application Rule (`AZFWApplicationRule`), and
   NAT Rule (`AZFWNatRule`) categories. For DNS troubleshooting, also enable available DNS Query,
   DNS Flow Trace, Internal FQDN Resolution Failure, and Flow Trace categories as needed. DNS Flow
   Trace supports Log Analytics or Storage, not Event Hub.

Resource-specific tables are recommended for new setups. Azure Argus can query existing
`AzureDiagnostics` network-rule data, but full core-category coverage requires structured tables.
Log delivery can take up to 30 minutes after diagnostic settings change.

## Deployment modes

|                        | [Temporary mode](#temporary-mode)                        | [Managed mode](#managed-mode)                 |
| ---------------------- | -------------------------------------------------------- | --------------------------------------------- |
| Azure Argus login      | None                                                     | Required OIDC login                           |
| Event Hub              | User enters listen-only SAS in browser                   | Deployment supplies fixed server-side SAS     |
| Log Analytics          | Signed-in user's delegated access                        | Fixed service principal and workspace         |
| Credential lifetime    | Browser memory unless Event Hub credential is remembered | Server environment; never returned to browser |
| Available data sources | Event Hub plus optional delegated Log Analytics          | Only fully configured fixed sources           |

Set `NUXT_DEPLOYMENT_MODE=anonymous` for temporary mode or `NUXT_DEPLOYMENT_MODE=managed` for
fixed sources with application login and an operator role. The public and managed templates set this
value. An explicit anonymous deployment rejects fixed sources and application login credentials.
Managed deployments disable temporary Event Hub, delegated Log Analytics and live policy reads even
when a public client ID is present.

Existing installations that omit the mode still infer it from their settings. Fixed sources require
complete OIDC configuration. Set `NUXT_REQUIRED_OPERATOR_ROLE` to enforce role membership on an
existing installation. Without that setting, any signed-in application user can access all configured
sources. Login credentials alone, partial sources and invalid combinations fail readiness.

**Before upgrading a self-hosted installation**, check for an Entra login client ID, client secret
or required role without a fixed source. Earlier versions could start in temporary mode with these
settings. Remove unused application login settings to keep temporary access, or configure a complete
fixed source and login for managed access. The public delegated client ID alone still works.

### Temporary mode

Temporary mode runs without Azure Argus login. Users provide Event Hub credential or use their own
delegated Log Analytics access. No environment variables are required for Event Hub-only use.

Public hosted instance already runs in temporary mode. Self-hosters can use same Event Hub flow and
optionally [enable delegated Log Analytics](#enable-delegated-log-analytics-for-self-hosted-instance).

In temporary mode, browser sends Azure discovery directly to `management.azure.com` and Log
Analytics queries directly to `api.loganalytics.azure.com`. Azure Argus server has no temporary Log
Analytics proxy and does not receive delegated tokens, workspace metadata, generated queries, or
complete query responses. Two same-origin boundaries remain: Entra admin-consent responses can put
tenant ID, consent status, or error metadata in hosting access logs, and destination IPs are submitted
individually to `/api/ip-country` for country lookup.

#### Use delegated Log Analytics as an operator

Before connecting:

- If application consent is not already granted, tenant admin must use Azure Argus **Grant tenant
  consent** action once for target tenant. Consent creates tenant-local enterprise application/service
  principal; it does not grant workspace data access.
- Signed-in users or groups need `Log Analytics Data Reader` at workspace scope.

In Azure Argus, connect Azure account, select directory, grant or refresh consent, select workspace,
then run query. Azure Resource Manager discovery and Log Analytics query authorization use separate
tokens. Tokens and selected IDs stay in browser memory and clear on disconnect or page exit. See
[multitenant enterprise application setup](https://learn.microsoft.com/entra/identity/enterprise-apps/create-service-principal-cross-tenant).

#### Enable delegated Log Analytics for self-hosted instance

1. In home tenant, create Microsoft Entra app registration with **Accounts in any organizational
   directory**.
2. Under **Authentication**, add SPA redirect URI
   `https://YOUR_APP/log-analytics-redirect.html`. For local development, add
   `http://localhost:3000/log-analytics-redirect.html`.
3. Add delegated API permissions `Log Analytics API / Data.Read` and
   `Azure Service Management / user_impersonation`. No client secret is used.
4. Set browser-visible application client ID and restart Azure Argus:

   ```dotenv
   NUXT_PUBLIC_LOG_ANALYTICS_DELEGATED_CLIENT_ID=<application-client-id>
   ```

Do not set `Cross-Origin-Opener-Policy` on redirect bridge page; MSAL popup communication requires
opener context. Users still need [tenant consent and workspace access](#use-delegated-log-analytics-as-an-operator).

### Managed mode

Managed mode fixes data sources at deployment, requires Azure Argus login, and removes user-provided
source credentials. Log Analytics requests use authenticated server routes with fixed workspace and
service-principal credentials. Configure at least one complete fixed-source group plus all login
values.

#### Configure application login

Create a separate single-tenant Entra app registration for Azure Argus login. Register
`https://YOUR_APP/auth/entra/callback` as a **Web** redirect URI. Under **Authentication**, enable
**ID tokens** for [hybrid flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
(`code id_token`). Create a client secret for the login application.

Define an [app role](https://learn.microsoft.com/en-us/entra/identity-platform/howto-add-app-roles-in-apps)
for users and groups. In the enterprise application, set **Assignment required?** to **Yes** and
assign that role to the operators who may read **all configured sources**. Set the exact role value
below. The server checks the session's role claim on managed data requests and stream revalidation.
Data access uses the deployment's credentials, independent of each operator's personal Azure roles.
Use separate deployments for audiences with different data access requirements.

```dotenv
NUXT_DEPLOYMENT_MODE=managed
NUXT_REQUIRED_OPERATOR_ROLE=AzureArgus.Operator
NUXT_OIDC_PROVIDERS_ENTRA_CLIENT_ID=<login-application-client-id>
NUXT_OIDC_PROVIDERS_ENTRA_CLIENT_SECRET=<login-client-secret>
NUXT_OIDC_PROVIDERS_ENTRA_REDIRECT_URI=https://YOUR_APP/auth/entra/callback
NUXT_OIDC_PROVIDERS_ENTRA_AUTHORIZATION_URL=https://login.microsoftonline.com/<login-tenant-id>/oauth2/v2.0/authorize
NUXT_OIDC_PROVIDERS_ENTRA_TOKEN_URL=https://login.microsoftonline.com/<login-tenant-id>/oauth2/v2.0/token
NUXT_OIDC_SESSION_SECRET=<random-string-at-least-48-characters>
NUXT_OIDC_AUTH_SESSION_SECRET=<random-string-at-least-32-characters>
NUXT_OIDC_TOKEN_KEY=<base64-encoded-32-byte-key>
```

The optional logout endpoint uses `NUXT_OIDC_PROVIDERS_ENTRA_LOGOUT_URL`. Keep session keys stable
across restarts and store them with the other server secrets.

#### Configure fixed data sources

For Log Analytics, create independent Entra app registration/service principal and client secret.
Assign service principal `Log Analytics Data Reader` at target workspace, then set:

```dotenv
NUXT_LOG_ANALYTICS_TENANT_ID=<workspace-tenant-id>
NUXT_LOG_ANALYTICS_CLIENT_ID=<service-principal-client-id>
NUXT_LOG_ANALYTICS_CLIENT_SECRET=<service-principal-client-secret>
NUXT_LOG_ANALYTICS_WORKSPACE_ID=<workspace-id-guid>
```

Azure Argus uses OAuth client-credentials flow; no user consent is required. Login and Log Analytics
applications are independent and may belong to different tenants. See
[Log Analytics API app registration](https://learn.microsoft.com/azure/azure-monitor/logs/api/register-app-for-token)
and [`Log Analytics Data Reader` permissions](https://learn.microsoft.com/azure/role-based-access-control/built-in-roles/monitor#log-analytics-data-reader).

For fixed Event Hub, complete [Event Hub and firewall diagnostics](#event-hub-and-firewall-diagnostics),
keep listen-only SAS server-side, and set:

```dotenv
NUXT_EVENT_HUB_CONNECTION_STRING=<listen-only-connection-string>
NUXT_EVENT_HUB_NAME=<required-only-when-EntityPath-is-absent>
```

Current implementation does not support Microsoft Entra service-principal or managed-identity Event
Hub authentication. Connection-string-free managed Event Hub setup is unavailable.

## Configuration reference

### Application deployment

Application template deploys public temporary-mode Azure Argus to Azure Container Apps using stable
version image `ghcr.io/visorian/azureargus:0.5.0` by default. `targetVersion` can select another stable
release. Published release metadata records image digest as immutable release identity.

Application uses HTTPS ingress, scales from zero to one replica, and stores no Event Hub credential or
Azure token server-side. Anyone with generated URL can open application. Leave **Delegated Client
ID** empty for Event Hub-only use, or enter multitenant Entra application client ID to
[enable temporary Log Analytics](#enable-delegated-log-analytics-for-self-hosted-instance).

Event Hub and firewall resources use separate
[data-source deployments](#event-hub-and-firewall-diagnostics).

For managed sources, copy [the managed parameter example](./infrastructure/application/managed.example.bicepparam)
beside [the managed entry point](./infrastructure/application/managed.bicep). Replace the sample
resource IDs, login settings and image digest. Use a build that supports the managed role and health
endpoints. Give the user-assigned identity permission to read the referenced Key Vault secrets. The
identity retrieves secrets for the app. The Event Hub listener and Log Analytics service principal
still need their own data permissions.

Set `sources.kind` to `eventHub`, `logAnalytics` or `both` and include only the matching source
objects. Managed ingress defaults to internal. Set `ingressExternal` to `true` for access from
outside the Container Apps environment. Both templates can reuse an existing environment via
`managedEnvironmentResourceId` when `location` matches its region. Leave the ID empty to create one.

Deploy the completed parameter file with `az deployment group create --resource-group <group> --parameters infrastructure/application/managed.bicepparam`.
Check `/api/live` for the process and `/api/ready` for configuration. Readiness returns HTTP 503 for
invalid settings and makes no Azure calls. The running process still serves configuration errors at
`/api/capabilities` for the recovery page.

Container Apps [routes traffic only after readiness succeeds](https://learn.microsoft.com/en-us/azure/container-apps/health-probes).
The previous healthy revision keeps serving during an update. On a first deployment, an unready
revision has no public recovery page. Check the revision's system logs, verify the source and login
settings and confirm that the identity can read each Key Vault secret. If you have console access to
the running replica, query `http://127.0.0.1:3000/api/capabilities` there for configuration errors.

For public image overrides, set `targetVersion` to the version of the digest.
Releases through 0.5.0 use the older capabilities probe. Hosted deployments and recoveries check the
public mode and delegated access over HTTPS on the configured custom domain.

### Custom domains

For first-time custom-domain setup, deploy with **Custom Domain Name** empty, then use
`applicationName` and `applicationUrl` outputs to configure direct CNAME. Retrieve TXT verification
value with:

```bash
AZUREARGUS_DELEGATED_CLIENT_ID=<application-client-id> az deployment group create \
  --resource-group <resource-group> \
  --parameters infrastructure/application/public-gwc.bicepparam customDomainName=''

az containerapp show --resource-group <resource-group> --name <applicationName> \
  --query properties.customDomainVerificationId --output tsv
```

After external CNAME/TXT and any required DigiCert CAA policy are ready, configure managed
certificate in Container Apps portal. Subsequent deployments can set custom domain with automatic
binding. Template creates no Azure DNS or certificate resources.

### Important settings

| Setting                    | Behavior                                                                                      |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| Event Hub consumer group   | Defaults to `$Default`; shared group divides partitions among consumers                       |
| Event Hub lookback         | 1, 3, 5, 10, or 15 minutes; default set by `NUXT_PUBLIC_DEFAULT_LOOKBACK_MINUTES`             |
| Visible live rows          | 5,000 by default; filters access 50,000-record rolling buffer; newest replace oldest          |
| Network record correlation | Exact matching `AZFWNetworkRule` and `AzureFirewallNetworkRule` suppress legacy within window |
| Local log retention        | Optional browser IndexedDB; up to 100,000 parsed records for 24 hours                         |
| Log Analytics query        | Absolute range up to 24 hours; result limit 100–5,000                                         |
| Analysis source switch     | Log Analytics pauses the stream. The first valid query asks before clearing live results.     |

Editing a query preserves your live logs and DNS results. Returning to Live Event Hub cancels a
running query. Select Resume to continue a paused stream.

When you visit the rule analyzer, a managed stream stays connected and keeps its filters and
DNS results. Leaving a temporary Event Hub session asks for confirmation because disconnecting
clears its live and saved records.

### IP geolocation

`bun run geoip:update` downloads [pinned DB-IP Country Lite](./scripts/dbip-country-lite.pin.json)
release, verifies archive checksum and MMDB structure, then writes
`.data/dbip-country-lite.mmdb` atomically. File is ignored by Git and read only by Nitro server code;
browser receives only two-letter country results.

Published image bundles pinned database at read-only default path. For deployments that do not use
published image:

1. Run `bun run geoip:update` in controlled build or update job.
2. Mount resulting database read-only into every application instance.
3. Set `NUXT_IP_COUNTRY_DATABASE_PATH` to mounted file and restart instances after replacement.
4. Rate-limit anonymous `/api/ip-country` requests at edge, reject bodies larger than 2 KiB, and do
   not capture request bodies in access logs, APM, or traces.

Application remains usable without database, but destination flags stay disabled. Keep last valid
database when update fails. DB-IP serves only current and previous monthly release, so
[Refresh country database](./.github/workflows/refresh-country-database.yml) opens pull request with
new `release` and `archiveSha256` early each month. Merge it before old release disappears.

## Development and contributing

Local development requires [Bun](https://bun.sh/). Configuration keys and placeholders are in
[`.env.example`](./.env.example).

```bash
bun install
cp .env.example .env
bun run dev
```

Open `http://localhost:3000`. Test and release guidance is in
[CONTRIBUTING.md](./CONTRIBUTING.md).

## License

Published under [AGPL-3.0-only](./LICENSE).

IP geolocation data is provided by [DB-IP](https://db-ip.com) under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Disclaimer

Azure Argus is an independent open-source project. It is not affiliated with, endorsed by, sponsored
by, or otherwise associated with Microsoft Corporation or its subsidiaries. It is not an official
Microsoft product.

Microsoft and Azure are trademarks or registered trademarks of Microsoft Corporation in the United
States and/or other countries. All other trademarks are the property of their respective owners.
