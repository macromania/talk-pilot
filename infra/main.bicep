targetScope = 'subscription'

@description('Azure region for the resource group and the Foundry resource. gpt-live-1.2 must be offered there.')
param location string = 'swedencentral'

@description('Resource group to create or update.')
param resourceGroupName string = 'rg-talk-pilot'

@description('Entra object ID that talk-pilot signs in as through `az login`. It gets the Foundry User role.')
@minLength(36)
@maxLength(36)
param principalId string

@description('Kind of principal that principalId identifies.')
@allowed([
  'User'
  'ServicePrincipal'
  'Group'
])
param principalType string = 'User'

@description('GPT-Live model version to deploy.')
param liveModelVersion string = '2026-12-18'

@description('Deployment SKU. DataZoneStandard keeps processing inside the EU data zone.')
@allowed([
  'GlobalStandard'
  'DataZoneStandard'
])
param liveSkuName string = 'GlobalStandard'

@description('Deployment capacity. Keep it within your subscription quota for gpt-live-1.2.')
@minValue(1)
param liveCapacity int = 2

@description('Tags applied to every resource.')
param tags object = {
  project: 'talk-pilot'
}

resource rg 'Microsoft.Resources/resourceGroups@2025-04-01' = {
  name: resourceGroupName
  location: location
  tags: tags
}

module foundry 'modules/foundry.bicep' = {
  scope: rg
  params: {
    location: location
    principalId: principalId
    principalType: principalType
    liveModelVersion: liveModelVersion
    liveSkuName: liveSkuName
    liveCapacity: liveCapacity
    tags: tags
  }
}

@description('Endpoint for talk-pilot\'s `endpoint` setting.')
output endpoint string = foundry.outputs.endpoint

@description('Deployment name for talk-pilot\'s `deployment` setting.')
output deploymentName string = foundry.outputs.deploymentName

output accountName string = foundry.outputs.accountName
output projectName string = foundry.outputs.projectName

@description('Foundry project endpoint, for opening the project in the Foundry portal or SDKs.')
output projectEndpoint string = foundry.outputs.projectEndpoint
output resourceGroupName string = rg.name
