<script setup lang="ts">
import type { FirewallLogFilters } from '#shared/types/firewall'

const filters = defineModel<FirewallLogFilters>({ required: true })
const props = defineProps<{ actions: string[]; protocols: string[]; allowCreate?: boolean }>()
const emit = defineEmits<{ createAction: [value: string]; createProtocol: [value: string] }>()
const action = computed({
  get: () => filters.value.action || undefined,
  set: (value: string | undefined) => {
    filters.value.action = value ?? ''
  },
})
const protocol = computed({
  get: () => filters.value.protocol || undefined,
  set: (value: string | undefined) => {
    filters.value.protocol = value ?? ''
  },
})
function createAction(value: string) {
  filters.value.action = value
  emit('createAction', value)
}
function createProtocol(value: string) {
  filters.value.protocol = value
  emit('createProtocol', value)
}
</script>

<template>
  <div class="connection-endpoint">
    <UInput
      v-model="filters.source"
      aria-label="Source address"
      placeholder="Source address"
      class="w-full"
    /><UInput
      v-model="filters.sourcePort"
      aria-label="Source port"
      placeholder="Port"
      inputmode="numeric"
      class="connection-port w-full"
    />
  </div>
  <UIcon name="i-lucide-arrow-right" class="connection-arrow" aria-hidden="true" />
  <div class="connection-endpoint">
    <UInput
      v-model="filters.destination"
      aria-label="Destination address"
      placeholder="Destination address"
      class="w-full"
    /><UInput
      v-model="filters.destinationPort"
      aria-label="Destination port"
      placeholder="Port"
      inputmode="numeric"
      class="connection-port w-full"
    />
  </div>
  <div class="connection-action-pair">
    <USelectMenu
      v-model="action"
      :items="props.actions"
      :create-item="props.allowCreate"
      clear
      placeholder="Any action"
      aria-label="Action filter"
      class="min-w-0 flex-1"
      @create="createAction"
    /><USelectMenu
      v-model="protocol"
      :items="props.protocols"
      :create-item="props.allowCreate"
      clear
      placeholder="Any protocol"
      aria-label="Protocol filter"
      class="min-w-0 flex-1"
      @create="createProtocol"
    />
  </div>
</template>
