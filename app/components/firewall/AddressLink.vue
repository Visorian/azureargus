<script setup lang="ts">
import type { AddressPart } from '~/utils/simulatorPresentation'

defineProps<{ parts: AddressPart[] }>()
defineSlots<{ default: () => unknown }>()
const open = ref(false)
onDeactivated(() => {
  open.value = false
})
</script>
<template>
  <UPopover
    v-model:open="open"
    :content="{ align: 'start', hideWhenDetached: true }"
    :ui="{
      content:
        'w-104 max-w-[calc(100vw-2rem)] text-sm shadow-lg select-text data-[state=closed]:animate-none',
    }"
  >
    <button
      type="button"
      class="relative flex min-h-6 max-w-full min-w-0 cursor-pointer items-center gap-1.5 text-left text-primary hover:underline max-lg:min-h-11"
    >
      <slot />
    </button>
    <template #content>
      <FirewallAddressList
        :parts="parts"
        tabindex="0"
        class="max-h-[min(24rem,var(--reka-popover-content-available-height))] divide-y divide-default overflow-y-auto overscroll-contain rounded-lg p-4 [&>div:not(:last-child)]:pb-3"
      />
    </template>
  </UPopover>
</template>
