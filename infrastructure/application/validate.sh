#!/usr/bin/env bash
set -euo pipefail

bicep="${1:-bicep}"
export AZUREARGUS_DELEGATED_CLIENT_ID=00000000-0000-0000-0000-000000000000
cd "$(dirname "${BASH_SOURCE[0]}")"
scratch="$(mktemp -p /tmp -d azureargus-template.XXXXXX)"
trap 'rm -rf "$scratch"' EXIT

for entry in main managed; do
  "$bicep" lint "$entry.bicep"
  "$bicep" build "$entry.bicep" --outfile "$scratch/$entry.json"
done
diff -u azuredeploy.json "$scratch/main.json"

if grep -inE 'azureargus:latest|Microsoft\.Network/dnsZones' ./*.bicep ./*.bicepparam "$scratch/"*.json; then
  echo 'Application IaC must not use latest or deploy Azure DNS resources' >&2
  exit 1
fi

jq --exit-status '
  (.parameters | keys) == ["applicationName", "customDomainName", "delegatedClientId", "location",
                            "managedEnvironmentName", "managedEnvironmentResourceId", "targetImage", "targetVersion"]
  and .parameters.delegatedClientId.defaultValue == ""
  and .parameters.targetImage.defaultValue == ""
  and .parameters.targetVersion.minLength == 5
  and .parameters.targetVersion.maxLength == 70
' azuredeploy.json

# Keep generated parameters and offline deployment snapshots outside the checkout.
cp ./*.bicep ./*.bicepparam validate.jq "$scratch/"
cd "$scratch"

echo "using './main.bicep'" > public-default.bicepparam
for version in 0.5.0 0.5.1; do
  cat > "public-$version.bicepparam" <<PARAMS
using './main.bicep'
extends './public-gwc.bicepparam'
param targetVersion = '$version'
param targetImage = loadJsonContent('./managed.example.parameters.json', '$.parameters.targetImage.value')
param managedEnvironmentResourceId = loadJsonContent('./managed.example.parameters.json', '$.parameters.managedEnvironmentResourceId.value')
PARAMS
done

for source in eventHub logAnalytics; do
  cat > "$source.bicepparam" <<PARAMS
using './managed.bicep'
extends './managed.example.bicepparam'
param ingressExternal = true
param customDomainName = 'azureargus.example.com'
param managedEnvironmentResourceId = ''
param sources = {
  kind: '$source'
  $source: loadJsonContent('./managed.example.parameters.json', '$.parameters.sources.value.$source')
}
PARAMS
done

default_version="$(jq -r '.parameters.targetVersion.defaultValue' main.json)"
for scenario in managed.example eventHub logAnalytics public-default public-gwc public-0.5.0 public-0.5.1; do
  echo "Checking deployment $scenario"
  "$bicep" build-params "$scenario.bicepparam" --outfile "$scenario.parameters.json"
  "$bicep" snapshot "$scenario.bicepparam" --mode overwrite
  jq --exit-status --slurpfile parameters "$scenario.parameters.json" --arg defaultVersion "$default_version" \
    --from-file validate.jq "$scenario.snapshot.json"
done

jq --exit-status '
  .parameters.location.value == "germanywestcentral"
  and .parameters.delegatedClientId.value == env.AZUREARGUS_DELEGATED_CLIENT_ID
  and .parameters.managedEnvironmentName.value == "azureargus-env-gwc"
  and .parameters.applicationName.value == "azureargus-gwc"
  and .parameters.customDomainName.value == "azureargus.vsrn.cc"
' public-gwc.parameters.json

echo 'Checking rejection of empty managed sources and roles'
cat > invalid.bicepparam <<'PARAMS'
using './managed.bicep'
extends './managed.example.bicepparam'
param sources = {}
param requiredOperatorRole = ''
PARAMS
if "$bicep" build-params invalid.bicepparam 2>diagnostics.log; then
  echo 'Managed deployments must require a source and an operator role' >&2
  exit 1
fi
if ! grep -q 'BCP078' diagnostics.log || ! grep -q 'BCP333' diagnostics.log; then
  cat diagnostics.log >&2
  exit 1
fi
