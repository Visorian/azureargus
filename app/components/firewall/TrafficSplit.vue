<script setup lang="ts">
import type { InspectedRule, PolicyInspection } from '~/utils/simulatorInspection'
import type { Step, TrafficFlow } from '~/utils/trafficFlow'
import {
  exampleAddress,
  exampleService,
  formatAddress,
  formatService,
  ipv4,
  sameOutcome,
  stepsOf,
} from '~/utils/trafficFlow'
import type { FlowSlice, FlowView } from '~/utils/trafficView'
import {
  affectedService,
  choiceAt,
  countAddresses,
  decidedBefore,
  flowChoices,
  flowGroups,
  flowHeadline,
  flowIcons,
  flowSources,
  flowTitles,
  flowTones,
  formatCount,
  formatShare,
  mainStep,
  matchCondition,
  reachesHere,
  serviceItems,
  stepNumber,
  targetItems,
} from '~/utils/trafficView'

const view = defineModel<FlowView>({ required: true })
const props = defineProps<{
  detail: InspectedRule
  flow: TrafficFlow
  collections: PolicyInspection['byId']
  link?: string
}>()
const emit = defineEmits<{ inspect: [step: Step, link: string]; trace: [] }>()
const hatchId = useId()
const pageSize = 3
const app = computed(() => props.detail.rule.ruleType === 'Application')
const icons = computed(() => flowIcons(props.flow.here.action))
const titles = computed(() => flowTitles(props.flow.here.action))
const sources = computed(() => flowSources(props.detail))
const source = computed(
  () => sources.value.find((item) => item.value === view.value.source) ?? sources.value[0],
)
const ranges = computed(() => source.value?.ranges ?? [])
const total = computed(() => countAddresses(ranges.value))
const targets = computed(() => flowChoices(props.flow, ranges.value))
const target = computed(() => choiceAt(targets.value, view.value.destination) ?? targets.value[0])
const services = computed(() =>
  flowChoices(props.flow, ranges.value, target.value?.range[0] ?? view.value.destination),
)
const service = computed(() => choiceAt(services.value, view.value.service) ?? services.value[0])
const ports = computed(() => serviceItems(services.value, app.value))
const groups = computed(() =>
  target.value && service.value
    ? flowGroups(props.flow, ranges.value, target.value.range[0], service.value.range[0])
    : [],
)
const current = computed(
  () => groups.value.find((group) => group.branch === view.value.branch) ?? groups.value[0],
)
const headline = computed(() => {
  const { action } = props.flow.here
  const name = service.value ? formatService(service.value.range, app.value) : ''
  return flowHeadline(action, groups.value, name)
})
const reached = computed(() =>
  reachesHere(
    props.flow,
    groups.value.flatMap(({ slices }) => slices.map(({ row }) => row)),
  ),
)
const unreachable = computed(
  () => !reachesHere(props.flow, [props.flow.here, ...props.flow.unclear]),
)
const height = 288
const ribbons = computed(() => {
  const slot = height / (groups.value.length + (reached.value ? 0 : 1))
  const scale = Math.min(
    158,
    ...groups.value.map(({ count }) => ((slot - 14) * total.value) / count),
  )
  let start = (height - scale) / 2
  return groups.value.map(({ branch, count }, index) => {
    const size = (count / total.value) * scale
    const end = slot * (index + 0.5) - size / 2
    const top = start
    start += size
    return {
      branch,
      top,
      end,
      size: Math.max(size, 1.5),
      path: `M3 ${top} C120 ${top} 121 ${end} 236 ${end} V${end + size} C121 ${end + size} 120 ${top + size} 3 ${top + size}Z`,
    }
  })
})

function update(change: Partial<FlowView>) {
  view.value = { ...view.value, page: 0, ...change }
}
function moveTo(change: { source?: string; destination?: number }) {
  const scope = sources.value.find((item) => item.value === change.source) ?? source.value
  const destination = change.destination ?? view.value.destination
  const port = affectedService(props.flow, scope?.ranges ?? [], destination, view.value.service)
  update({
    ...change,
    service: port,
    // Show the problem that this port was picked for.
    branch: port === view.value.service ? view.value.branch : undefined,
  })
}
const sourceValue = computed({
  get: () => source.value?.value ?? 'all',
  set: (value) => {
    moveTo({ source: value })
  },
})
const targetValue = computed({
  get: () => String(target.value?.range[0]),
  set: (value) => {
    moveTo({ destination: Number(value) })
  },
})
const serviceValue = computed({
  get: () => String(service.value?.range[0]),
  set: (value) => {
    update({ service: Number(value) })
  },
})
const page = computed({
  get: () => view.value.page,
  set: (value) => {
    update({ page: value })
  },
})

function summary(slices: FlowSlice[]) {
  const step = slices[0] && mainStep(stepsOf(slices[0].row), props.flow.here)
  return step ? `${stepNumber(step, props.collections)} ${step.detail.rule.name}` : ''
}
const rows = computed(() => {
  const group = current.value
  return (group?.slices ?? []).slice(page.value, page.value + pageSize).map((slice) => ({
    slice,
    id: stepsOf(slice.row)
      .map((step) => `${step.ordinal}.${step.detail.ruleIndex}`)
      .join('/'),
    steps: stepsOf(slice.row),
    values: slice.source.map((range) => formatAddress(range)),
    before: decidedBefore(props.flow, slice, groups.value, ranges.value),
    example: exampleAddress(slice.source) ?? 0,
  }))
})
function trace(address: number) {
  const range = service.value?.range
  if (range && target.value) {
    view.value = {
      ...view.value,
      branch: current.value?.branch,
      trace: { source: address, service: exampleService(range), all: false },
    }
    emit('trace')
  }
}
function setPaths(id: string, offset?: number) {
  view.value = { ...view.value, paths: { ...view.value.paths, [id]: offset } }
}
</script>

<template>
  <div class="traffic-split">
    <div class="traffic-scope">
      <FirewallTrafficChoice v-model="sourceValue" label="Source" :items="sources" />
      <UIcon name="i-lucide-arrow-right" class="scope-arrow size-4 text-muted" />
      <div class="min-w-0">
        <FirewallTrafficChoice
          v-model="targetValue"
          label="Destination"
          :items="targetItems(flow, targets)"
          :titles="titles"
        />
        <p v-if="detail.translation" class="font-mono text-xs wrap-anywhere text-muted">
          → {{ detail.translation }}
        </p>
      </div>
      <FirewallTrafficChoice
        v-model="serviceValue"
        class="scope-service"
        :label="ports.label"
        :items="ports.items"
        :titles="titles"
        segmented
      />
    </div>

    <div class="mt-4 mb-1 flex flex-wrap items-baseline justify-between gap-x-3">
      <h3 class="text-sm font-semibold" aria-live="polite">{{ headline.title }}</h3>
      <span class="text-xs text-muted">{{ headline.hint }}</span>
    </div>
    <div class="traffic-flow">
      <div class="flow-source">
        <UIcon name="i-lucide-network" class="mb-1 size-5 text-muted" />
        <strong
          class="text-2xl/tight font-semibold tabular-nums"
          :title="total.toLocaleString('en-US')"
          >{{ formatCount(total) }}</strong
        >
        <span class="text-xs text-muted">source {{ total === 1 ? 'IP' : 'IPs' }}</span>
      </div>
      <svg
        class="flow-ribbons"
        :viewBox="`0 0 240 ${height}`"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <pattern
            v-for="tone in ['warning', 'neutral']"
            :id="`${hatchId}-${tone}`"
            :key="tone"
            :data-tone="tone"
            width="7"
            height="7"
            patternUnits="userSpaceOnUse"
          >
            <path d="M-1 1L1 -1M0 7L7 0M6 8L8 6" class="flow-hatch" />
          </pattern>
        </defs>
        <g
          v-for="ribbon in ribbons"
          :key="ribbon.branch"
          :data-tone="flowTones[ribbon.branch]"
          :data-ribbon="ribbon.branch"
          :data-active="current?.branch === ribbon.branch"
          @click="update({ branch: ribbon.branch })"
        >
          <path class="flow-ribbon" :d="ribbon.path" />
          <path
            v-if="ribbon.branch === 'conflict' || ribbon.branch === 'unclear'"
            :d="ribbon.path"
            :fill="`url(#${hatchId}-${flowTones[ribbon.branch]})`"
          />
          <rect x="0" :y="ribbon.top" width="6" :height="ribbon.size" />
          <rect x="234" :y="ribbon.end" width="6" :height="ribbon.size" rx="1.5" />
        </g>
      </svg>
      <ul class="flow-outcomes">
        <li
          v-for="{ branch, slices, count } in groups"
          :key="branch"
          :data-tone="flowTones[branch]"
        >
          <button
            type="button"
            class="flow-outcome"
            :data-branch="branch"
            :aria-pressed="current?.branch === branch"
            @click="update({ branch })"
          >
            <UIcon :name="icons[branch]" class="flow-icon size-4 shrink-0" />
            <span class="min-w-0 flex-1">
              <strong class="block text-sm/tight font-semibold">{{ titles[branch] }}</strong>
              <span class="mt-0.5 block text-xs wrap-anywhere text-muted"
                >{{ summary(slices)
                }}<template v-if="slices.length > 1"> +{{ slices.length - 1 }}</template></span
              >
            </span>
            <span
              class="shrink-0 text-right leading-tight tabular-nums"
              :title="count.toLocaleString('en-US')"
            >
              <span class="block text-xl/none font-semibold">{{ formatCount(count) }}</span>
              <span class="sr-only">source IPs, </span>
              <span class="text-[11px] text-muted">{{ formatShare(count, total) }}</span>
            </span>
          </button>
        </li>
        <li v-if="!reached" class="flow-empty" data-tone="neutral">
          <UIcon name="i-lucide-shield-off" class="flow-icon size-4 shrink-0" />
          <span class="flex-1">{{
            unreachable ? 'Nothing reaches this rule' : 'None reach this rule for this selection'
          }}</span>
          <span class="text-xl/none font-semibold">0</span>
        </li>
      </ul>
    </div>

    <section
      v-if="current"
      class="flow-detail"
      :aria-label="titles[current.branch]"
      :data-tone="flowTones[current.branch]"
    >
      <div v-if="current.slices.length > pageSize" class="flex justify-end">
        <FirewallTrafficPager
          v-model="page"
          label="rules"
          :count="current.slices.length"
          :page-size="pageSize"
        />
      </div>
      <div
        v-for="{ slice, id, steps, values, before, example } in rows"
        :key="id"
        class="flow-rule"
      >
        <div class="min-w-0 space-y-1">
          <div
            v-for="(step, index) in steps"
            :key="index"
            class="flex min-w-0 flex-wrap items-center gap-x-2 text-sm"
          >
            <span v-if="slice.row.alternatives" class="w-full text-xs text-muted">{{
              index === steps.length - 1 ? 'Otherwise' : matchCondition(step.detail)
            }}</span>
            <span
              class="inline-flex shrink-0 items-center gap-1.5 font-semibold"
              :class="
                sameOutcome(step, flow.here) && current.branch === 'conflict'
                  ? 'text-muted'
                  : 'text-(--status-color)'
              "
            >
              <UIcon v-if="index === 0" :name="icons[current.branch]" class="size-4" />
              {{ step.action }}
            </span>
            <FirewallTrafficRuleLink
              :step="step"
              :collections="collections"
              :current="link === `${id}-${index}`"
              @inspect="emit('inspect', step, `${id}-${index}`)"
            />
            <code v-if="step.detail.translation" class="text-xs"
              >→ {{ step.detail.translation }}</code
            >
          </div>
          <p class="flex flex-wrap items-center gap-x-2 text-[13px] text-muted">
            <span class="sr-only">Effective sources</span>
            <FirewallAddressLink v-if="values.length > 3" :parts="[{ label: '', values }]">
              <code class="underline decoration-dotted underline-offset-2"
                >{{ values[0] }} +{{ values.length - 1 }}</code
              >
            </FirewallAddressLink>
            <code v-else class="text-default">{{ values.join(', ') }}</code>
            <span v-if="before[0]">
              {{ stepNumber(before[0].step, collections) }} decides
              {{ before[0].ranges[0] && formatAddress(before[0].ranges[0]) }}
              <template v-if="before.length > 1 || before[0].ranges.length > 1">and more </template
              >first</span
            >
          </p>
          <FirewallTrafficPaths
            v-if="slice.row.regions.length > 1"
            :model-value="view.paths[id]"
            :flow="flow"
            :row="slice.row"
            @update:model-value="setPaths(id, $event)"
          />
        </div>
        <UButton
          icon="i-lucide-route"
          trailing-icon="i-lucide-arrow-right"
          variant="subtle"
          class="flow-trace"
          :data-trace="id"
          @click="trace(example)"
          >Trace {{ ipv4(example) }}</UButton
        >
      </div>
    </section>
  </div>
</template>

<style scoped>
.traffic-flow {
  min-height: 288px;
  display: grid;
  grid-template-columns: 16% minmax(0, 1fr) min(45%, 320px);
  margin-bottom: 1rem;
}
.flow-source {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding-right: 0.5rem;
  text-align: center;
}
.flow-ribbons {
  display: block;
  width: 100%;
  height: 0;
  min-height: 100%;
}
.flow-ribbons g {
  cursor: pointer;
}
.flow-ribbon {
  fill: var(--status-color);
  fill-opacity: 0.35;
  stroke: var(--status-color);
  stroke-opacity: 0.6;
  vector-effect: non-scaling-stroke;
}
.flow-ribbons g:hover .flow-ribbon {
  fill-opacity: 0.55;
}
.flow-ribbons [data-active='true'] .flow-ribbon {
  fill-opacity: 0.75;
  stroke-opacity: 1;
}
.flow-ribbons :is([data-ribbon='conflict'], [data-ribbon='unclear']) .flow-ribbon {
  fill-opacity: 0.1;
  stroke-dasharray: 4 3;
}
.flow-ribbons rect {
  fill: var(--status-color);
}
.flow-hatch {
  stroke: var(--status-color);
  stroke-width: 1.6;
  opacity: 0.76;
}
.flow-outcomes {
  display: grid;
  grid-auto-rows: 1fr;
  align-items: center;
}
.flow-outcome,
.flow-empty {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  width: calc(100% - 0.625rem);
  margin-left: 0.625rem;
  min-height: 3.75rem;
  padding: 0.5rem 0.6875rem;
  border: 1px solid transparent;
  border-radius: 0.5rem;
  color: var(--status-color);
  text-align: left;
}
.flow-outcome {
  cursor: pointer;
}
.flow-outcome:is(:hover, [aria-pressed='true']) {
  background: color-mix(in srgb, var(--status-color) 9%, var(--ui-bg));
}
.flow-outcome[aria-pressed='true'] {
  border-color: color-mix(in srgb, var(--status-color) 43%, var(--ui-border));
}
.flow-outcome:is([data-branch='conflict'], [data-branch='unclear']) {
  border-style: dashed;
}
.flow-empty {
  border: 1px dashed var(--ui-border);
  font-size: 13px;
}
.flow-detail {
  border-top: 1px solid var(--ui-border);
}
.flow-rule {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.75rem 1rem;
  padding-block: 0.75rem;
}
.flow-rule + .flow-rule {
  border-top: 1px solid var(--ui-border);
}
@container (width < 36rem) {
  .traffic-flow {
    grid-template-columns: minmax(0, 1fr) min(66%, 260px);
    margin-bottom: 0.5rem;
  }
  .flow-source {
    display: none;
  }
  .flow-outcome,
  .flow-empty {
    gap: 0.4375rem;
    width: calc(100% - 0.375rem);
    margin-left: 0.375rem;
    padding: 0.4375rem;
  }
  .flow-rule {
    grid-template-columns: minmax(0, 1fr);
  }
}
@container (width < 20rem) {
  .flow-outcomes .flow-icon {
    display: none;
  }
}
</style>
