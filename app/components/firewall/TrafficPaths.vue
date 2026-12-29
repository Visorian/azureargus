<script setup lang="ts">
import type { TrafficFlow, FlowRow } from '~/utils/trafficFlow'
import { pathFields } from '~/utils/trafficFlow'

const offset = defineModel<number>()
const props = defineProps<{ flow: TrafficFlow; row: FlowRow }>()
const open = computed(() => offset.value !== undefined)
const pageSize = 4
const count = computed(() => props.row.regions.length)
const paths = computed(() => {
  const start = offset.value
  return start === undefined
    ? []
    : props.row.regions
        .slice(start, start + pageSize)
        .map((region) => pathFields(props.flow, region))
})
</script>

<template>
  <div class="mt-1 text-[13px]">
    <div class="flex flex-wrap items-center justify-between gap-x-3">
      <button
        type="button"
        class="flex min-h-7 cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline max-lg:min-h-11"
        :aria-expanded="open"
        @click="offset = open ? undefined : 0"
      >
        <UIcon :name="open ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-4" />
        {{ open ? 'Collapse paths' : `View ${count} paths in full scope` }}
      </button>
      <FirewallTrafficPager
        v-if="open && count > pageSize"
        v-model="offset"
        label="paths"
        :count="count"
        :page-size="pageSize"
      />
    </div>
    <ul v-if="paths.length" class="divide-y divide-default">
      <li
        v-for="(parts, index) in paths"
        :key="index"
        class="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2"
      >
        <span v-if="!parts.length" class="text-muted">Everything in scope</span>
        <span
          v-for="part in parts"
          :key="part.label"
          class="inline-flex w-full min-w-0 items-baseline gap-1.5"
        >
          <span class="w-9 shrink-0 text-xs text-muted">{{ part.label }}</span>
          <FirewallAddressLink v-if="part.values.length > 10" :parts="[part]">
            <code class="min-w-0 underline decoration-dotted underline-offset-2"
              >{{ part.values[0] }} +{{ part.values.length - 1 }}</code
            >
          </FirewallAddressLink>
          <code v-else class="min-w-0">{{ part.values.join(', ') }}</code>
        </span>
      </li>
    </ul>
  </div>
</template>
