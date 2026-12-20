@description('Azure region for the Foundry resource.')
param location string = resourceGroup().location

@description('Foundry resource name. It is also the custom subdomain, so it must be globally unique.')
@minLength(2)
@maxLength(64)
param accountName string = 'ais-talk-pilot-${uniqueString(resourceGroup().id)}'

@description('Entra object ID that gets the Foundry User role on the resource.')
param principalId string

@description('Kind of principal that principalId identifies.')
param principalType string

@description('GPT-Live model to deploy.')
param liveModelName string = 'gpt-live-1.2'

@description('GPT-Live model version to deploy.')
param liveModelVersion string

@description('Deployment name. talk-pilot sends it as the session model.')
param liveDeploymentName string = liveModelName

@description('Deployment SKU.')
param liveSkuName string

@description('Deployment capacity.')
param liveCapacity int

@description('Foundry project name. The project shows the resource and its deployments in the Foundry portal.')
param projectName string = 'talk-pilot'

@description('Tags applied to every resource.')
param tags object

// Foundry User grants data access (sessions, deployments' inference) without management rights.
var foundryUserRoleId = '53ca6127-db72-4b80-b1b0-d745d6d5456d'

resource account 'Microsoft.CognitiveServices/accounts@2026-09-01' = {
  name: accountName
  location: location
  tags: tags
  kind: 'AIServices'
  sku: {
    name: 'S0'
  }
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    allowProjectManagement: true
    customSubDomainName: accountName
    disableLocalAuth: true
    publicNetworkAccess: 'Enabled'
    networkAcls: {
      defaultAction: 'Allow'
    }
  }
}

resource project 'Microsoft.CognitiveServices/accounts/projects@2026-09-01' = {
  parent: account
  name: projectName
  location: location
  tags: tags
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    displayName: projectName
    description: 'Voice conversations with GitHub Copilot CLI through GPT-Live.'
  }
  // The account accepts one child write at a time; parallel writes fail with RequestConflict.
  dependsOn: [
    liveDeployment
  ]
}

resource liveDeployment 'Microsoft.CognitiveServices/accounts/deployments@2026-09-01' = {
  parent: account
  name: liveDeploymentName
  sku: {
    name: liveSkuName
    capacity: liveCapacity
  }
  properties: {
    model: {
      format: 'OpenAI'
      name: liveModelName
      version: liveModelVersion
    }
    versionUpgradeOption: 'OnceNewDefaultVersionAvailable'
    raiPolicyName: 'Microsoft.DefaultV2'
  }
}

resource foundryUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: account
  name: guid(account.id, principalId, foundryUserRoleId)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', foundryUserRoleId)
    principalId: principalId
    principalType: principalType
  }
}

output endpoint string = account.properties.endpoints['OpenAI Language Model Instance API']
output accountName string = account.name
output deploymentName string = liveDeployment.name
output projectName string = project.name
output projectEndpoint string = project.properties.endpoints['AI Foundry API']
