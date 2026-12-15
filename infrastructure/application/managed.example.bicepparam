using './managed.bicep'

// Replace these placeholders with your own existing resource IDs, secret URLs, and published image digest.
var resourceGroupId = '/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/example'
var secrets = 'https://example.vault.azure.net/secrets'
var tenantId = '11111111-1111-1111-1111-111111111111'

param location = 'germanywestcentral'
param applicationName = 'azureargus-managed'
param targetImage = 'ghcr.io/visorian/azureargus@sha256:0000000000000000000000000000000000000000000000000000000000000000'
param managedEnvironmentResourceId = '${resourceGroupId}/providers/Microsoft.App/managedEnvironments/example'
param managedIdentityResourceId = '${resourceGroupId}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/example'
param requiredOperatorRole = 'AzureArgus.Operator'
param login = {
  tenantId: tenantId
  clientId: '22222222-2222-2222-2222-222222222222'
  redirectUri: 'https://azureargus-managed.internal.example.com/auth/entra/callback'
  clientSecretUrl: '${secrets}/entra-client'
  sessionSecretUrl: '${secrets}/session'
  authSessionSecretUrl: '${secrets}/auth-session'
  tokenKeyUrl: '${secrets}/token-key'
}

param sources = {
  kind: 'both'
  eventHub: {
    connectionStringUrl: '${secrets}/event-hub'
    name: 'example-hub'
  }
  logAnalytics: {
    tenantId: tenantId
    clientId: '33333333-3333-3333-3333-333333333333'
    workspaceId: '44444444-4444-4444-4444-444444444444'
    clientSecretUrl: '${secrets}/log-analytics-client'
  }
}
