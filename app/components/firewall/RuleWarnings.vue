<script setup lang="ts">
import type { InspectedRule } from '~/utils/simulatorInspection'

defineProps<{ detail: InspectedRule }>()
</script>
<template>
  <p v-for="issue in detail.issues" :key="issue.reason" class="text-sm">
    <FirewallFindingLabel :finding="issue" class="align-middle" />
    <span class="block text-[13px] text-muted">{{ issue.reason }}</span>
  </p>
  <p
    v-if="detail.limit && detail.issues.length && detail.issues[0]?.reason !== detail.limit.reason"
    class="text-xs text-muted"
  >
    {{ detail.limit.label }} · {{ detail.limit.reason }}
  </p>
</template>
