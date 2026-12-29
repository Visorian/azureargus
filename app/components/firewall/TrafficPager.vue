<script setup lang="ts">
const offset = defineModel<number>({ default: 0 })
defineProps<{ count: number; pageSize: number; label: 'paths' | 'rules' }>()
</script>
<template>
  <div class="flex items-center gap-1">
    <UButton
      :aria-label="`Previous ${label}`"
      variant="ghost"
      color="neutral"
      icon="i-lucide-chevron-left"
      :disabled="offset === 0"
      @click="offset -= pageSize"
    />
    <span class="text-xs text-muted tabular-nums" aria-live="polite"
      >{{ offset + 1 }}–{{ Math.min(count, offset + pageSize) }} of {{ count }}</span
    >
    <UButton
      :aria-label="`Next ${label}`"
      variant="ghost"
      color="neutral"
      icon="i-lucide-chevron-right"
      :disabled="offset + pageSize >= count"
      @click="offset += pageSize"
    />
  </div>
</template>
