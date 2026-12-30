<script setup lang="ts">
import type { FirewallSnapshot } from '#shared/types/firewallAnalyzer'
import { parseFirewallSnapshot } from '#shared/utils/firewallAnalyzer'
import { compareConfigurations, hasMissingResources } from '~/utils/firewallComparison'

const props = defineProps<{ snapshot: FirewallSnapshot; sourceLabel: string }>()
const open = ref(false)
const dragging = ref(false)
const loading = ref(false)
const error = ref('')
const pasted = ref('')
const second = shallowRef<{ name: string; snapshot: FirewallSnapshot }>()
const reversed = ref(false)
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const picker = useTemplateRef<{ $el: HTMLButtonElement }>('picker')
const resultsHeading = useTemplateRef<HTMLElement>('resultsHeading')
let generation = 0

const files = computed(() => {
  const first = { name: props.sourceLabel, snapshot: props.snapshot }
  const pair = reversed.value ? [second.value, first] : [first, second.value]
  return pair.map((file, i) => ({
    side: i === 0 ? 'Before' : 'After',
    name: file?.name,
    partial: file && hasMissingResources(file.snapshot),
  }))
})
const changes = computed(() => {
  const other = second.value?.snapshot
  if (!other) {
    return []
  }
  return reversed.value
    ? compareConfigurations(other, props.snapshot)
    : compareConfigurations(props.snapshot, other)
})
const groups = computed(() => {
  const first = props.snapshot.ipGroups
  const other = second.value?.snapshot.ipGroups ?? []
  return reversed.value ? { before: other, after: first } : { before: first, after: other }
})
const partial = computed(() => files.value.filter((file) => file.partial).map((file) => file.side))

function reset() {
  generation += 1
  loading.value = false
  error.value = ''
  dragging.value = false
  pasted.value = ''
  second.value = undefined
  reversed.value = false
}
watch(() => props.snapshot, reset)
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
  reset()
  await nextTick()
  picker.value?.$el.focus()
}

async function compare(file?: File) {
  const request = ++generation
  error.value = ''
  loading.value = true
  try {
    const input = file ? await file.text() : pasted.value
    if (request !== generation) {
      return
    }
    const snapshot = parseFirewallSnapshot(input)
    second.value = { snapshot, name: file?.name ?? 'Pasted JSON' }
    pasted.value = ''
    reversed.value = false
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

function chooseFile(selection: FileList | null) {
  dragging.value = false
  if (selection && selection.length > 1) {
    error.value = 'Choose a single configuration file.'
  } else if (selection?.[0]) {
    void compare(selection[0])
  }
  if (fileInput.value) {
    fileInput.value.value = ''
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Compare configurations"
    description="All policies and IP groups · Local only"
    :ui="{
      content: second ? 'max-w-5xl' : 'max-w-xl',
      body: changes.length
        ? 'touch-fields h-[min(42rem,75dvh)] p-0 sm:p-0'
        : 'touch-fields p-0 sm:p-0',
    }"
  >
    <UButton
      color="neutral"
      variant="outline"
      icon="i-lucide-git-compare-arrows"
      aria-label="Compare JSON"
    >
      <span>Compare<span class="hidden sm:inline"> JSON</span></span>
    </UButton>
    <template #body>
      <input
        ref="fileInput"
        type="file"
        class="hidden"
        aria-label="Comparison JSON file"
        accept=".json,.jsonl,.txt,application/json,text/plain"
        @change="chooseFile(fileInput?.files ?? null)"
      />
      <div class="space-y-3 p-4" :class="{ 'pb-0': changes.length }">
        <div
          ref="resultsHeading"
          tabindex="-1"
          role="group"
          aria-label="Comparison order"
          class="grid items-center gap-2 rounded-md border border-default bg-muted p-3"
          :class="second ? 'sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto]' : ''"
        >
          <template v-for="(file, index) in files" :key="file.side">
            <UButton
              v-if="second && index === 1"
              color="neutral"
              variant="ghost"
              icon="i-lucide-arrow-left-right"
              aria-label="Swap before and after"
              title="Swap before and after"
              class="max-sm:col-start-2 max-sm:row-span-2 max-sm:row-start-1 max-sm:rotate-90"
              @click="reversed = !reversed"
            />
            <div v-if="file.name" class="flex min-w-0 items-center gap-2">
              <UIcon name="i-lucide-file-json" class="size-5 shrink-0 text-muted" />
              <div class="min-w-0">
                <p class="text-xs text-muted">{{ file.side }}</p>
                <p class="text-sm font-semibold wrap-anywhere">{{ file.name }}</p>
              </div>
            </div>
          </template>
          <div
            v-if="second"
            class="flex gap-1 max-sm:col-span-2 max-sm:justify-end max-sm:border-t max-sm:border-default max-sm:pt-2"
          >
            <UButton
              color="neutral"
              variant="outline"
              icon="i-lucide-file-up"
              :loading="loading"
              @click="fileInput?.click()"
              >Replace JSON</UButton
            >
            <UButton
              color="neutral"
              variant="ghost"
              icon="i-lucide-trash-2"
              aria-label="Clear comparison"
              title="Clear comparison"
              @click="clearComparison"
            />
          </div>
        </div>
        <AppNotice
          v-if="error"
          tone="error"
          title="Could not compare configurations"
          :description="error"
          class="wrap-anywhere"
        >
          <span v-if="second">The previous comparison is still shown.</span>
        </AppNotice>
        <template v-if="!second">
          <div
            class="flex flex-col items-center gap-2 rounded-lg border border-dashed px-3 py-6 text-center"
            :class="dragging ? 'border-primary bg-primary/10' : 'border-accented'"
            @dragover.prevent="dragging = true"
            @dragleave.prevent="dragging = false"
            @drop.prevent="chooseFile($event.dataTransfer?.files ?? null)"
          >
            <UIcon name="i-lucide-file-plus-2" class="size-7 text-muted" />
            <p class="font-semibold">Drop the second configuration here</p>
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
            <UButton class="mt-2" :disabled="!pasted.trim() || loading" @click="compare()"
              >Compare</UButton
            >
          </AppDisclosure>
        </template>
        <AppNotice
          v-if="second && partial.length"
          tone="warning"
          :title="`Incomplete configuration · ${partial.join(' and ')}`"
          description="Missing resources can appear as additions or removals."
        />
      </div>
      <FirewallComparisonResults
        v-if="second"
        :changes="changes"
        :groups="groups"
        :partial="partial.length > 0"
      />
    </template>
  </UModal>
</template>
