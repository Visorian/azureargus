<script setup lang="ts">
withDefaults(
  defineProps<{
    value?: string
    label: string
    active?: boolean
    mono?: boolean
    tabbable?: boolean
    display?: string
  }>(),
  {
    value: '',
    active: false,
    mono: false,
    tabbable: true,
    display: undefined,
  },
)
const emit = defineEmits<{ filter: [event: MouseEvent] }>()
const slots = defineSlots<{ default?: () => unknown; leading?: () => unknown }>()
const valueId = useId()
const leadingId = `${valueId}-leading`
</script>

<template>
  <span
    role="gridcell"
    :aria-labelledby="slots.leading ? `${leadingId} ${valueId}` : valueId"
    class="log-cell"
  >
    <span v-if="slots.leading" :id="leadingId" class="inline-flex shrink-0"
      ><slot name="leading"
    /></span>
    <span class="log-value" :class="mono && 'font-mono'">
      <span :id="valueId" class="min-w-0 truncate" :title="display || value"
        ><slot>{{ display || value || '—' }}</slot></span
      >
      <button
        v-if="value"
        type="button"
        :tabindex="tabbable ? 0 : -1"
        class="log-quick-filter"
        :aria-label="`${active ? 'Remove' : 'Filter by'} ${label}: ${display || value}`"
        :aria-pressed="active"
        :data-filter-label="label"
        @click.stop="emit('filter', $event)"
      >
        <UIcon :name="active ? 'i-lucide-x' : 'i-lucide-filter'" class="size-3.5" />
      </button>
    </span>
  </span>
</template>
