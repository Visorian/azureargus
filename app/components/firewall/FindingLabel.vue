<script setup lang="ts">
import type { RuleFinding } from '~/utils/firewallCoverage'
import { needsReview } from '~/utils/simulatorInspection'

const props = defineProps<{ finding: RuleFinding }>()
const priority = computed(() => needsReview(props.finding))
</script>
<template>
  <span
    class="inline-flex min-w-0 items-center gap-1.5 font-medium"
    :class="priority ? 'text-warning' : 'text-muted'"
  >
    <AppStatusIcon :tone="priority ? 'warning' : 'neutral'" class="size-4 shrink-0" />
    <span v-if="priority" class="sr-only">Needs review · </span>
    <span>{{ finding.title }}</span>
  </span>
</template>
