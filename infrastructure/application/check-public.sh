#!/usr/bin/env bash
set -euo pipefail

origin="${1:?HTTPS origin is required}"
legacy="${2:?Legacy probe flag is required}"
[[ "$legacy" == true || "$legacy" == false ]]

# A redirect, a cached SPA shell or a healthy revision in the wrong mode must fail the rollout.
get_json() {
  local status
  status="$(curl --proto '=https' --silent --show-error --retry 4 --retry-delay 3 \
    --connect-timeout 5 --max-time 15 --retry-max-time 75 --header 'Accept: application/json' \
    --header 'Cache-Control: no-cache' --output "$response" --write-out '%{http_code}' "$origin$1")"
  if [[ "$status" != 200 ]]; then
    printf 'Unexpected HTTP %s from %s%s\n' "$status" "$origin" "$1" >&2
    return 1
  fi
}

response="$(mktemp -p /tmp azureargus-public.XXXXXX)"
trap 'rm -f "$response"' EXIT
if [[ "$legacy" == false ]]; then
  get_json /api/ready
  jq -e '.ready == true' "$response" >/dev/null
fi
get_json /api/capabilities
jq -e --argjson legacy "$legacy" '
  .mode == "anonymous" and .errors == [] and
  .eventHubAvailable == false and .predefinedLogAnalyticsAvailable == false and
  .temporaryLogAnalyticsAuthAvailable == true and
  ($legacy or (.applicationLoginRequired == false and .temporaryEventHubAvailable == true and
    .liveFirewallReadAvailable == true))
' "$response" >/dev/null
