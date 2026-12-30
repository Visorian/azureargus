<script setup lang="ts">
import type { FirewallSnapshot } from '#shared/types/firewallAnalyzer'
import { firewallResourceKey, parseFirewallSnapshot } from '#shared/utils/firewallAnalyzer'
import { compareConfigurations, configurationGaps } from '~/utils/firewallComparison'

const props = defineProps<{ snapshot: FirewallSnapshot; sourceLabel: string }>()
const open = ref(false)
const dragging = ref(false)
const loading = ref(false)
const error = ref('')
const pasted = ref('')
interface Source {
  name: string
  snapshot: FirewallSnapshot
}
type Side = 'Before' | 'After'
function active() {
  return { name: props.sourceLabel, snapshot: props.snapshot }
}
const before = shallowRef<Source>(active())
const after = shallowRef<Source>()
const beforeInput = useTemplateRef<HTMLInputElement>('beforeInput')
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const picker = useTemplateRef<{ $el: HTMLButtonElement }>('picker')
const resultsHeading = useTemplateRef<HTMLElement>('resultsHeading')
let generation = 0

const files = computed(
  () =>
    [
      { side: 'Before', source: before.value },
      { side: 'After', source: after.value },
    ] as const,
)
const changes = computed(() =>
  after.value ? compareConfigurations(before.value.snapshot, after.value.snapshot) : [],
)
const groups = computed(() => ({
  before: before.value.snapshot.ipGroups,
  after: after.value?.snapshot.ipGroups ?? [],
}))
const partial = computed(() =>
  files.value.flatMap(({ side, source }) => {
    const gaps = source ? configurationGaps(source.snapshot) : []
    return gaps.length > 0 ? [{ side, gaps }] : []
  }),
)
const unrelated = computed(() => {
  const policies = new Set(
    before.value.snapshot.policies.map((policy) => firewallResourceKey(policy.id)),
  )
  return (
    after.value &&
    !after.value.snapshot.policies.some((policy) => policies.has(firewallResourceKey(policy.id)))
  )
})

function swap() {
  if (after.value) {
    const current = before.value
    before.value = after.value
    after.value = current
    error.value = ''
  }
}

function useActive() {
  before.value = active()
  error.value = ''
}

function resetAfter() {
  generation += 1
  loading.value = false
  error.value = ''
  dragging.value = false
  pasted.value = ''
  after.value = undefined
}
watch(
  () => props.snapshot,
  () => {
    before.value = active()
    resetAfter()
  },
)
watch(open, (shown) => {
  if (!shown) {
    generation += 1
    loading.value = false
    dragging.value = false
    error.value = ''
    pasted.value = ''
  }
})
onDeactivated(() => {
  open.value = false
})

async function clearComparison() {
  resetAfter()
  await nextTick()
  picker.value?.$el.focus()
}

async function compare(side: Side, file?: File) {
  const request = ++generation
  error.value = ''
  loading.value = true
  try {
    const input = file ? await file.text() : pasted.value
    if (request !== generation) {
      return
    }
    const snapshot = parseFirewallSnapshot(input)
    const source = { snapshot, name: file?.name ?? 'Pasted JSON' }
    if (side === 'Before') {
      before.value = source
    } else {
      after.value = source
      pasted.value = ''
    }
    await nextTick()
    resultsHeading.value?.focus({ preventScroll: true })
  } catch (error_: unknown) {
    if (request === generation) {
      error.value = error_ instanceof Error ? error_.message : 'Could not read the comparison file.'
    }
  } finally {
    if (request === generation) {
      loading.value = false
    }
  }
}

function chooseFile(side: Side, selection: FileList | null) {
  dragging.value = false
  if (selection && selection.length > 1) {
    error.value = 'Choose a single configuration file.'
  } else if (selection?.[0]) {
    void compare(side, selection[0])
  }
  const input = side === 'Before' ? beforeInput.value : fileInput.value
  if (input) {
    input.value = ''
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Compare configurations"
    description="All policies and IP groups · Local only"
    :ui="{
      content: [after ? 'max-w-5xl' : 'max-w-xl', changes.length && 'h-[min(48rem,92dvh)]'],
      body: 'touch-fields p-0 sm:p-0',
    }"
  >
    <UButton
      color="neutral"
      variant="outline"
      icon="i-lucide-git-compare-arrows"
      aria-label="Compare configurations"
    >
      <span>Compare<span class="hidden md:inline"> configurations</span></span>
    </UButton>
    <template #body>
      <input
        ref="beforeInput"
        type="file"
        class="hidden"
        aria-label="Before JSON file"
        accept=".json,.jsonl,.txt,application/json,text/plain"
        @change="chooseFile('Before', beforeInput?.files ?? null)"
      />
      <input
        ref="fileInput"
        type="file"
        class="hidden"
        aria-label="Comparison JSON file"
        accept=".json,.jsonl,.txt,application/json,text/plain"
        @change="chooseFile('After', fileInput?.files ?? null)"
      />
      <div class="space-y-3 p-4" :class="{ 'pb-0': changes.length }">
        <div
          ref="resultsHeading"
          tabindex="-1"
          role="group"
          aria-label="Comparison order"
          class="grid items-center gap-1 rounded-md border border-default bg-muted p-2"
          :class="after ? 'sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]' : ''"
        >
          <template v-for="file in files" :key="file.side">
            <UButton
              v-if="after && file.side === 'After'"
              color="neutral"
              variant="ghost"
              icon="i-lucide-arrow-left-right"
              aria-label="Swap before and after"
              title="Swap before and after"
              :disabled="loading"
              class="max-sm:col-start-1 max-sm:row-span-2 max-sm:row-start-1 max-sm:rotate-90"
              @click="swap"
            />
            <div
              v-if="file.source"
              class="flex min-w-0 items-center gap-1"
              :class="after ? 'max-sm:col-start-2' : ''"
            >
              <UIcon
                name="i-lucide-file-json"
                class="mx-1 size-5 shrink-0 text-muted max-sm:hidden"
              />
              <div class="min-w-0 flex-1">
                <p class="text-xs text-muted">
                  {{ file.side
                  }}<template v-if="file.source.snapshot === snapshot"> · Active</template>
                </p>
                <p class="text-sm font-semibold wrap-anywhere">{{ file.source.name }}</p>
              </div>
              <UButton
                color="neutral"
                variant="ghost"
                icon="i-lucide-file-up"
                :aria-label="`Replace ${file.side} JSON`"
                :title="`Replace ${file.side} JSON`"
                :disabled="loading"
                @click="file.side === 'Before' ? beforeInput?.click() : fileInput?.click()"
                ><span v-if="!after">Change</span></UButton
              >
              <UButton
                v-if="file.side === 'After'"
                color="neutral"
                variant="ghost"
                icon="i-lucide-x"
                aria-label="Remove After file"
                title="Remove After file"
                @click="clearComparison"
              />
              <UButton
                v-else-if="before.snapshot !== snapshot && after?.snapshot !== snapshot"
                color="neutral"
                variant="ghost"
                icon="i-lucide-undo-2"
                aria-label="Use active configuration as Before"
                title="Use active configuration as Before"
                :disabled="loading"
                @click="useActive"
              />
            </div>
          </template>
        </div>
        <AppNotice
          v-if="error"
          tone="error"
          title="Could not compare configurations"
          :description="error"
          class="wrap-anywhere"
        >
          <span v-if="after">The previous comparison is still shown.</span>
        </AppNotice>
        <template v-if="!after">
          <div
            class="flex flex-col items-center gap-2 rounded-lg border border-dashed px-3 py-6 text-center"
            :class="dragging ? 'border-primary bg-primary/10' : 'border-accented'"
            @dragover.prevent="dragging = true"
            @dragleave.prevent="dragging = false"
            @drop.prevent="chooseFile('After', $event.dataTransfer?.files ?? null)"
          >
            <UIcon name="i-lucide-file-plus-2" class="size-7 text-muted" />
            <p class="font-semibold">Drop the After configuration here</p>
            <UButton
              ref="picker"
              class="mt-1"
              icon="i-lucide-upload"
              :loading="loading"
              @click="fileInput?.click()"
              >Choose JSON file</UButton
            >
          </div>
          <AppDisclosure title="Paste JSON instead" class="compact-disclosure">
            <UTextarea
              v-model="pasted"
              aria-label="Comparison JSON text"
              class="w-full"
              :rows="5"
              :spellcheck="false"
              placeholder="Paste the second configuration"
            />
            <UButton class="mt-2" :disabled="!pasted.trim() || loading" @click="compare('After')"
              >Compare</UButton
            >
          </AppDisclosure>
        </template>
        <AppNotice
          v-if="after && partial.length"
          tone="warning"
          title="Incomplete configuration"
          description="Missing resources can appear as additions or removals."
        >
          <AppDisclosure
            v-for="file in partial"
            :key="file.side"
            class="compact-disclosure wrap-anywhere"
            :title="`${file.side} · ${file.gaps.length} ${file.gaps.length === 1 ? 'issue' : 'issues'}`"
          >
            <ul class="space-y-1">
              <li v-for="gap in file.gaps" :key="gap">{{ gap }}</li>
            </ul>
          </AppDisclosure>
        </AppNotice>
        <AppNotice
          v-if="unrelated"
          tone="warning"
          title="No matching policy IDs"
          description="Policies in different Azure resources appear as removals and additions."
        />
      </div>
      <FirewallComparisonResults
        v-if="after"
        :changes="changes"
        :groups="groups"
        :partial="partial.length > 0"
      />
    </template>
  </UModal>
</template>
