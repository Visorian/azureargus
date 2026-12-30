<script setup lang="ts">
import type { AnalyzerIpGroup } from '#shared/types/firewallAnalyzer'
import { firewallResourceKey } from '#shared/utils/firewallAnalyzer'
import { resourceName } from '~/utils/analyzerPresentation'
import type { ConfigurationChange } from '~/utils/firewallComparison'

const props = defineProps<{
  changes: ConfigurationChange[]
  partial: boolean
  groups: Record<'before' | 'after', AnalyzerIpGroup[]>
}>()
function groupPart(id: string, side: 'before' | 'after') {
  const match = props.groups[side].find(
    (group) => firewallResourceKey(group.id) === firewallResourceKey(id),
  )
  return { label: resourceName(id), values: match?.addresses ?? [], groupId: id, missing: !match }
}
const styles = {
  All: { icon: 'i-lucide-list-filter', color: 'text-default' },
  Added: { icon: 'i-lucide-circle-plus', color: 'text-success' },
  Changed: { icon: 'i-lucide-pencil', color: 'text-primary' },
  Removed: { icon: 'i-lucide-circle-minus', color: 'text-error' },
}
const statuses = ['All', 'Added', 'Changed', 'Removed'] as const
const filter = ref<(typeof statuses)[number]>('All')
const search = ref('')
const pageSize = 50
const limit = ref(pageSize)
const toolbar = useTemplateRef<HTMLElement>('toolbar')
const counts = computed(() => {
  const totals = { All: props.changes.length, Added: 0, Removed: 0, Changed: 0 }
  for (const change of props.changes) {
    totals[change.status] += 1
  }
  return totals
})
const visible = computed(() => {
  const term = search.value.trim().toLowerCase()
  return props.changes.filter((change) => {
    if (filter.value !== 'All' && filter.value !== change.status) {
      return false
    }
    return (
      !term ||
      [
        change.name,
        change.kind,
        change.action ?? '',
        change.previousAction ?? '',
        change.traffic ?? '',
        ...change.path,
        change.resourceId,
        ...change.fields.flatMap((f) => [f.label, ...f.before, ...f.after, ...(f.common ?? [])]),
      ].some((value) => value.toLowerCase().includes(term))
    )
  })
})
function preview(values: string[]) {
  const first = values[0]
  if (!first) {
    return '—'
  }
  const short = first.startsWith('/') ? first.split('/').at(-1) : first
  return values.length > 1 ? `${short} and ${values.length - 1} more` : short
}
function clearFilters() {
  filter.value = 'All'
  search.value = ''
}
watch(() => props.changes, clearFilters)
watch(visible, () => {
  limit.value = pageSize
  const container = toolbar.value?.closest('[data-slot="body"]')
  container?.scrollTo({ top: 0 })
})
</script>
<template>
  <div
    v-if="!changes.length"
    role="status"
    class="space-y-2 border-t border-default p-10 text-center"
  >
    <UIcon
      :name="partial ? 'i-lucide-info' : 'i-lucide-circle-check'"
      :class="partial ? 'text-muted' : 'text-success'"
      class="size-8"
    />
    <p class="font-semibold">
      {{ partial ? 'No differences in the available data' : 'No configuration changes' }}
    </p>
  </div>
  <div v-else>
    <div
      ref="toolbar"
      class="top-0 z-1 flex flex-wrap items-center justify-between gap-3 border-b border-default bg-default px-4 py-3 [@media(height>=36rem)]:sticky"
    >
      <div
        role="group"
        aria-label="Filter changes"
        class="grid w-full grid-cols-4 gap-1 sm:flex sm:w-auto"
      >
        <button
          v-for="status in statuses"
          :key="status"
          type="button"
          class="flex min-h-10 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border px-1 text-xs font-medium tabular-nums hover:bg-muted sm:min-h-9 sm:flex-row sm:gap-2 sm:px-2.5 sm:text-sm"
          :class="filter === status ? 'border-primary bg-primary/5' : 'border-transparent'"
          :aria-pressed="filter === status"
          @click="filter = status"
        >
          <span :class="styles[status].color" class="flex items-center gap-1 font-semibold">
            <UIcon :name="styles[status].icon" class="size-4 max-sm:hidden" />{{ counts[status] }}
          </span>
          {{ status }}
        </button>
      </div>
      <UInput
        v-model="search"
        type="search"
        icon="i-lucide-search"
        aria-label="Search changes"
        placeholder="Search names or values"
        class="w-full sm:w-60"
      />
    </div>
    <div class="divide-y divide-default" role="region" aria-label="Configuration changes">
      <span class="sr-only" role="status">{{ visible.length }} matching changes</span>
      <div v-if="!visible.length" class="space-y-2 p-6 text-center">
        <p class="font-semibold">No matching changes</p>
        <UButton variant="link" @click="clearFilters">Clear filters</UButton>
      </div>
      <div
        v-for="change in visible.slice(0, limit)"
        :key="change.key"
        class="px-4 wrap-anywhere hover:bg-muted/50"
      >
        <AppDisclosure class="compact-disclosure">
          <template #summary>
            <span
              class="grid items-center gap-x-3 gap-y-1 py-2 sm:grid-cols-[6rem_minmax(0,1.1fr)_minmax(0,1fr)]"
            >
              <span :class="styles[change.status].color" class="flex items-center gap-1.5">
                <UIcon :name="styles[change.status].icon" class="size-4" />{{ change.status }}
              </span>
              <span class="min-w-0">
                <span class="flex flex-wrap items-baseline gap-x-2">
                  <strong class="text-sm font-semibold text-default">{{ change.name }}</strong>
                  <span class="text-xs font-normal">
                    {{ change.kind }}
                    <template v-if="change.action">
                      · <span v-if="change.previousAction">{{ change.previousAction }} → </span
                      >{{ change.action }}</template
                    >
                  </span>
                </span>
                <span v-if="change.path.length" class="block text-xs font-normal">{{
                  change.path.join(' / ')
                }}</span>
              </span>
              <span v-if="change.status === 'Changed'" class="min-w-0 text-xs sm:text-right">
                <span class="block"
                  >{{ change.fields[0]?.label
                  }}<template v-if="change.fields.length > 1">
                    · +{{ change.fields.length - 1 }} more</template
                  ></span
                >
                <span
                  v-if="change.fields[0]"
                  class="flex min-w-0 items-center gap-2 font-mono text-[13px] text-default sm:justify-end"
                >
                  <template v-if="change.fields[0].before.length && change.fields[0].after.length">
                    <span class="truncate">{{ preview(change.fields[0].before) }}</span>
                    <UIcon name="i-lucide-arrow-right" class="size-3.5 shrink-0 text-muted" />
                    <span class="truncate">{{ preview(change.fields[0].after) }}</span>
                  </template>
                  <span v-else-if="change.fields[0].after.length" class="truncate"
                    >+ {{ preview(change.fields[0].after) }}</span
                  >
                  <span v-else class="truncate">− {{ preview(change.fields[0].before) }}</span>
                </span>
              </span>
              <span v-else-if="change.traffic" class="min-w-0 text-xs sm:text-right">{{
                change.traffic
              }}</span>
              <span v-else-if="change.fields[0]" class="min-w-0 truncate text-xs sm:text-right">
                {{ change.fields[0].label }} ·
                {{
                  preview(
                    change.fields[0].after.length
                      ? change.fields[0].after
                      : change.fields[0].before,
                  )
                }}
              </span>
            </span>
          </template>
          <div class="space-y-2 sm:pl-6">
            <table
              v-if="change.fields.length"
              class="w-full table-fixed text-left text-xs max-sm:block sm:text-sm"
            >
              <caption class="sr-only">
                {{ change.name }}
                · differing values
              </caption>
              <thead class="text-xs text-muted max-sm:sr-only">
                <tr>
                  <th scope="col" class="w-1/4 p-2">Field</th>
                  <th scope="col" class="p-2">Before</th>
                  <th scope="col" class="p-2">After</th>
                </tr>
              </thead>
              <tbody
                v-for="(field, index) in change.fields"
                :key="index"
                class="border-y border-default max-sm:block"
              >
                <tr class="align-top max-sm:grid min-[25rem]:max-sm:grid-cols-2">
                  <th
                    scope="row"
                    class="p-2 font-medium text-default min-[25rem]:max-sm:col-span-2"
                  >
                    {{ field.label }}
                  </th>
                  <td
                    v-for="side in ['before', 'after'] as const"
                    :key="side"
                    :class="{
                      'bg-error/5': !field.order && side === 'before',
                      'bg-success/5': !field.order && side === 'after',
                    }"
                    class="min-w-0 p-2 font-mono text-xs leading-5 text-default"
                  >
                    <span
                      aria-hidden="true"
                      class="block font-sans font-medium text-muted capitalize sm:hidden"
                      >{{ side }}</span
                    >
                    <div v-for="(value, i) in field[side]" :key="i" class="flex gap-1.5">
                      <span
                        v-if="!field.order"
                        aria-hidden="true"
                        :class="side === 'before' ? 'text-error' : 'text-success'"
                        >{{ side === 'before' ? '−' : '+' }}</span
                      >
                      <FirewallAddressLink v-if="field.ipGroups" :parts="[groupPart(value, side)]">
                        <span class="min-w-0 wrap-anywhere">{{ resourceName(value) }}</span>
                      </FirewallAddressLink>
                      <span v-else class="min-w-0 whitespace-pre-wrap">{{ value }}</span>
                    </div>
                    <span v-if="!field[side].length" class="font-sans text-muted">
                      <template v-if="field.common?.length">{{
                        side === 'before' ? 'None removed' : 'None added'
                      }}</template>
                      <template v-else>—</template>
                    </span>
                  </td>
                </tr>
                <tr v-if="field.common?.length" class="max-sm:block">
                  <td colspan="3" class="px-2 max-sm:block">
                    <AppDisclosure
                      class="compact-disclosure"
                      :title="`${field.common.length} unchanged`"
                    >
                      <ul class="grid gap-x-3 gap-y-1 font-mono text-xs sm:grid-cols-2">
                        <li
                          v-for="value in field.common"
                          :key="value"
                          :title="field.ipGroups ? value : undefined"
                        >
                          {{ field.ipGroups ? resourceName(value) : value }}
                        </li>
                      </ul>
                    </AppDisclosure>
                  </td>
                </tr>
              </tbody>
            </table>
            <AppDisclosure
              class="compact-disclosure"
              :title="change.kind === 'IP group' ? 'IP group ID' : 'Policy ID'"
            >
              <code class="text-xs">{{ change.resourceId }}</code>
            </AppDisclosure>
          </div>
        </AppDisclosure>
      </div>
      <div v-if="limit < visible.length" class="px-4 py-2 text-center">
        <UButton color="neutral" variant="ghost" @click="limit += pageSize"
          >Show more · {{ visible.length - limit }} remaining</UButton
        >
      </div>
    </div>
  </div>
</template>
