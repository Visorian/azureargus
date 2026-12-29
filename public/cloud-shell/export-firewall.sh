#!/usr/bin/env bash
set -euo pipefail

policy=''
firewall=''
subscription=''
resource_group=''
output=''
while (( $# )); do
  if (( $# < 2 )); then
    printf 'Missing value for %s\n' "$1" >&2
    exit 1
  fi
  case "$1" in
    --policy) policy=$2 ;;
    --firewall) firewall=$2 ;;
    --subscription) subscription=$2 ;;
    --resource-group) resource_group=$2 ;;
    --output) output=$2 ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; exit 1 ;;
  esac
  shift 2
done

if [[ -z "${policy//[[:space:]]/}${firewall//[[:space:]]/}" ]]; then
  printf 'Supply --policy or --firewall with an exact name.\n' >&2
  exit 1
fi
if [[ "$policy$firewall" == *['*?[]']* ]]; then
  printf 'Wildcards are not supported. Supply exact firewall and policy names.\n' >&2
  exit 1
fi
if [[ -n "$output" && -e "$output" ]]; then
  printf 'Output file already exists: %s\n' "$output" >&2
  exit 1
fi

scope=()
[[ -z "$subscription" ]] || scope+=(--subscription "$subscription")
[[ -z "$resource_group" ]] || scope+=(--resource-group "$resource_group")

get_resources() {
  local id
  local resource_ids=()
  while IFS= read -r id; do
    [[ -z "$id" ]] || resource_ids+=("$id")
  done <<< "$1"
  if (( ${#resource_ids[@]} )); then
    az resource show --ids "${resource_ids[@]}" --api-version 2026-03-01 -o json |
      jq -c '[.] | flatten'
  else
    printf '[]'
  fi
}

policies='[]'
selected_policy=''
if [[ -n "$policy" ]]; then
  ids=$(az resource list --resource-type Microsoft.Network/firewallPolicies \
    --name "$policy" "${scope[@]}" --query '[].id' -o tsv)
  policies=$(get_resources "$ids")
  if [[ $(jq length <<< "$policies") -ne 1 ]]; then
    printf 'Expected one policy. Check the name and resource group.\n' >&2
    exit 1
  fi
  if [[ -z "$firewall" ]]; then
    selected_policy=$(jq -er '.[0].id' <<< "$policies")
  fi
  policies=$(get_resources "$(jq -r '.[] | .id, .properties.childPolicies[]?.id' <<< "$policies")")
fi

if [[ -n "$firewall" ]]; then
  ids=$(az resource list --resource-type Microsoft.Network/azureFirewalls \
    --name "$firewall" "${scope[@]}" --query '[].id' -o tsv)
  firewalls=$(get_resources "$ids")
  if ! jq -e 'length == 1 and all(.[]; .properties.firewallPolicy.id != null)' <<< "$firewalls" >/dev/null; then
    printf 'Expected one policy-backed firewall. Check the name and resource group.\n' >&2
    exit 1
  fi
  attached_id=$(jq -r '.[0].properties.firewallPolicy.id' <<< "$firewalls")
  attached=$(get_resources "$attached_id")
  if [[ -z "$policy" ]]; then
    selected_policy=$attached_id
  fi
  policies=$(jq -cs 'add' <<< "$policies"$'\n'"$attached")
fi

policies=$(jq -c 'unique_by(.id | ascii_downcase)' <<< "$policies")
while true; do
  parent_ids=$(jq -r '
    map(.id | ascii_downcase) as $known |
    [.[].properties.basePolicy.id // empty] | unique_by(ascii_downcase)[] |
    (ascii_downcase) as $id | select($known | index($id) == null)
  ' <<< "$policies")
  [[ -n "$parent_ids" ]] || break
  parents=$(get_resources "$parent_ids")
  if ! jq -e --arg ids "$parent_ids" '
    (map(.id | ascii_downcase) | sort) == ($ids | ascii_downcase | split("\n") | sort)
  ' <<< "$parents" >/dev/null; then
    printf 'Could not load the referenced base policies.\n' >&2
    exit 1
  fi
  policies=$(jq -cs 'add' <<< "$policies"$'\n'"$parents")
done
groups=$(get_resources "$(jq -r '.[].properties.ruleCollectionGroups[]?.id' <<< "$policies")")
ips=$(get_resources "$(jq -r '.[].properties.ruleCollections[]?.rules[]? | .sourceIpGroups[]?, .destinationIpGroups[]?' <<< "$groups" | sort -fu)")
result=$(printf '%s\n' "$policies" "$groups" "$ips" |
  jq -cs --arg selected "$selected_policy" '
    {resources: (add | unique_by(.id | ascii_downcase))} |
    if $selected != "" then .selectedPolicyId = $selected else . end')
if [[ -n "$output" ]]; then
  set -C
  printf '%s\n' "$result" > "$output"
else
  printf '%s\n' "$result"
fi
