<script setup lang="ts">
import type { RulePointer } from '~/utils/firewallCoverage'
import type { PolicyInspection } from '~/utils/simulatorInspection'

const props = defineProps<{ inspection: PolicyInspection; incomplete: boolean }>()
defineEmits<{ inspect: [target: RulePointer]; filter: [value: string] }>()

const open = ref(false)
const section = useTemplateRef<HTMLElement>('section')
const limited = computed(() => props.inspection.total - props.inspection.checked)
const explanationOpen = ref(false)
onDeactivated(() => {
  explanationOpen.value = false
})
const comparisonReasons = computed(() => {
  const groups = new Map<string, Map<string, number>>()
  for (const collection of props.inspection.collections) {
    for (const { limit, issues } of collection.rules) {
      if (!limit) {
        continue
      }
      const reason = issues.find((issue) => issue.reason === limit.reason)?.title ?? limit.reason
      const counts = groups.get(limit.label) ?? new Map<string, number>()
      counts.set(reason, (counts.get(reason) ?? 0) + 1)
      groups.set(limit.label, counts)
    }
  }
  return groups
})
const categories = computed(() =>
  Array.from(props.inspection.counts, ([title, count]) => {
    const groups = props.inspection.groups.filter(({ first }) => first.title === title)
    let remaining = 10
    const preview = groups.flatMap(({ first, members }) => {
      const shown = members.slice(0, remaining)
      remaining -= shown.length
      return shown.length > 0 ? [{ first, members: shown, total: members.length }] : []
    })
    return { title, count, preview, first: groups[0]?.first }
  }),
)
const groupKey = ref(0)
watch(
  () => props.inspection,
  () => {
    groupKey.value++
  },
)
function toggleChecks() {
  open.value = !open.value
  const root = section.value
  if (
    !open.value &&
    root &&
    root.getBoundingClientRect().top <
      (root.closest('.firewall-simulator')?.getBoundingClientRect().top ?? 0)
  ) {
    root.scrollIntoView({ block: 'start', behavior: 'instant' })
  }
}
</script>
<template>
  <section ref="section" class="simulator-checks" aria-label="Configuration checks">
    <div class="sticky top-0 z-4 flex flex-wrap items-center gap-x-4 bg-default">
      <h2 class="min-w-0 grow">
        <button
          type="button"
          class="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 py-1 text-left text-sm enabled:cursor-pointer enabled:hover:bg-muted"
          :aria-expanded="inspection.affected ? open : undefined"
          :disabled="!inspection.affected"
          @click="toggleChecks"
        >
          <span class="flex items-center gap-2 font-semibold">
            <UIcon
              :name="
                !inspection.affected
                  ? 'i-lucide-list-checks'
                  : open
                    ? 'i-lucide-chevron-down'
                    : 'i-lucide-chevron-right'
              "
              class="size-4"
            />
            Configuration checks
          </span>
          <span
            v-if="inspection.priorityCount"
            class="inline-flex items-center gap-1 font-medium text-warning max-sm:order-2 max-sm:text-xs"
          >
            <UIcon name="i-lucide-triangle-alert" class="size-4" />
            {{ inspection.priorityCount }}
            {{ inspection.priorityCount === 1 ? 'rule needs' : 'rules need' }} review
          </span>
          <span v-if="inspection.redundantCount" class="text-muted max-sm:order-2 max-sm:text-xs">
            {{ inspection.redundantCount }} redundant
            {{ inspection.redundantCount === 1 ? 'rule' : 'rules' }}
          </span>
          <span v-if="!inspection.affected && (incomplete || !limited)" class="text-muted">
            {{ incomplete ? 'Incomplete' : inspection.total ? 'No findings' : 'No rules' }}
          </span>
          <span
            v-if="inspection.affected"
            class="ml-auto text-xs font-medium text-primary max-sm:order-1"
          >
            {{ open ? 'Collapse' : 'View findings' }}
          </span>
        </button>
      </h2>
      <div v-if="limited" class="flex items-center gap-2 text-xs">
        <button
          type="button"
          class="flex min-h-8 cursor-pointer items-center gap-1.5 text-left text-balance text-muted underline underline-offset-4 hover:text-default max-lg:min-h-11"
          @click="$emit('filter', 'limited')"
        >
          <UIcon name="i-lucide-list-filter" class="size-4 shrink-0" />
          {{ limited }} {{ limited === 1 ? 'rule needs' : 'rules need' }} more data for a full
          comparison
        </button>
        <UPopover
          v-model:open="explanationOpen"
          :content="{ align: 'end', hideWhenDetached: true }"
          :ui="{
            content:
              'max-h-(--reka-popover-content-available-height) w-104 max-w-[calc(100vw-2rem)] space-y-3 overflow-y-auto p-4 text-sm data-[state=closed]:animate-none',
          }"
        >
          <UButton size="xs" variant="ghost" color="neutral" class="shrink-0 max-lg:min-h-11"
            >Why?<span class="sr-only"> Rule comparison details</span></UButton
          >
          <template #content>
            <p>
              The simulator can’t always tell whether earlier or later rules outside this list match
              the same traffic.
            </p>
            <div v-for="[label, reasons] in comparisonReasons" :key="label">
              <h3 class="font-semibold">{{ label }}</h3>
              <ul class="mt-1 space-y-1">
                <li v-for="[reason, count] in reasons" :key="reason" class="flex gap-3">
                  <span class="min-w-13 shrink-0 tabular-nums"
                    >{{ count }} {{ count === 1 ? 'rule' : 'rules' }}</span
                  >
                  <span class="text-muted">{{ reason }}</span>
                </li>
              </ul>
            </div>
          </template>
        </UPopover>
      </div>
    </div>
    <div
      v-if="open && inspection.affected"
      :key="groupKey"
      class="divide-y divide-default border-t border-default"
    >
      <div
        v-for="{ title, count, preview, first } in categories"
        :key="title"
        class="flex items-start gap-2 text-sm"
      >
        <button
          v-if="count === 1 && first"
          type="button"
          class="check-row min-w-0 flex-1 cursor-pointer text-left hover:bg-muted"
          @click="$emit('inspect', first.detail)"
        >
          <FirewallFindingLabel :finding="first" />
          <span>{{ first.detail.rule.name }}</span>
          <span class="text-xs text-muted">{{
            inspection.byId.get(first.detail.collectionId)?.collection.name
          }}</span>
          <UIcon name="i-lucide-arrow-down-right" class="size-4 text-muted" />
        </button>
        <AppDisclosure v-else class="compact-disclosure min-w-0 flex-1">
          <template #summary>
            <span class="flex items-center gap-2 text-sm text-default">
              <FirewallFindingLabel v-if="first" :finding="first" />
              <span class="shrink-0 text-muted tabular-nums">({{ count }})</span>
            </span>
          </template>
          <div class="pl-4">
            <div
              v-for="{ first: cause, members, total } in preview"
              :key="`${cause.detail.collectionId}:${cause.detail.ruleIndex}:${cause.reason}`"
            >
              <button
                v-if="total > 1 && cause.earlier?.[0]"
                type="button"
                class="flex min-h-9 cursor-pointer items-center gap-2 text-left text-xs text-muted hover:text-default max-lg:min-h-11"
                @click="$emit('inspect', cause.earlier[0])"
              >
                <UIcon name="i-lucide-git-branch" class="size-4 shrink-0" />
                Earlier rule <strong class="text-default">{{ cause.earlier[0].name }}</strong> ·
                {{ total }} affected
              </button>
              <button
                v-for="member in members"
                :key="`${member.collectionId}:${member.ruleIndex}`"
                type="button"
                class="simulator-history"
                @click="$emit('inspect', member)"
              >
                <span class="sr-only">Inspect {{ title.toLowerCase() }} </span>
                <span class="flex-1 font-medium">{{ member.rule.name }}</span>
                <span aria-hidden="true" class="flex-1 text-xs text-muted">
                  {{ inspection.byId.get(member.collectionId)?.collection.policyName }} /
                  {{ inspection.byId.get(member.collectionId)?.collection.name }}
                </span>
                <UIcon name="i-lucide-arrow-down-right" class="size-4 shrink-0 text-muted" />
              </button>
            </div>
            <UButton
              v-if="count > 10"
              color="neutral"
              variant="link"
              @click="$emit('filter', `issue:${title}`)"
              >View all {{ count }} in rules</UButton
            >
          </div>
        </AppDisclosure>
        <UButton
          v-if="count > 1"
          variant="ghost"
          color="neutral"
          icon="i-lucide-list-filter"
          :aria-label="`Show in rules: ${title} (${count})`"
          @click="$emit('filter', `issue:${title}`)"
          ><span class="max-sm:sr-only">Show in rules</span></UButton
        >
      </div>
    </div>
  </section>
</template>
