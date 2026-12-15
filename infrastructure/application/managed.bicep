targetScope = 'resourceGroup'

@minLength(1)
type requiredString = string

@sealed()
type entraLogin = {
  tenantId: requiredString
  clientId: requiredString
  redirectUri: requiredString
  clientSecretUrl: requiredString
  sessionSecretUrl: requiredString
  authSessionSecretUrl: requiredString
  tokenKeyUrl: requiredString
}

@sealed()
type eventHubSource = {
  connectionStringUrl: requiredString
  @description('Required when the connection string has no EntityPath.')
  name: requiredString?
}

@sealed()
type logAnalyticsSource = {
  tenantId: requiredString
  clientId: requiredString
  workspaceId: requiredString
  clientSecretUrl: requiredString
}

@sealed()
type eventHubOnly = {
  kind: 'eventHub'
  eventHub: eventHubSource
}

@sealed()
type logAnalyticsOnly = {
  kind: 'logAnalytics'
  logAnalytics: logAnalyticsSource
}

@sealed()
type bothSources = {
  kind: 'both'
  eventHub: eventHubSource
  logAnalytics: logAnalyticsSource
}

@discriminator('kind')
type managedSources = eventHubOnly | logAnalyticsOnly | bothSources

@description('Region for the Container App. Must match the supplied environment.')
param location string = resourceGroup().location

@description('Container App name.')
param applicationName requiredString

@description('Explicit Azure Argus image with managed mode and /api/live and /api/ready endpoints.')
param targetImage requiredString

@description('Existing Container Apps environment resource ID. Leave empty to create a dedicated environment.')
param managedEnvironmentResourceId string = ''

@description('Expose the app outside its Container Apps environment.')
param ingressExternal bool = false

@description('Custom hostname. Leave empty during initial DNS bootstrap.')
param customDomainName string = ''

@description('Resource ID of an existing user-assigned managed identity with read access to each Key Vault secret.')
param managedIdentityResourceId requiredString

@description('Entra application role required for access.')
param requiredOperatorRole requiredString

@description('Entra application login. Supply Key Vault secret URLs for the client and session secrets and token key.')
param login entraLogin

@description('At least one managed source. Use Key Vault secret URLs for connection strings and client secrets.')
param sources managedSources

var entraEndpoint = '${uri(environment().authentication.loginEndpoint, '/')}${login.tenantId}/oauth2/v2.0'
var eventHub = sources.kind == 'logAnalytics' ? null : sources.eventHub
var logAnalytics = sources.kind == 'eventHub' ? null : sources.logAnalytics

module application './application.bicep' = {
  name: '${applicationName}-deployment'
  params: {
    location: location
    managedEnvironmentName: 'azureargus-env-${uniqueString(resourceGroup().id, applicationName)}'
    managedEnvironmentResourceId: managedEnvironmentResourceId
    applicationName: applicationName
    containerImage: targetImage
    customDomainName: customDomainName
    ingressExternal: ingressExternal
    environmentVariables: {
      NUXT_DEPLOYMENT_MODE: 'managed'
      NUXT_REQUIRED_OPERATOR_ROLE: requiredOperatorRole
      NUXT_OIDC_PROVIDERS_ENTRA_CLIENT_ID: login.clientId
      NUXT_OIDC_PROVIDERS_ENTRA_REDIRECT_URI: login.redirectUri
      NUXT_OIDC_PROVIDERS_ENTRA_AUTHORIZATION_URL: '${entraEndpoint}/authorize'
      NUXT_OIDC_PROVIDERS_ENTRA_TOKEN_URL: '${entraEndpoint}/token'
      NUXT_OIDC_PROVIDERS_ENTRA_LOGOUT_URL: '${entraEndpoint}/logout'
      ...(empty(eventHub.?name)
        ? {}
        : {
            NUXT_EVENT_HUB_NAME: eventHub!.name!
          })
      ...(logAnalytics == null
        ? {}
        : {
            NUXT_LOG_ANALYTICS_TENANT_ID: logAnalytics.tenantId
            NUXT_LOG_ANALYTICS_CLIENT_ID: logAnalytics.clientId
            NUXT_LOG_ANALYTICS_WORKSPACE_ID: logAnalytics.workspaceId
          })
    }
    vault: {
      identityResourceId: managedIdentityResourceId
      references: [
        {
          name: 'entra-client'
          variable: 'NUXT_OIDC_PROVIDERS_ENTRA_CLIENT_SECRET'
          keyVaultUrl: login.clientSecretUrl
        }
        {
          name: 'session'
          variable: 'NUXT_OIDC_SESSION_SECRET'
          keyVaultUrl: login.sessionSecretUrl
        }
        {
          name: 'auth-session'
          variable: 'NUXT_OIDC_AUTH_SESSION_SECRET'
          keyVaultUrl: login.authSessionSecretUrl
        }
        {
          name: 'token-key'
          variable: 'NUXT_OIDC_TOKEN_KEY'
          keyVaultUrl: login.tokenKeyUrl
        }
        ...(eventHub == null
          ? []
          : [
              {
                name: 'event-hub'
                variable: 'NUXT_EVENT_HUB_CONNECTION_STRING'
                keyVaultUrl: eventHub.connectionStringUrl
              }
            ])
        ...(logAnalytics == null
          ? []
          : [
              {
                name: 'log-analytics-client'
                variable: 'NUXT_LOG_ANALYTICS_CLIENT_SECRET'
                keyVaultUrl: logAnalytics.clientSecretUrl
              }
            ])
      ]
    }
  }
}

output applicationName string = application.outputs.applicationName
output applicationResourceId string = application.outputs.applicationResourceId
output applicationUrl string = application.outputs.applicationUrl
output customDomainName string = customDomainName
output environmentName string = application.outputs.environmentName
output environmentResourceId string = application.outputs.environmentResourceId
