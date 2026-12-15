targetScope = 'resourceGroup'

type secretReference = {
  @maxLength(20)
  name: string
  variable: string
  keyVaultUrl: string
}

param location string
param applicationName string
param managedEnvironmentName string
param managedEnvironmentResourceId string
param containerImage string
param customDomainName string
param ingressExternal bool
param environmentVariables {
  *: string
}
param vault {
  identityResourceId: string
  references: secretReference[]
}?
param useLegacyProbes bool = false

var livePath = useLegacyProbes ? '/api/capabilities' : '/api/live'
var settings = [
  for setting in items(environmentVariables): {
    name: setting.key
    value: setting.value
  }
]
var references = vault.?references ?? []
var secrets = [
  for reference in references: {
    name: reference.name
    keyVaultUrl: reference.keyVaultUrl
    identity: vault!.identityResourceId
  }
]
var secretSettings = [
  for reference in references: {
    name: reference.variable
    secretRef: reference.name
  }
]

module environment 'br/public:avm/res/app/managed-environment:0.15.0' = if (empty(managedEnvironmentResourceId)) {
  name: '${applicationName}-environment'
  params: {
    appLogsConfiguration: {
      destination: 'azure-monitor'
    }
    enableTelemetry: false
    location: location
    name: managedEnvironmentName
    publicNetworkAccess: 'Enabled'
    zoneRedundant: false
  }
}

var environmentId = empty(managedEnvironmentResourceId) ? environment!.outputs.resourceId : managedEnvironmentResourceId

module application 'br/public:avm/res/app/container-app:0.23.0' = {
  name: '${applicationName}-application'
  params: {
    activeRevisionsMode: 'Single'
    containers: [
      {
        env: concat(settings, secretSettings)
        image: containerImage
        name: 'azureargus'
        probes: [
          {
            failureThreshold: 30
            httpGet: {
              path: livePath
              port: 3000
            }
            initialDelaySeconds: 1
            periodSeconds: 2
            timeoutSeconds: 2
            type: 'Startup'
          }
          {
            failureThreshold: 3
            httpGet: {
              path: livePath
              port: 3000
            }
            periodSeconds: 10
            timeoutSeconds: 2
            type: 'Liveness'
          }
          {
            failureThreshold: 3
            httpGet: {
              path: useLegacyProbes ? '/api/capabilities' : '/api/ready'
              port: 3000
            }
            periodSeconds: 5
            timeoutSeconds: 2
            type: 'Readiness'
          }
        ]
        resources: {
          cpu: json('0.25')
          memory: '0.5Gi'
        }
      }
    ]
    customDomains: empty(customDomainName)
      ? null
      : [
          {
            bindingType: 'Auto'
            name: customDomainName
          }
        ]
    enableTelemetry: false
    environmentResourceId: environmentId
    ingressAllowInsecure: false
    ingressExternal: ingressExternal
    ingressTargetPort: 3000
    ingressTransport: 'auto'
    location: location
    managedIdentities: vault == null
      ? null
      : {
          userAssignedResourceIds: [
            vault!.identityResourceId
          ]
        }
    name: applicationName
    secrets: vault == null ? null : secrets
    scaleSettings: {
      maxReplicas: 1
      minReplicas: 0
    }
  }
}

output applicationName string = application.outputs.name
output applicationResourceId string = application.outputs.resourceId
output applicationUrl string = 'https://${application.outputs.fqdn}'
output environmentName string = last(split(environmentId, '/'))
output environmentResourceId string = environmentId
