<script setup lang="ts">
import type { SimulatorIpGroup } from '#shared/types/firewallSimulator'
import { matchesIpGroupAddress } from '~/utils/simulatorInspection'

const props = defineProps<{ groups: SimulatorIpGroup[] }>()
const open = ref(false)
const query = ref('')
const duplicates = computed(() => {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const group of props.groups) {
    const name = group.name.toLowerCase()
    if (seen.has(name)) {
      repeated.add(name)
    }
    seen.add(name)
  }
  return repeated
})
const term = computed(() => query.value.trim().toLowerCase())
const visible = computed(() => {
  return props.groups.filter(
    (group) =>
      !term.value ||
      group.name.toLowerCase().includes(term.value) ||
      group.id.toLowerCase().includes(term.value) ||
      group.addresses.some((address) => matchesIpGroupAddress(address, term.value)),
  )
})
onDeactivated(() => {
  open.value = false
})
</script>
<template>
  <USlideover
    v-model:open="open"
    title="IP groups"
    :description="`Current snapshot · ${groups.length} ${groups.length === 1 ? 'group' : 'groups'}`"
    :ui="{ content: 'sm:max-w-2xl', body: 'p-0 sm:p-0' }"
    @after:leave="query = ''"
  >
    <UButton class="ml-auto" variant="outline" color="neutral" icon="i-lucide-boxes"
      >IP groups ({{ groups.length }})</UButton
    >
    <template #body>
      <div class="sticky top-0 z-1 border-b border-default bg-default p-3 sm:px-6">
        <UInput
          v-model="query"
          aria-label="Search IP groups"
          placeholder="Search name, address or ID"
          icon="i-lucide-search"
          type="search"
          class="w-full"
        />
      </div>
      <div class="divide-y divide-default px-3 sm:px-6">
        <AppDisclosure v-for="group in visible" :key="group.id" class="compact-disclosure">
          <template #summary>
            <span class="flex items-center justify-between gap-2 py-2 text-sm">
              <span class="min-w-0 font-semibold text-default">
                {{ group.name }}
                <span
                  v-if="duplicates.has(group.name.toLowerCase())"
                  class="block text-xs font-normal text-muted"
                  >{{ group.id.split('/')[4] }} · {{ group.id.split('/')[2] }}</span
                >
              </span>
              <span
                class="shrink-0 text-xs tabular-nums"
                :class="{ 'text-warning': !group.addresses.length }"
              >
                {{
                  group.addresses.length
                    ? `${group.addresses.length} ${group.addresses.length === 1 ? 'address' : 'addresses'}`
                    : 'Empty'
                }}
              </span>
            </span>
          </template>
          <FirewallAddressList
            :search="term"
            :parts="[{ label: '', groupId: group.id, values: group.addresses }]"
            class="pl-6"
          />
        </AppDisclosure>
        <p v-if="!visible.length" class="py-4 text-sm text-muted">No matching groups</p>
      </div>
    </template>
  </USlideover>
</template>
