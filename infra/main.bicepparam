using 'main.bicep'

param location = readEnvironmentVariable('TALK_PILOT_LOCATION', 'swedencentral')
param resourceGroupName = readEnvironmentVariable('TALK_PILOT_RESOURCE_GROUP', 'rg-talk-pilot')
param principalId = readEnvironmentVariable('TALK_PILOT_PRINCIPAL_ID', '')
param liveSkuName = 'GlobalStandard'
param liveCapacity = 2
