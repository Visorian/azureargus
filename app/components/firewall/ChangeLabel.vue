<script setup lang="ts">
import type { ChangeStatus } from '~/utils/firewallComparison'

defineProps<{ status: ChangeStatus }>()
const styles = {
  Added: { icon: 'i-lucide-circle-plus', color: 'text-success' },
  Changed: { icon: 'i-lucide-pencil', color: 'text-primary' },
  Removed: { icon: 'i-lucide-circle-minus', color: 'text-error' },
}
</script>
<template>
  <span class="inline-flex items-center gap-1 text-xs font-medium" :class="styles[status].color">
    <UIcon :name="styles[status].icon" class="size-3.5 shrink-0" />{{ status }}
  </span>
</template>
