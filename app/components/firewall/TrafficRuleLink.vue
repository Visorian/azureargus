<script setup lang="ts">
import type { PolicyInspection } from '~/utils/simulatorInspection'
import type { Step } from '~/utils/trafficFlow'
import { stepNumber } from '~/utils/trafficView'

const props = defineProps<{
  step: Step
  collections: PolicyInspection['byId']
  current?: boolean
  // The order is already visible next to the link.
  numbered?: boolean
}>()
defineEmits<{ inspect: [] }>()
const collection = computed(() => props.collections.get(props.step.detail.collectionId)?.collection)
</script>
<template>
  <span class="flex min-w-0 flex-wrap items-center gap-x-2.5">
    <button
      type="button"
      class="flex min-h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded text-left font-semibold hover:underline aria-current:bg-primary/10 aria-current:text-primary max-lg:min-h-11"
      :title="collection?.name"
      :aria-current="current || undefined"
      @click="$emit('inspect')"
    >
      <span class="shrink-0 font-normal text-muted tabular-nums" :class="{ 'sr-only': numbered }">{{
        stepNumber(step, collections)
      }}</span>
      <span class="min-w-0 wrap-anywhere">{{ step.detail.rule.name }}</span>
      <UIcon name="i-lucide-arrow-up-right" class="size-3.5 shrink-0 text-muted" />
    </button>
    <span class="inline-flex items-center gap-1 text-xs text-muted" :title="collection?.policyName">
      <UIcon
        :name="collection?.inherited ? 'i-lucide-globe' : 'i-lucide-network'"
        class="size-3"
      />{{ collection?.inherited ? 'Global' : 'Local' }}
    </span>
  </span>
</template>
