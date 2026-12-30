<script setup lang="ts">
import { parseFirewallSnapshot } from '#shared/utils/firewallAnalyzer'
import type { ComparisonPair, ComparisonSource } from '~/utils/firewallComparison'

const props = defineProps<{ active?: ComparisonSource; pair?: ComparisonPair }>()
const emit = defineEmits<{ apply: [pair: ComparisonPair] }>()
const open = ref(false)
const inputs = useTemplateRef<HTMLInputElement[]>('inputs')
function choose(side: Side) {
  inputs.value?.find((input) => input.name === side)?.click()
}
const sides = ['left', 'right'] as const
const labels = { left: 'Left', right: 'Right' }
type Side = keyof ComparisonPair
const files = shallowReactive<Partial<ComparisonPair>>({})
const pasted = reactive({ left: '', right: '' })
const paste = ref<Side>()
const dragging = ref<Side>()
const loading = reactive({ left: false, right: false })
const errors = reactive({ left: '', right: '' })
const generation = { left: 0, right: 0 }
const busy = computed(() => loading.left || loading.right)

function setFile(side: Side, file?: ComparisonSource, error = '') {
  generation[side] += 1
  files[side] = file
  errors[side] = error
  loading[side] = false
  pasted[side] = ''
  if (paste.value === side) {
    paste.value = undefined
  }
}
watch(open, (shown) => {
  dragging.value = undefined
  setFile('left', shown ? (props.pair?.left ?? props.active) : undefined)
  setFile('right', shown ? props.pair?.right : undefined)
})
onDeactivated(() => {
  open.value = false
})

function swap() {
  const left = files.left
  const leftError = errors.left
  setFile('left', files.right, errors.right)
  setFile('right', left, leftError)
}
async function read(side: Side, selection?: FileList | null) {
  dragging.value = undefined
  if (selection && selection.length === 0) {
    return
  }
  const request = ++generation[side]
  loading[side] = true
  errors[side] = ''
  try {
    if (selection && selection.length > 1) {
      throw new Error('Choose a single configuration file.')
    }
    const file = selection?.[0]
    const input = file ? await file.text() : pasted[side]
    if (request !== generation[side]) {
      return
    }
    const snapshot = parseFirewallSnapshot(input)
    const name = file?.name ?? 'Pasted JSON'
    const other = files[side === 'left' ? 'right' : 'left']
    setFile(side, { snapshot, name: other?.name === name ? `${name} (2)` : name })
  } catch (error: unknown) {
    if (request === generation[side]) {
      errors[side] = error instanceof Error ? error.message : 'Could not read the file.'
    }
  } finally {
    if (request === generation[side]) {
      loading[side] = false
    }
  }
}
function select(side: Side, event: Event) {
  const input = event.target
  if (input instanceof HTMLInputElement) {
    void read(side, input.files)
    input.value = ''
  }
}
function apply() {
  if (!files.left || !files.right || busy.value || errors.left || errors.right) {
    return
  }
  emit('apply', { left: files.left, right: files.right })
  open.value = false
}
</script>
<template>
  <UModal
    v-model:open="open"
    title="Compare configurations"
    description="Left to right · JSON stays in this browser"
    :ui="{ content: 'max-w-3xl', footer: 'justify-end gap-2' }"
  >
    <UButton
      color="neutral"
      variant="outline"
      icon="i-lucide-git-compare-arrows"
      :aria-label="pair ? 'Edit comparison' : 'Compare configurations'"
      class="justify-center"
    >
      <span v-if="pair">Edit comparison</span>
      <span v-else>Compare<span class="hidden md:inline"> configurations</span></span>
    </UButton>
    <template #body>
      <div class="grid items-stretch gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        <template v-for="side in sides" :key="side">
          <UButton
            v-if="side === 'right'"
            icon="i-lucide-arrow-left-right"
            variant="outline"
            color="neutral"
            class="place-self-center max-sm:rotate-90"
            title="Swap left and right"
            aria-label="Swap left and right"
            :disabled="busy || Boolean(paste) || (!files.left && !files.right)"
            @click="swap"
          />
          <section
            class="flex min-w-0 flex-col gap-3 rounded-lg border p-3"
            :aria-label="`${labels[side]} configuration`"
            :class="[
              dragging === side ? 'border-primary bg-primary/5' : 'border-default',
              files[side] ? 'bg-muted' : 'border-dashed',
            ]"
            @dragover.prevent="dragging = side"
            @dragleave.prevent="dragging = undefined"
            @drop.prevent="read(side, $event.dataTransfer?.files)"
          >
            <div class="flex items-center justify-between gap-2">
              <h3 class="text-sm font-semibold">
                {{ labels[side] }}
                <span class="font-normal text-muted"
                  >· {{ side === 'left' ? 'Before' : 'After' }}</span
                >
              </h3>
              <UButton
                v-if="files[side]"
                icon="i-lucide-trash-2"
                size="sm"
                variant="ghost"
                color="neutral"
                :aria-label="`Discard ${side} configuration`"
                :title="`Discard ${side} configuration`"
                @click="setFile(side)"
              />
            </div>
            <div v-if="paste === side" class="space-y-2">
              <UTextarea
                v-model="pasted[side]"
                :aria-label="`${labels[side]} JSON text`"
                class="w-full font-mono"
                :rows="4"
                :spellcheck="false"
                placeholder="Paste JSON"
              />
              <div class="flex gap-2">
                <UButton size="sm" :disabled="!pasted[side].trim()" @click="read(side)"
                  >Use JSON</UButton
                >
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  @click="setFile(side, files[side])"
                  >Cancel paste</UButton
                >
              </div>
            </div>
            <template v-else>
              <div v-if="files[side]" class="flex flex-1 items-center gap-2 wrap-anywhere">
                <UIcon name="i-lucide-file-json" class="size-6 shrink-0 text-muted" />
                <div class="min-w-0">
                  <p class="text-sm font-semibold">{{ files[side].name }}</p>
                  <p class="text-xs text-muted">
                    <template v-if="files[side].snapshot === active?.snapshot">Active · </template>
                    {{ files[side].snapshot.policies.length }}
                    {{ files[side].snapshot.policies.length === 1 ? 'policy' : 'policies' }} ·
                    {{ files[side].snapshot.ipGroups.length }} IP groups
                  </p>
                </div>
              </div>
              <div
                v-else
                class="flex flex-1 items-center justify-center gap-2 py-2 text-sm text-muted"
              >
                <UIcon name="i-lucide-file-plus-2" class="size-5" />Drop a JSON file
              </div>
              <div class="flex flex-wrap items-center gap-1">
                <UButton
                  :color="files[side] ? 'neutral' : 'primary'"
                  :variant="files[side] ? 'outline' : 'solid'"
                  size="sm"
                  icon="i-lucide-upload"
                  :loading="loading[side]"
                  @click="choose(side)"
                >
                  {{ files[side] ? 'Replace file' : 'Choose file' }}
                </UButton>
                <input
                  ref="inputs"
                  :name="side"
                  type="file"
                  class="hidden"
                  :aria-label="`${labels[side]} JSON file`"
                  accept=".json,.jsonl,.txt,application/json,text/plain"
                  @change="select(side, $event)"
                />
                <UButton
                  size="sm"
                  color="neutral"
                  variant="ghost"
                  icon="i-lucide-clipboard"
                  @click="paste = side"
                  >Paste JSON</UButton
                >
                <UButton
                  v-if="
                    !files[side] &&
                    active &&
                    active.snapshot !== files.left?.snapshot &&
                    active.snapshot !== files.right?.snapshot
                  "
                  size="sm"
                  variant="link"
                  @click="setFile(side, active)"
                  >Use active configuration</UButton
                >
              </div>
            </template>
            <div v-if="errors[side]" role="alert" class="text-sm wrap-anywhere text-error">
              {{ errors[side] }}
              <UButton
                v-if="files[side]"
                size="sm"
                variant="link"
                @click="setFile(side, files[side])"
                >Keep current file</UButton
              >
            </div>
          </section>
        </template>
      </div>
    </template>
    <template #footer>
      <UButton color="neutral" variant="ghost" @click="open = false">Cancel</UButton>
      <UButton
        icon="i-lucide-git-compare-arrows"
        :disabled="
          !files.left || !files.right || busy || Boolean(paste || errors.left || errors.right)
        "
        @click="apply"
        >{{ pair ? 'Apply changes' : 'Compare' }}</UButton
      >
    </template>
  </UModal>
</template>
