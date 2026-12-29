<script setup lang="ts">
import type { FlowBranch } from '~/utils/trafficFlow'
import { isAffected } from '~/utils/trafficView'

interface Choice {
  value: string
  label: string
  branch?: FlowBranch
}
const model = defineModel<string>({ required: true })
const props = defineProps<{
  label: string
  items: Choice[]
  titles?: Record<FlowBranch, string>
  segmented?: boolean
}>()

const options = computed(() =>
  props.items.map(({ value, label, branch }) => {
    const found = branch && isAffected(branch) ? branch : undefined
    return {
      value,
      label,
      icon: found && (found === 'opposite' ? 'i-lucide-triangle-alert' : 'i-lucide-circle-help'),
      description: found && props.titles?.[found],
    }
  }),
)
// Buttons need about 8px per character plus padding and icon to fit a 320px screen.
const buttons = computed(
  () =>
    props.segmented &&
    options.value.reduce(
      (width, { label, icon }) => width + 16 + 8 * label.length + (icon ? 20 : 0),
      0,
    ) <= 232,
)
const countId = useId()
// List problems first, because a long menu hides them below the fold.
const menuItems = computed(() =>
  options.value.toSorted((a, b) => Number(!a.icon) - Number(!b.icon)),
)
const affected = computed(() => {
  const others = options.value.filter(({ icon, value }) => icon && value !== model.value).length
  if (others === 0) {
    return ''
  }
  const selected = options.value.some(({ icon, value }) => icon && value === model.value)
  return `${others} ${selected ? 'more ' : ''}affected`
})
</script>
<template>
  <div class="traffic-choice min-w-0">
    <div class="mb-1 flex flex-wrap justify-between gap-x-3 text-xs text-muted">
      <span aria-hidden="true">{{ label }}</span>
      <span
        v-if="affected && !buttons"
        :id="countId"
        class="inline-flex items-center gap-1 text-warning"
        ><UIcon name="i-lucide-triangle-alert" class="size-3" />{{ affected }}</span
      >
    </div>
    <code
      v-if="options.length === 1"
      class="flex min-h-9 items-center text-[13px] wrap-anywhere @max-xl:min-h-0"
      ><span class="sr-only">{{ label }} </span>{{ options[0]?.label }}</code
    >
    <AppSegmentedControl v-else-if="buttons" v-model="model" :label="label" :items="options" />
    <USelectMenu
      v-else
      v-model="model"
      value-key="value"
      :items="menuItems"
      :aria-label="label"
      :aria-describedby="affected ? countId : undefined"
      :search-input="options.length > 8 && { placeholder: 'Search' }"
      :virtualize="options.length > 100"
      class="w-full font-mono text-[13px]"
      :ui="{
        base: 'h-auto',
        value: 'whitespace-normal wrap-anywhere text-left',
        content: 'min-w-64 max-w-[calc(100vw-2rem)]',
        itemLabel: 'whitespace-normal wrap-anywhere',
      }"
    />
  </div>
</template>

<style scoped>
.traffic-choice :deep(.segmented-control) {
  height: 36px;
}
.traffic-choice :deep(.segmented-choice) {
  height: 34px;
  padding-inline: 8px;
  gap: 4px;
  font-variant-numeric: tabular-nums;
}
.traffic-choice :deep(.segmented-choice .size-4) {
  width: 14px;
  height: 14px;
}
.traffic-choice :deep(.segmented-choice:not([data-selected='true']) .size-4) {
  color: var(--ui-warning);
}
</style>
