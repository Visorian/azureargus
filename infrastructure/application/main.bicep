targetScope = 'resourceGroup'

@description('Optional. Azure region for the Container Apps resources.')
param location string = resourceGroup().location

@description('Optional. Multitenant Entra application client ID used for temporary Log Analytics access.')
param delegatedClientId string = ''

@minLength(5)
@maxLength(70)
@description('Optional. Stable Azure Argus container version in X.Y.Z form.')
param targetVersion string = '0.5.0'

@description('Optional. Immutable Azure Argus image reference. Set targetVersion to match this image for health checks.')
param targetImage string = ''

@description('Optional. Managed Environment name. A deployment-specific name is generated when empty.')
param managedEnvironmentName string = ''

@description('Optional. Existing Container Apps environment resource ID. When set, managedEnvironmentName is ignored.')
param managedEnvironmentResourceId string = ''

@description('Optional. Container App name. A deployment-specific name is generated when empty.')
param applicationName string = ''

@description('Optional. Custom hostname. Leave empty during initial DNS bootstrap.')
param customDomainName string = ''

var containerImage = empty(targetImage) ? 'ghcr.io/visorian/azureargus:${targetVersion}' : targetImage
var resourceSuffix = uniqueString(subscription().id, resourceGroup().id)
var resolvedEnvironmentName = empty(managedEnvironmentName)
  ? 'azureargus-env-${resourceSuffix}'
  : managedEnvironmentName
var resolvedApplicationName = empty(applicationName) ? 'azureargus-${resourceSuffix}' : applicationName

// Recovery deployments pass the version matching the selected digest. Older releases lack health routes.
var version = split(targetVersion, '.')
var useLegacyProbes = int(version[0]) == 0 && (int(version[1]) < 5 || (int(version[1]) == 5 && int(version[2]) == 0))

module application './application.bicep' = {
  name: '${resolvedApplicationName}-deployment'
  params: {
    location: location
    managedEnvironmentName: resolvedEnvironmentName
    managedEnvironmentResourceId: managedEnvironmentResourceId
    applicationName: resolvedApplicationName
    containerImage: containerImage
    customDomainName: customDomainName
    ingressExternal: true
    useLegacyProbes: useLegacyProbes
    environmentVariables: {
      NUXT_DEPLOYMENT_MODE: 'anonymous'
      ...(empty(delegatedClientId)
        ? {}
        : {
            NUXT_PUBLIC_LOG_ANALYTICS_DELEGATED_CLIENT_ID: delegatedClientId
          })
    }
  }
}

output applicationName string = application.outputs.applicationName
output applicationResourceId string = application.outputs.applicationResourceId
output applicationUrl string = application.outputs.applicationUrl
output customDomainName string = customDomainName
output legacyProbes bool = useLegacyProbes
output environmentName string = application.outputs.environmentName
output environmentResourceId string = application.outputs.environmentResourceId
