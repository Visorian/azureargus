<script setup lang="ts">
import type { RuleFinding, RulePointer } from '~/utils/firewallCoverage'
import type { PolicyInspection } from '~/utils/simulatorInspection'

const props = defineProps<{
  rules: NonNullable<RuleFinding['earlier']>
  collections: PolicyInspection['byId']
}>()
const emit = defineEmits<{ inspect: [target: RulePointer] }>()
const open = ref(false)
let selected: RulePointer | undefined
const items = computed(() =>
  props.rules.map((rule) => {
    const row = props.collections.get(rule.collectionId)
    return {
      label: rule.name,
      description: row && `#${row.ordinal} · ${row.collection.name} · ${row.collection.action}`,
      onSelect() {
        selected = rule
      },
    }
  }),
)
function followSelection(event: Event) {
  if (selected) {
    event.preventDefault()
    emit('inspect', selected)
    selected = undefined
  }
}
onDeactivated(() => {
  open.value = false
})
</script>
<template>
  <button
    v-if="rules.length === 1 && rules[0]"
    type="button"
    class="flex min-h-8 max-w-full cursor-pointer items-center gap-1 text-left text-sm font-medium hover:underline max-lg:min-h-11"
    @click="emit('inspect', rules[0])"
  >
    <UIcon name="i-lucide-arrow-up-right" class="size-4 shrink-0 text-muted" />
    <span>Inspect {{ rules[0].name }}</span>
  </button>
  <UDropdownMenu
    v-else
    v-model:open="open"
    :items="items"
    :content="{ align: 'start', onCloseAutoFocus: followSelection }"
    :ui="{
      content: 'z-50 w-80 max-w-[calc(100vw-2rem)]',
      item: 'cursor-pointer max-lg:min-h-11',
      itemLabel: 'wrap-anywhere whitespace-normal font-semibold',
      itemDescription: 'wrap-anywhere whitespace-normal',
    }"
  >
    <UButton
      variant="link"
      color="neutral"
      class="px-0"
      icon="i-lucide-git-branch"
      trailing-icon="i-lucide-chevron-down"
    >
      Contributing rules ({{ rules.length }})
    </UButton>
  </UDropdownMenu>
</template>
