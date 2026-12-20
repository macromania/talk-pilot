#!/usr/bin/env bash
# Deploys talk-pilot's Azure resources with Bicep, then points the talk-pilot config at them.
#
#   scripts/deploy-azure.sh what-if   # preview the changes
#   scripts/deploy-azure.sh           # deploy and write ~/.config/talk-pilot/config.json
#
# Settings (environment variables): TALK_PILOT_LOCATION (default swedencentral),
# TALK_PILOT_RESOURCE_GROUP (default rg-talk-pilot), TALK_PILOT_CONFIG (config file path).
set -euo pipefail
cd "$(dirname "$0")/.."

mode="${1:-deploy}"
location="${TALK_PILOT_LOCATION:-swedencentral}"
name="talk-pilot-$(date +%Y%m%d%H%M%S)"

if ! principal_id="$(az ad signed-in-user show --query id --output tsv)"; then
  echo "Could not read your Entra object ID. Run \`az login\` and try again." >&2
  exit 1
fi
if [[ ! "$principal_id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
  echo "az returned an unexpected object ID: $principal_id" >&2
  exit 1
fi
export TALK_PILOT_PRINCIPAL_ID="$principal_id"

subscription="$(az account show --query name --output tsv)"
echo "Subscription: $subscription"
echo "Region:       $location"
echo "Group:        ${TALK_PILOT_RESOURCE_GROUP:-rg-talk-pilot}"

if [[ "$mode" == "what-if" ]]; then
  az deployment sub what-if --location "$location" --name "$name" --parameters infra/main.bicepparam
  exit 0
fi
if [[ "$mode" != "deploy" ]]; then
  echo "Unknown mode '$mode'. Use what-if or deploy." >&2
  exit 2
fi

outputs="$(az deployment sub create --location "$location" --name "$name" \
  --parameters infra/main.bicepparam --query properties.outputs --output json)"
endpoint="$(jq -er '.endpoint.value' <<<"$outputs")"
deployment="$(jq -er '.deploymentName.value' <<<"$outputs")"
if [[ "$endpoint" != https://* ]]; then
  echo "The deployment returned an unexpected endpoint: $endpoint" >&2
  exit 1
fi

config="${TALK_PILOT_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/talk-pilot/config.json}"
mkdir -p "$(dirname "$config")"
[[ -s "$config" ]] || echo '{}' >"$config"
tmp="$(mktemp)"
jq --arg endpoint "$endpoint" --arg deployment "$deployment" \
  '.endpoint = $endpoint | .deployment = $deployment' "$config" >"$tmp"
mv "$tmp" "$config"

echo "Endpoint:     $endpoint"
echo "Deployment:   $deployment"
echo "Config:       $config"
