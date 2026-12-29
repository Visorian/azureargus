<script setup lang="ts">
import type { RulePointer } from '~/utils/firewallCoverage'
import type { InspectedRule, PolicyInspection } from '~/utils/simulatorInspection'
import { trafficFlow } from '~/utils/trafficFlow'
import type { FlowOrigin, FlowView } from '~/utils/trafficView'
import { initialView } from '~/utils/trafficView'

const props = defineProps<{
  detail: InspectedRule
  collections: PolicyInspection['byId']
  complete: boolean
  back?: FlowOrigin
}>()
const emit = defineEmits<{ inspect: [target: RulePointer, origin?: FlowOrigin] }>()
const open = ref(false)
const view = ref<FlowView>()
const body = useTemplateRef<HTMLElement>('body')
const collection = computed(() => props.collections.get(props.detail.collectionId)?.collection)
const flow = computed(() => trafficFlow(props.detail, props.collections))
const issue = computed(
  () => props.detail.issues.find((item) => item.earlier?.length) ?? props.detail.issues[0],
)
let selected: { target: RulePointer; origin?: FlowOrigin } | undefined

function show(value: boolean) {
  if (value) {
    view.value = props.back?.view ?? (flow.value && initialView(flow.value))
  }
  open.value = value
}
function restoreFocus(event: Event) {
  const button = body.value?.querySelector<HTMLButtonElement>('button[aria-current="true"]')
  if (button) {
    event.preventDefault()
    button.focus()
  }
}
function inspect(target: RulePointer, link?: string) {
  selected = {
    target,
    origin:
      view.value && link !== undefined
        ? { detail: props.detail, view: view.value, link }
        : undefined,
  }
  open.value = false
}
function afterClose(event: Event) {
  if (selected) {
    event.preventDefault()
    emit('inspect', selected.target, selected.origin)
    selected = undefined
  }
}
async function closeTrace() {
  if (view.value) {
    view.value = { ...view.value, trace: undefined }
    await nextTick()
    body.value?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus()
  }
}
async function focusTrace() {
  await nextTick()
  body.value?.scrollIntoView({ behavior: 'instant', block: 'start' })
  const control =
    body.value?.querySelector<HTMLElement>('input[type="range"]') ??
    body.value?.querySelector<HTMLElement>('input')
  control?.focus()
}
onDeactivated(() => {
  open.value = false
})
</script>
<template>
  <UModal
    :open="open"
    :title="detail.rule.name"
    :content="{ onOpenAutoFocus: restoreFocus, onCloseAutoFocus: afterClose }"
    :ui="{
      content: 'max-w-4xl',
      title: 'wrap-anywhere',
      description: 'mt-0.5 flex flex-wrap items-center gap-x-3 text-sm wrap-anywhere',
      body: 'p-3 sm:p-5',
    }"
    @update:open="show"
  >
    <UButton
      :icon="back ? 'i-lucide-arrow-left' : 'i-lucide-split'"
      variant="link"
      class="px-0"
      :title="back ? detail.rule.name : undefined"
      >{{ back ? 'Back to traffic flow' : 'Show traffic flow' }}</UButton
    >
    <template #description>
      <FirewallFindingLabel v-if="issue" :finding="issue" />
      <span>{{ detail.rule.ruleType }} · {{ collection?.name }} · {{ collection?.action }}</span>
    </template>
    <template #body>
      <div ref="body" class="traffic-body">
        <p v-if="!complete" class="mb-3 text-sm text-warning">
          Incomplete import. Missing rules could change this flow.
        </p>
        <template v-if="flow && view">
          <FirewallTrafficTrace
            v-if="view.trace"
            v-model="view"
            :trace="view.trace"
            :detail="detail"
            :flow="flow"
            :collections="collections"
            :link="back?.link"
            @inspect="(step, link) => inspect(step.detail, link)"
            @back="closeTrace"
          />
          <FirewallTrafficSplit
            v-else
            v-model="view"
            :detail="detail"
            :flow="flow"
            :collections="collections"
            :link="back?.link"
            @inspect="(step, link) => inspect(step.detail, link)"
            @trace="focusTrace"
          />
          <p class="mt-3 flex items-start gap-1.5 text-xs text-muted">
            <UIcon name="i-lucide-info" class="mt-px size-3.5 shrink-0" />
            <span
              >New connections · Runtime inspection excluded<template v-if="flow.names.size">
                · Named targets compared by name, live addresses unknown</template
              ></span
            >
          </p>
        </template>
        <div v-else class="space-y-2 text-sm">
          <p>This rule has too many overlaps or unresolved targets to count its sources.</p>
          <FirewallContributingRules
            v-if="issue?.earlier?.length"
            :rules="issue.earlier"
            :collections="collections"
            @inspect="inspect($event)"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
