<script setup lang="ts">
import type { SimulatorExpectation, SimulatorTraffic } from '#shared/types/firewallSimulator'
import { verification, verificationOrder, verdictTone } from '~/utils/simulatorGroups'
import type { GroupPath, GroupResult } from '~/utils/simulatorGroups'
import { verificationTone } from '~/utils/simulatorPresentation'
import { formatAddress } from '~/utils/trafficFlow'

const offset = defineModel<number>('offset', { required: true })
const props = defineProps<{
  result: GroupResult
  expected: SimulatorExpectation
  source: string
  destination: string
  traffic: SimulatorTraffic
}>()
defineEmits<{ trace: [path: GroupPath] }>()
const heading = useTemplateRef<HTMLHeadingElement>('heading')
const check = computed(() => verification(props.result, props.expected))
const tone = computed(() => verificationTone(check.value, props.result.tone))
const count = computed(() => props.result.paths.reduce((total, row) => total + row.pairs, 0n))
const paths = computed(() => {
  const items = props.result.paths.map((path) => ({
    path,
    outcome: verification(path, props.expected),
  }))
  if (props.expected !== 'Any') {
    items.sort(
      (a, b) => verificationOrder.indexOf(a.outcome) - verificationOrder.indexOf(b.outcome),
    )
  }
  return items
})
const rows = computed(() =>
  paths.value.slice(offset.value, offset.value + 6).map(({ path, outcome }) => ({
    path,
    outcome,
    addresses: [path.source.map(formatAddress), path.destination.map(formatAddress)],
    decision: {
      'default-deny': 'Default deny',
      infrastructure: 'Platform rules unknown',
      'incomplete-policy': 'Incomplete policy',
      'unresolved-rule': 'Uncertain match',
      'rule-match': path.rule,
    }[path.cause],
  })),
)
function focus() {
  heading.value?.focus({ preventScroll: true })
  heading.value?.closest('section')?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
}
defineExpose({ focus })
</script>
<template>
  <section
    class="simulator-result min-w-0 space-y-3 wrap-anywhere"
    aria-label="IP group results"
    :data-tone="tone"
  >
    <div>
      <h2
        ref="heading"
        tabindex="-1"
        class="flex items-center gap-2 text-xl font-semibold"
        :class="check ? 'text-default' : 'text-(--status-color)'"
      >
        <AppStatusIcon v-if="!check" :tone="tone" class="size-6 shrink-0" />
        {{ result.label }}
      </h2>
      <p v-if="check" class="mt-1 flex items-center gap-1 font-semibold text-(--status-color)">
        <AppStatusIcon :tone="tone" class="size-5 shrink-0" />
        {{ check }} · expected {{ expected }}
      </p>
      <p class="mt-1 text-sm">{{ source }} → {{ destination }}</p>
      <p class="mt-1 text-xs text-muted">
        {{ traffic.direction === 'inbound' ? 'Inbound' : 'Outbound' }} · {{ traffic.protocol }}
        {{ traffic.protocol === 'ICMP' ? '' : traffic.destinationPort }}
        <span v-if="traffic.applicationProtocol !== 'None'">
          · {{ traffic.applicationProtocol.toUpperCase() }} {{ traffic.targetFqdn }}</span
        >
      </p>
    </div>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm font-medium tabular-nums">
      <span>{{ count.toLocaleString('en-US') }} {{ count === 1n ? 'IP pair' : 'IP pairs' }}</span>
      <template v-if="result.totals.size > 1">
        <AppStatusLabel
          v-for="[verdict, total] in result.totals"
          :key="verdict"
          :tone="verdictTone(verdict)"
          :label="`${verdict} · ${total.toLocaleString('en-US')}`"
        />
      </template>
    </div>
    <div class="divide-y divide-default border-t border-default">
      <div
        v-for="({ path, outcome, addresses, decision }, index) in rows"
        :key="index"
        class="space-y-1 py-2"
      >
        <div class="flex flex-wrap items-center justify-between gap-x-2">
          <div class="flex min-w-0 flex-wrap items-center gap-x-2 text-sm">
            <AppStatusLabel
              v-if="outcome"
              :label="outcome"
              :tone="verificationTone(outcome, 'warning')"
            />
            <AppStatusLabel v-else :label="path.verdict" :tone="verdictTone(path.verdict)" />
            <span v-if="outcome && path.cause !== 'default-deny'">{{ path.verdict }} ·</span>
            <span class="font-medium">{{ decision }}</span>
            <code v-if="path.translation" class="text-xs">→ {{ path.translation }}</code>
          </div>
          <UButton
            size="xs"
            variant="link"
            trailing-icon="i-lucide-arrow-right"
            class="px-0"
            :aria-label="`Trace example for ${decision}, path ${offset + index + 1}`"
            @click="$emit('trace', path)"
            >Trace example</UButton
          >
        </div>
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs">
          <template v-for="(parts, side) in addresses" :key="side">
            <UIcon v-if="side" name="i-lucide-arrow-right" class="size-3.5 shrink-0 text-muted" />
            <FirewallAddressLink
              v-if="parts.length > 1"
              :parts="[{ label: side ? 'Destination' : 'Source', values: parts }]"
            >
              <span class="underline decoration-dotted underline-offset-2"
                >{{ parts[0] }} +{{ parts.length - 1 }}</span
              >
            </FirewallAddressLink>
            <span v-else>{{ parts[0] }}</span>
          </template>
        </div>
      </div>
    </div>
    <FirewallTrafficPager
      v-if="result.paths.length > 6"
      v-model="offset"
      label="paths"
      :page-size="6"
      :count="result.paths.length"
    />
  </section>
</template>
