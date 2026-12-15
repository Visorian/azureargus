# Check the rendered application against the input parameters, independently of module nesting.
def public($p; $app; $container):
  ($p.targetVersion // $defaultVersion) as $version
  | ($version | test("^(0|[1-9][0-9]*)([.](0|[1-9][0-9]*)){2}$"))
    and ($app.identity == null)
    and ($app.properties.configuration.secrets == null)
    and ($container.image == ($p.targetImage // "ghcr.io/visorian/azureargus:\($version)"))
    and ($container.env == [
      {name: "NUXT_DEPLOYMENT_MODE", value: "anonymous"},
      (if $p.delegatedClientId then
        {name: "NUXT_PUBLIC_LOG_ANALYTICS_DELEGATED_CLIENT_ID", value: $p.delegatedClientId}
       else empty end)
    ]);

def managed($p; $app; $container):
  $app.properties.configuration.secrets as $secrets
  | ($container.env | INDEX(.name)) as $env
  | ({
      NUXT_OIDC_PROVIDERS_ENTRA_CLIENT_SECRET: $p.login.clientSecretUrl,
      NUXT_OIDC_SESSION_SECRET: $p.login.sessionSecretUrl,
      NUXT_OIDC_AUTH_SESSION_SECRET: $p.login.authSessionSecretUrl,
      NUXT_OIDC_TOKEN_KEY: $p.login.tokenKeyUrl,
      NUXT_EVENT_HUB_CONNECTION_STRING: $p.sources.eventHub.connectionStringUrl,
      NUXT_LOG_ANALYTICS_CLIENT_SECRET: $p.sources.logAnalytics.clientSecretUrl
    } | with_entries(select(.value))) as $references
  | $container.image == $p.targetImage
    and $app.identity.type == "UserAssigned"
    and ($app.identity.userAssignedIdentities | keys) == [$p.managedIdentityResourceId]
    and $env.NUXT_DEPLOYMENT_MODE.value == "managed"
    and $env.NUXT_REQUIRED_OPERATOR_ROLE.value == $p.requiredOperatorRole
    and $env.NUXT_OIDC_PROVIDERS_ENTRA_CLIENT_ID.value == $p.login.clientId
    and $env.NUXT_OIDC_PROVIDERS_ENTRA_REDIRECT_URI.value == $p.login.redirectUri
    and ($env.NUXT_OIDC_PROVIDERS_ENTRA_AUTHORIZATION_URL.value | contains($p.login.tenantId) and contains("/authorize"))
    and ($env.NUXT_OIDC_PROVIDERS_ENTRA_TOKEN_URL.value | contains($p.login.tenantId) and contains("/token"))
    and $env.NUXT_EVENT_HUB_NAME.value == $p.sources.eventHub.name
    and $env.NUXT_LOG_ANALYTICS_TENANT_ID.value == $p.sources.logAnalytics.tenantId
    and $env.NUXT_LOG_ANALYTICS_CLIENT_ID.value == $p.sources.logAnalytics.clientId
    and $env.NUXT_LOG_ANALYTICS_WORKSPACE_ID.value == $p.sources.logAnalytics.workspaceId
    and ($secrets | length) == ($references | length)
    and all($secrets[]; .identity == $p.managedIdentityResourceId and (has("value") | not))
    and ([$container.env[] | select(.secretRef) | .name] | sort) == ($references | keys)
    and all($references | to_entries[];
      . as $ref
      | ($env[$ref.key] | has("value") | not)
        and any($secrets[]; .name == $env[$ref.key].secretRef and .keyVaultUrl == $ref.value));

($parameters[0].parameters | map_values(.value)) as $p
| (.predictedResources | INDEX(.type)) as $resources
| $resources["Microsoft.App/containerApps"] as $app
| $resources["Microsoft.App/managedEnvironments"] as $environment
| $app.properties.template.containers[0] as $container
| $app.properties.configuration.ingress as $ingress
| (($p.targetVersion // $defaultVersion) | split(".") | map(tonumber)) as $version
| ($p.sources == null and $version <= [0,5,0]) as $legacy
| .diagnostics == []
  and (if ($p.managedEnvironmentResourceId // "") != "" then
    (.predictedResources | length) == 1 and $app.properties.environmentId == $p.managedEnvironmentResourceId
  else
    (.predictedResources | length) == 2 and $environment != null
    and $environment.location == $app.location
    and ($p.managedEnvironmentName == null or $environment.name == $p.managedEnvironmentName)
  end)
  and ($p.applicationName == null or $app.name == $p.applicationName)
  and ($p.location == null or $app.location == $p.location)
  and .outputs.customDomainName == ($p.customDomainName // "")
  and ($p.sources != null or .outputs.legacyProbes == $legacy)
  and $ingress.allowInsecure == false and $ingress.targetPort == 3000
  and $ingress.external == ($p.sources == null or $p.ingressExternal == true)
  and $ingress.customDomains == (if $p.customDomainName then [{bindingType: "Auto", name: $p.customDomainName}] else null end)
  and $app.properties.template.scale == {maxReplicas: 1, minReplicas: 0}
  and $container.name == "azureargus"
  and ([$container.probes[].type] | sort) == ["Liveness","Readiness","Startup"]
  and all($container.probes[]; .httpGet.port == 3000 and .httpGet.path == (
    if $legacy then "/api/capabilities" elif .type == "Readiness" then "/api/ready" else "/api/live" end))
  and (if $p.sources then managed($p; $app; $container) else public($p; $app; $container) end)
