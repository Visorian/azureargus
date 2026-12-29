<script setup lang="ts">
import { addressRange } from '#shared/utils/firewallSimulator'
import { ruleKey } from '~/utils/firewallCoverage'
import type { InspectedRule, PolicyInspection } from '~/utils/simulatorInspection'
import { addressSummary } from '~/utils/simulatorPresentation'
import type { FlowBranch, Step, TrafficFlow } from '~/utils/trafficFlow'
import {
  exampleAddress,
  exampleService,
  formatAddress,
  formatService,
  holds,
  ipv4,
  sameOutcome,
  traceConnection,
  trafficFlow,
} from '~/utils/trafficFlow'
import type { FlowView } from '~/utils/trafficView'
import {
  addressAt,
  addressOffset,
  choiceAt,
  countAddresses,
  flowChoices,
  flowGroups,
  flowIcons,
  flowSegments,
  flowSources,
  flowTitles,
  flowTones,
  isAffected,
  mainStep,
  matchCondition,
  outcomeChanges,
  serviceItems,
  stepNumber,
  targetName,
} from '~/utils/trafficView'

type Trace = NonNullable<FlowView['trace']>
const view = defineModel<FlowView>({ required: true })
const props = defineProps<{
  detail: InspectedRule
  flow: TrafficFlow
  collections: PolicyInspection['byId']
  trace: Trace
  link?: string
}>()
const emit = defineEmits<{ inspect: [step: Step, link: string]; back: [] }>()
const app = computed(() => props.detail.rule.ruleType === 'Application')
const icons = computed(() => flowIcons(props.flow.here.action))
const titles = computed(() => flowTitles(props.flow.here.action))
const source = computed(() => {
  const sources = flowSources(props.detail)
  return sources.find((item) => item.value === view.value.source) ?? sources[0]
})
const ranges = computed(() => source.value?.ranges ?? [])
const total = computed(() => countAddresses(ranges.value))
const target = computed(() =>
  choiceAt(flowChoices(props.flow, ranges.value), view.value.destination),
)
// Named targets are points of their own. Numeric ranges need one usable address.
const destination = computed(() => {
  const range = target.value?.range
  return range && !props.flow.names.has(range[0])
    ? (exampleAddress([range]) ?? range[0])
    : view.value.destination
})
const destinationName = computed(() =>
  targetName(props.flow, [destination.value, destination.value]),
)
// The preview evaluates a second flow. It never changes the loaded configuration.
const active = computed(() =>
  props.trace.omit ? trafficFlow(props.detail, props.collections, props.trace.omit) : props.flow,
)
const services = computed(() =>
  active.value ? flowChoices(active.value, ranges.value, destination.value) : [],
)
const ports = computed(() => serviceItems(services.value, app.value))
const port = computed(() => formatService([props.trace.service, props.trace.service], app.value))

const segments = computed(() =>
  active.value
    ? flowSegments(
        flowGroups(active.value, ranges.value, destination.value, props.trace.service),
      ).map(({ range, branch }) => ({
        range,
        branch,
        share: countAddresses([range]) / total.value,
      }))
    : [],
)
const result = computed(
  () =>
    active.value &&
    traceConnection(active.value, {
      source: props.trace.source,
      destination: destination.value,
      service: props.trace.service,
    }),
)
const slider = useTemplateRef<HTMLInputElement>('slider')
// Point at problems that are too narrow to see at the scale of the track.
const markers = computed(() => {
  const spots = new Map<number, { at: number; branch: FlowBranch; ip: string }>()
  let start = 0
  for (const { branch, share, range } of segments.value) {
    const at = start + share / 2
    start += share
    const spot = Math.round(at * 200)
    if (share < 0.01 && isAffected(branch) && spots.get(spot)?.branch !== 'opposite') {
      spots.set(spot, { at, branch, ip: ipv4(Math.floor((range[0] + range[1]) / 2)) })
    }
  }
  // Split the space between close markers so each arrow has its own click target.
  return [...spots.values()].map(({ at, branch, ip }, i, all) => {
    const previous = all[i - 1]
    const next = all[i + 1]
    return {
      ip,
      branch,
      label: `Jump to ${ip} · ${titles.value[branch]}`,
      style: {
        left: `${100 * at}%`,
        '--before': previous && `${50 * (at - previous.at)}cqw`,
        '--after': next && `${50 * (next.at - at)}cqw`,
      },
    }
  })
})
const change = computed(() => outcomeChanges(segments.value, props.trace.source))
const ticks = computed(() => {
  const first = ranges.value[0]?.[0] ?? 0
  const last = ranges.value.at(-1)?.[1] ?? 0
  const short = Math.floor(first / 256) === Math.floor(last / 256)
  const name = (address: number) => (short ? `.${address % 256}` : ipv4(address))
  const marks = [{ label: name(first), at: 0 }]
  let at = 0
  for (const { range, share } of segments.value) {
    if (short && at - (marks.at(-1)?.at ?? 0) >= 0.1 && at <= 0.9) {
      marks.push({ label: name(range[0]), at })
    }
    at += share
  }
  return [...marks, { label: name(last), at: 1 }]
})

function update(values: Partial<Trace>) {
  view.value = { ...view.value, trace: { ...props.trace, ...values } }
}
function jump(point?: number) {
  if (point !== undefined) {
    update({ source: point })
  }
}
const offset = computed({
  get: () => addressOffset(ranges.value, props.trace.source),
  set: (value) => {
    update({ source: addressAt(ranges.value, value) })
  },
})
const service = computed({
  get: () => String(choiceAt(services.value, props.trace.service)?.range[0]),
  set: (value) => {
    const choice = choiceAt(services.value, Number(value))
    if (choice) {
      update({ service: exampleService(choice.range) })
    }
  },
})
const address = ref('')
const invalid = computed(() => {
  const range = addressRange(address.value.trim())
  if (!range || range[0] !== range[1]) {
    return 'Enter an IPv4 address'
  }
  return holds(ranges.value, range[0]) ? undefined : 'Outside the source range'
})
watch(
  () => props.trace.source,
  (value) => {
    if (invalid.value || addressRange(address.value.trim())?.[0] !== value) {
      address.value = ipv4(value)
    }
  },
  { immediate: true },
)
function enterAddress(value: string) {
  address.value = value
  const point = addressRange(value.trim())?.[0]
  if (point !== undefined && !invalid.value) {
    update({ source: point })
  }
}

function selectMarker(ip: string) {
  enterAddress(ip)
  slider.value?.focus({ preventScroll: true })
}

const omittedStep = computed(() => result.value?.steps.find((step) => step.status === 'omitted'))
const decisions = computed(
  () =>
    result.value?.steps.filter((step) => step.status === 'match' || step.status === 'possible') ??
    [],
)
const uncertain = computed(() => decisions.value[0]?.status === 'possible')
const culprit = computed(() => mainStep(decisions.value, props.flow.here))
const canPreview = computed(() => culprit.value && culprit.value.detail !== props.detail)
const previewLabel = computed(() => {
  const step = omittedStep.value ?? culprit.value
  const name = step ? stepNumber(step, props.collections) : 'rule'
  return props.trace.omit ? `Restore ${name}` : `Preview without ${name}`
})
function togglePreview() {
  const detail = culprit.value?.detail
  update({
    omit:
      props.trace.omit || !detail
        ? undefined
        : { collectionId: detail.collectionId, ruleIndex: detail.ruleIndex },
  })
}
function describe(step: NonNullable<typeof result.value>['steps'][number]) {
  const { detail, misses } = step
  switch (step.status) {
    case 'possible': {
      return { text: matchCondition(detail), value: '' }
    }
    case 'match': {
      return { text: uncertain.value ? 'Otherwise' : 'First match', value: '' }
    }
    case 'omitted': {
      return { text: 'Skipped in preview', value: '' }
    }
    case 'empty': {
      return { text: 'Empty IP group', value: '' }
    }
    case 'unreached': {
      return { text: 'Not reached', value: '' }
    }
    default: {
      if (misses[0] === 'earlier target') {
        return { text: 'Target already missed', value: '' }
      }
      const names = misses.map((miss) => (miss === 'destination' && app.value ? 'host' : miss))
      const text = `${names.join(', ')} ${names.length === 1 ? 'differs' : 'differ'}`
      const values = {
        source: addressSummary(detail.from),
        destination: addressSummary(detail.to),
        protocol: detail.service,
        port: detail.service,
        'earlier target': '',
      }
      return { text: text[0]?.toUpperCase() + text.slice(1), value: values[misses[0] ?? 'port'] }
    }
  }
}
function outcome(step: Step) {
  const label = { Allow: 'Allowed', Deny: 'Blocked', DNAT: 'Translated' }[step.action]
  if (step.detail === props.detail) {
    return { label, tone: 'primary', icon: icons.value.here, relation: 'Here' } as const
  }
  if (sameOutcome(step, props.flow.here)) {
    return { label, tone: 'neutral', icon: icons.value.same, relation: 'Earlier rule' } as const
  }
  return {
    label,
    tone: 'warning',
    icon: icons.value.opposite,
    relation: props.flow.here.action === 'Deny' ? 'Bypass' : 'Earlier rule',
  } as const
}
// In long policies, keep the rules that decide any of these sources and fold the rest.
const shortList = 8
const deciding = computed(() => {
  const keys = new Set<string>()
  for (const flow of [props.flow, active.value]) {
    if (!flow) {
      continue
    }
    for (const group of flowGroups(flow, ranges.value, destination.value, props.trace.service)) {
      for (const { row } of group.slices) {
        for (const step of [row, ...(row.alternatives ?? [])]) {
          keys.add(ruleKey(step.detail))
        }
      }
    }
  }
  return keys
})
const relevant = computed(() => {
  const keys = new Set(deciding.value.size > shortList ? [] : deciding.value)
  for (const { detail, status } of result.value?.steps ?? []) {
    if (
      detail === props.detail ||
      status === 'match' ||
      status === 'possible' ||
      status === 'omitted'
    ) {
      keys.add(ruleKey(detail))
    }
  }
  return keys
})
const foldable = computed(
  () =>
    (result.value?.steps.length ?? 0) > shortList &&
    result.value?.steps.some((step) => !relevant.value.has(ruleKey(step.detail))),
)
const rows = computed(() => {
  const list: { key: string; folded: number; step?: NonNullable<typeof culprit.value> }[] = []
  for (const step of result.value?.steps ?? []) {
    const key = ruleKey(step.detail)
    const last = list.at(-1)
    if (!foldable.value || props.trace.all || relevant.value.has(key)) {
      list.push({ key, folded: 0, step })
    } else if (last && last.folded > 0) {
      last.folded++
    } else {
      list.push({ key, folded: 1 })
    }
  }
  return list
})
</script>

<template>
  <div>
    <UButton
      icon="i-lucide-arrow-left"
      variant="link"
      color="neutral"
      class="mb-1 px-0"
      @click="emit('back')"
      >Traffic split</UButton
    >
    <div class="traffic-scope is-trace">
      <div class="min-w-0">
        <label class="mb-1 block text-xs text-muted" for="trace-source">Source IP</label>
        <UInput
          id="trace-source"
          :model-value="address"
          class="w-full"
          :ui="{ base: 'font-mono text-[13px]' }"
          inputmode="decimal"
          autocomplete="off"
          :spellcheck="false"
          :aria-invalid="invalid !== undefined"
          :aria-describedby="invalid && 'trace-source-error'"
          @update:model-value="enterAddress(String($event))"
        />
        <p v-if="invalid" id="trace-source-error" class="mt-1 text-xs text-error">{{ invalid }}</p>
      </div>
      <UIcon name="i-lucide-arrow-right" class="scope-arrow size-4 text-muted" />
      <div class="min-w-0">
        <div class="mb-1 text-xs text-muted">Destination</div>
        <code class="flex min-h-9 items-center text-[13px] wrap-anywhere @max-xl:min-h-0">{{
          destinationName
        }}</code>
      </div>
      <FirewallTrafficChoice
        v-if="active"
        v-model="service"
        class="scope-service"
        :label="ports.label"
        :items="ports.items"
        :titles="titles"
        segmented
      />
    </div>

    <template v-if="total > 1">
      <div class="mt-4 flex flex-wrap items-center justify-between gap-x-3">
        <h3 class="text-sm font-semibold">
          Trace a source IP
          <span class="ml-1 text-xs font-normal wrap-anywhere text-muted">{{ source?.label }}</span>
        </h3>
        <div v-if="change.current" class="outcome-range" :class="{ invisible: invalid }">
          <span :data-tone="flowTones[change.current.branch]">
            <strong class="font-semibold text-(--status-color)">{{
              titles[change.current.branch]
            }}</strong>
            <code>{{ formatAddress(change.current.range) }}</code>
          </span>
          <UButton
            v-if="segments.length > 1"
            aria-label="Previous outcome"
            title="Previous outcome"
            variant="ghost"
            color="neutral"
            icon="i-lucide-chevron-left"
            :aria-disabled="change.previous === undefined"
            @click="jump(change.previous)"
          />
          <UButton
            v-if="segments.length > 1"
            aria-label="Next outcome"
            title="Next outcome"
            variant="ghost"
            color="neutral"
            icon="i-lucide-chevron-right"
            :aria-disabled="change.next === undefined"
            @click="jump(change.next)"
          />
        </div>
      </div>
      <div class="scrub">
        <div v-memo="[segments]" class="scrub-track">
          <span
            v-for="{ range, branch, share } in segments"
            :key="range[0]"
            :style="{ width: `${100 * share}%` }"
            :data-tone="flowTones[branch]"
            :data-branch="branch"
          />
        </div>
        <button
          v-for="{ ip, branch, label, style } in markers"
          :key="ip"
          type="button"
          class="scrub-marker"
          :style="style"
          :data-tone="flowTones[branch]"
          :aria-label="label"
          :title="label"
          @click="selectMarker(ip)"
        />
        <input
          ref="slider"
          v-model.number="offset"
          type="range"
          :data-tone="result && !invalid ? flowTones[result.branch] : undefined"
          min="0"
          :max="total - 1"
          aria-label="Source IP in range"
          :aria-valuetext="
            result && !invalid
              ? `${ipv4(trace.source)}, ${titles[result.branch]}`
              : ipv4(trace.source)
          "
        />
      </div>
      <div class="ticks" aria-hidden="true">
        <span v-for="{ label, at } in ticks" :key="at" :style="{ left: `${100 * at}%` }">{{
          label
        }}</span>
      </div>
    </template>

    <template v-if="result">
      <div v-if="foldable" class="mt-2 flex justify-end" :class="{ invisible: invalid }">
        <UButton
          variant="link"
          color="neutral"
          class="px-0 text-xs"
          :aria-pressed="trace.all"
          @click="update({ all: !trace.all })"
          >{{
            trace.all ? 'Relevant rules only' : `Show all ${result.steps.length} rules`
          }}</UButton
        >
      </div>
      <ol class="my-3" :class="{ invisible: invalid }" aria-label="Rule order">
        <template v-for="{ key, folded, step } in rows" :key="key">
          <li v-if="!step" class="step is-faded">
            <span class="node" aria-hidden="true">…</span>
            <span class="col-span-full col-start-2 text-xs text-muted"
              >{{ folded }} more {{ folded === 1 ? 'rule' : 'rules' }} without effect here</span
            >
          </li>
          <li
            v-else
            class="step"
            :class="{
              'is-hit': step.status === 'match' || step.status === 'possible',
              'is-conditional': uncertain,
              'is-faded':
                step.status !== 'miss' && step.status !== 'match' && step.status !== 'possible',
            }"
            :data-tone="outcome(step).tone"
            :data-status="step.status"
          >
            <span class="node" aria-hidden="true">
              <UIcon
                v-if="step.status === 'omitted'"
                name="i-lucide-eye-off"
                class="size-3.5"
              /><template v-else>{{ stepNumber(step, collections).slice(1) }}</template>
            </span>
            <FirewallTrafficRuleLink
              class="step-rule text-[13px]"
              numbered
              :step="step"
              :collections="collections"
              :current="link === key"
              @inspect="emit('inspect', step, key)"
            />
            <span class="step-reason text-xs wrap-anywhere">
              <strong v-if="step.status === 'match' || step.status === 'possible'">{{
                describe(step).text
              }}</strong>
              <template v-else>{{ describe(step).text }}</template>
              <span v-if="describe(step).value" class="block font-mono text-[11px] text-muted">{{
                describe(step).value
              }}</span>
            </span>
            <span v-if="step.status === 'match' || step.status === 'possible'" class="step-exit">
              <span class="exit-result">
                <UIcon :name="outcome(step).icon" class="size-4 shrink-0" />
                <span
                  ><strong class="block text-[13px] font-semibold">{{ outcome(step).label }}</strong
                  ><span class="block text-[11px] wrap-anywhere text-muted">{{
                    step.detail.translation || outcome(step).relation
                  }}</span></span
                >
              </span>
            </span>
          </li>
        </template>
      </ol>
    </template>
    <p v-else-if="!invalid" class="my-4 text-sm">
      Too many overlaps to preview the policy without this rule.
    </p>

    <div
      class="flex flex-wrap items-center justify-between gap-3 border-t border-default pt-3"
      :class="{ invisible: invalid }"
    >
      <div class="min-w-0" role="status">
        <p
          v-if="result"
          class="text-sm font-semibold text-(--status-color)"
          :data-tone="flowTones[result.branch]"
        >
          {{ titles[result.branch] }}
        </p>
        <p class="mt-0.5 font-mono text-xs wrap-anywhere text-muted">
          {{ ipv4(trace.source) }} → {{ destinationName }} · {{ port }}
        </p>
        <p v-if="trace.omit" class="mt-0.5 text-xs text-muted">
          Preview only · Configuration unchanged
        </p>
      </div>
      <UButton
        v-if="trace.omit || canPreview"
        :icon="trace.omit ? 'i-lucide-rotate-ccw' : 'i-lucide-eye-off'"
        variant="subtle"
        @click="togglePreview"
        >{{ previewLabel }}</UButton
      >
    </div>
  </div>
</template>

<style scoped>
.scrub {
  position: relative;
  container-type: inline-size;
  margin: 1.5rem 9px 0;
}
.scrub-marker {
  --start: min(12px, var(--before, 12px));
  --end: min(12px, var(--after, 12px));
  position: absolute;
  z-index: 1;
  top: -24px;
  width: calc(var(--start) + var(--end));
  height: 18px;
  margin-left: calc(-1 * var(--start));
  cursor: pointer;
}
.scrub-marker::before {
  content: '';
  display: block;
  height: 8px;
  background: var(--status-color);
  clip-path: polygon(calc(50% - 5.5px) 0, calc(50% + 5.5px) 0, var(--start) 100%);
}
.scrub-marker:is(:hover, :focus-visible)::before {
  height: 11px;
}
.outcome-range {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 0.75rem;
}
.outcome-range > span {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  column-gap: 0.5rem;
}
.scrub-track {
  display: flex;
  height: 12px;
  overflow: hidden;
  border-radius: 4px;
  background: var(--ui-border);
}
.scrub-track span {
  background: var(--status-color);
  opacity: 0.85;
}
.scrub-track span + span {
  box-shadow: inset 1px 0 var(--ui-bg);
}
.scrub-track :is([data-branch='conflict'], [data-branch='unclear']) {
  background: repeating-linear-gradient(
    -50deg,
    var(--status-color) 0 2px,
    color-mix(in srgb, var(--status-color) 25%, var(--ui-bg)) 2px 5px
  );
}
.scrub input {
  position: absolute;
  left: -9px;
  top: -11px;
  width: calc(100% + 18px);
  height: 34px;
  margin: 0;
  appearance: none;
  background: transparent;
  cursor: ew-resize;
}
.scrub input::-webkit-slider-thumb {
  appearance: none;
  box-sizing: border-box;
  width: 18px;
  height: 24px;
  border: 3px solid var(--ui-bg);
  border-radius: 5px;
  background: var(--status-color, var(--ui-text));
  box-shadow: 0 0 0 1px var(--ui-text);
}
.scrub input::-moz-range-thumb {
  box-sizing: border-box;
  width: 18px;
  height: 24px;
  border: 3px solid var(--ui-bg);
  border-radius: 5px;
  background: var(--status-color, var(--ui-text));
  box-shadow: 0 0 0 1px var(--ui-text);
}
.scrub input:focus-visible {
  outline: none !important;
}
.scrub input:focus-visible::-webkit-slider-thumb {
  box-shadow: 0 0 0 3px var(--ui-primary);
}
.scrub input:focus-visible::-moz-range-thumb {
  box-shadow: 0 0 0 3px var(--ui-primary);
}
.ticks {
  position: relative;
  height: 1.75rem;
  margin-inline: 9px;
  color: var(--ui-text-muted);
  font: 11px var(--font-mono);
}
.ticks span {
  position: absolute;
  top: 0.5rem;
  transform: translateX(-50%);
}
.ticks span:first-child {
  transform: none;
}
.ticks span:last-child {
  transform: translateX(-100%);
}
.step {
  position: relative;
  display: grid;
  grid-template-columns: 1.875rem minmax(0, 1.1fr) minmax(0, 1fr) 11rem;
  gap: 0.125rem 0.625rem;
  align-items: center;
  min-height: 3.25rem;
}
.step::before,
.step::after {
  content: '';
  position: absolute;
  left: 0.9375rem;
  height: 50%;
  border-left: 2px solid var(--ui-border);
  translate: -1px;
}
.step::before {
  top: 0;
}
.step::after {
  bottom: 0;
}
.step:first-child::before,
.step:last-child::after {
  display: none;
}
.step.is-faded::before,
.step.is-faded::after,
.step.is-hit::after {
  border-left-style: dashed;
}
.step.is-faded {
  color: var(--ui-text-muted);
}
.node {
  z-index: 1;
  display: grid;
  place-items: center;
  width: 1.875rem;
  height: 1.875rem;
  border: 1px solid var(--ui-border);
  border-radius: 50%;
  background: var(--ui-bg);
  color: var(--ui-text-muted);
  font-size: 11px;
  font-weight: 600;
}
.is-faded .node {
  border-style: dashed;
}
.is-hit .node {
  border-color: var(--status-color);
  color: var(--status-color);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--status-color) 12%, var(--ui-bg));
}
.is-hit.is-conditional .node {
  border-style: dashed;
}
.is-hit .step-reason strong {
  color: var(--status-color);
  font-weight: 600;
}
.step-exit {
  display: flex;
  align-items: center;
  color: var(--status-color);
}
.step-exit::before {
  content: '';
  flex: 1;
  min-width: 0.5rem;
  border-bottom: 2px solid var(--status-color);
}
.exit-result {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  padding: 0.375rem 0.625rem;
  border: 1px solid color-mix(in srgb, var(--status-color) 43%, var(--ui-border));
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--status-color) 9%, var(--ui-bg));
}
.is-conditional .step-exit::before {
  border-bottom-style: dashed;
}
.is-conditional .exit-result {
  border-style: dashed;
}
@container (width < 36rem) {
  .outcome-range {
    width: 100%;
  }
  .step {
    grid-template-columns: 1.875rem minmax(0, 1fr) 6.5rem;
    padding-block: 0.375rem;
  }
  .node {
    grid-row: 1 / 3;
  }
  .step-rule {
    grid-column: 2;
  }
  .step-reason {
    grid-column: 2;
  }
  .step-exit {
    grid-column: 3;
    grid-row: 1 / 3;
  }
  .step:not(.is-hit) :is(.step-rule, .step-reason) {
    grid-column: 2 / -1;
  }
  .exit-result .iconify {
    display: none;
  }
}
</style>
