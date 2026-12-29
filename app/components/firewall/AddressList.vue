<script setup lang="ts">
import { matchesIpGroupAddress } from '~/utils/simulatorInspection'
import type { AddressPart } from '~/utils/simulatorPresentation'

defineProps<{ parts: AddressPart[]; search?: string }>()
const { copy } = useClipboardFeedback()
</script>
<template>
  <div class="min-w-0 space-y-2 wrap-anywhere">
    <div v-for="(part, index) in parts" :key="index">
      <div v-if="part.label" class="flex items-start gap-1.5 text-sm font-medium">
        <UIcon
          v-if="part.groupId"
          name="i-lucide-boxes"
          class="mt-0.5 size-4 shrink-0 text-muted"
        />
        <span>{{ part.label }}</span>
      </div>
      <span v-if="part.missing || !part.values.length" class="text-xs text-warning">
        {{ part.missing ? 'Missing IP group' : 'Empty group · Rule skipped' }}
      </span>
      <ul
        v-else
        class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-x-3 gap-y-1 font-mono text-[13px] tabular-nums"
        :class="{ 'mt-1': part.label }"
      >
        <li v-for="(value, i) in part.values" :key="i">
          <mark
            v-if="search && matchesIpGroupAddress(value, search)"
            class="bg-warning/20 font-semibold text-highlighted"
            >{{ value }}</mark
          >
          <template v-else>{{ value }}</template>
        </li>
      </ul>
      <AppDisclosure v-if="part.groupId" title="Resource ID" class="compact-disclosure">
        <div class="flex items-start gap-2">
          <code class="min-w-0 flex-1 text-xs wrap-anywhere">{{ part.groupId }}</code>
          <UButton
            aria-label="Copy group resource ID"
            icon="i-lucide-copy"
            color="neutral"
            variant="ghost"
            @click="copy(part.groupId)"
          />
        </div>
      </AppDisclosure>
    </div>
    <p v-if="!parts.length" class="text-muted">—</p>
  </div>
</template>
