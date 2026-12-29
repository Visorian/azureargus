<script setup lang="ts">
import type { FirewallSnapshot, SimulatorTraffic } from '#shared/types/firewallSimulator'

defineProps<{ hasConfiguration?: boolean }>()
const emit = defineEmits<{
  load: [snapshot: FirewallSnapshot, label: string, exampleTraffic?: SimulatorTraffic]
}>()
const {
  mode,
  text,
  resourceIds,
  tenantId,
  loading,
  username,
  auth,
  liveAvailable,
  sourceError,
  pasteError,
  uploadError,
  canRead,
  cancelLoad,
  importText,
  importFiles,
  loadExample,
  disconnectAzure,
  connectAzure,
  loadAzure,
} = useSimulatorSource((...args) => emit('load', ...args))
const configurationInput = useTemplateRef('configurationInput')
async function loadText() {
  importText()
  if (pasteError.value) {
    await nextTick()
    configurationInput.value?.textareaRef?.focus()
  }
}
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const dragging = ref(false)
async function dropFiles(event: DragEvent) {
  dragging.value = false
  if (!loading.value && event.dataTransfer?.files.length) {
    await importFiles([...event.dataTransfer.files])
  }
}
const uploadButton = useTemplateRef<{ $el: HTMLButtonElement }>('uploadButton')
const readButton = useTemplateRef<{ $el: HTMLButtonElement }>('readButton')
const connectButton = useTemplateRef<{ $el: HTMLButtonElement }>('connectButton')
const inputModes = [
  { value: 'import', label: 'Paste or upload' },
  { value: 'azure', label: 'Live Azure' },
] as const

async function focusImport(): Promise<void> {
  cancelLoad()
  mode.value = 'import'
  await nextTick()
  uploadButton.value?.$el.focus()
}
async function handleFiles(event: Event) {
  const input = event.target
  if (!(input instanceof HTMLInputElement)) {
    return
  }
  await importFiles([...(input.files ?? [])])
  input.value = ''
}
async function cancelRead() {
  cancelLoad()
  await nextTick()
  readButton.value?.$el.focus()
}
async function disconnect() {
  await disconnectAzure()
  await nextTick()
  connectButton.value?.$el.focus()
}

defineExpose({ focusImport })
</script>

<template>
  <div class="touch-fields min-w-0 space-y-5">
    <div class="flex flex-wrap items-center gap-3">
      <AppSegmentedControl v-model="mode" :items="inputModes" label="Configuration input" />
      <UButton variant="outline" color="neutral" icon="i-lucide-flask-conical" @click="loadExample"
        >Use example</UButton
      >
    </div>
    <div v-if="mode === 'import'" class="grid min-w-0 gap-5 md:grid-cols-2">
      <div class="min-w-0 space-y-3">
        <div
          class="flex min-h-44 flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-4 text-center"
          :class="dragging ? 'border-primary bg-primary/10' : 'border-accented bg-muted'"
          @dragover.prevent="dragging = true"
          @dragleave="dragging = false"
          @drop.prevent="dropFiles"
        >
          <UIcon name="i-lucide-files" class="size-7 text-muted" />
          <p class="font-medium">Drop configuration files here</p>
          <p class="mb-1 text-xs text-muted">JSON, JSONL or text · Cleared on reload</p>
          <UButton
            ref="uploadButton"
            :icon="loading ? 'i-lucide-loader-circle' : 'i-lucide-upload'"
            :color="hasConfiguration ? 'neutral' : 'primary'"
            :variant="hasConfiguration ? 'outline' : 'solid'"
            class="justify-center"
            data-upload-configuration
            :aria-busy="loading"
            :aria-disabled="loading"
            @click="!loading && fileInput?.click()"
            >Upload JSON files</UButton
          >
          <input
            ref="fileInput"
            type="file"
            accept=".json,.jsonl,.txt,application/json,text/plain"
            multiple
            aria-label="Upload JSON files"
            class="hidden"
            :disabled="loading"
            @change="handleFiles"
          />
        </div>
        <AppNotice
          v-if="uploadError"
          tone="error"
          title="Could not read configuration files"
          :description="uploadError"
          class="wrap-anywhere"
        >
          <span v-if="hasConfiguration">The previous configuration is still active.</span>
        </AppNotice>
        <div class="flex flex-wrap items-center gap-2 text-sm text-muted">
          <FirewallExportCommandModal />
        </div>
      </div>
      <div class="min-w-0 space-y-3">
        <UFormField
          label="Configuration text"
          name="firewall-configuration"
          :error="
            pasteError && hasConfiguration
              ? `${pasteError} The previous configuration is still active.`
              : pasteError || undefined
          "
        >
          <UTextarea
            id="firewall-configuration"
            ref="configurationInput"
            v-model="text"
            class="simulator-identifiers w-full min-w-0"
            :rows="6"
            placeholder="Paste the JSON from Cloud Shell or an Azure REST response"
            :spellcheck="false"
            :disabled="loading"
          />
        </UFormField>
        <UButton
          color="neutral"
          variant="outline"
          :disabled="!text.trim() || loading"
          @click="loadText"
          >Load configuration</UButton
        >
      </div>
      <AppDisclosure title="What should the export contain?" class="md:col-span-2">
        <p class="mt-1 max-w-3xl">
          Include each policy, its rule collection groups, and the referenced IP groups. A policy
          response alone contains references, not the rules. Include the base policy and each child
          you want to compare. You can combine separate JSON responses or use a
          <code>resources</code> array. ARM templates must contain resolved values.
        </p>
      </AppDisclosure>
    </div>
    <div v-else class="min-w-0 space-y-4">
      <p class="max-w-3xl text-sm text-muted">
        Read-only · Includes parent policies, rule collections and IP groups
      </p>
      <div v-if="liveAvailable" class="flex flex-wrap items-center gap-3">
        <UButton
          ref="connectButton"
          :icon="auth.status.value === 'connecting' ? 'i-lucide-loader-circle' : 'i-lucide-log-in'"
          :color="!hasConfiguration && !auth.connected.value ? 'primary' : 'neutral'"
          :variant="!hasConfiguration && !auth.connected.value ? 'solid' : 'outline'"
          :aria-disabled="auth.status.value === 'connecting'"
          :aria-busy="auth.status.value === 'connecting'"
          @click="connectAzure"
          >{{ auth.connected.value ? 'Switch Azure account' : 'Connect to Azure' }}</UButton
        >
        <span v-if="auth.connected.value" class="min-w-0 text-sm break-all text-muted">{{
          username
        }}</span>
        <UButton v-if="auth.connected.value" variant="ghost" color="neutral" @click="disconnect"
          >Disconnect</UButton
        >
      </div>
      <div v-if="!liveAvailable" class="space-y-3 rounded-md border border-default p-4">
        <p class="font-medium">Azure browser sign-in is not configured for this deployment.</p>
        <div class="grid gap-2 sm:flex sm:flex-wrap">
          <FirewallExportCommandModal />
          <UButton color="neutral" variant="ghost" @click="focusImport"
            >Import configuration</UButton
          >
        </div>
      </div>
      <template v-else>
        <UFormField label="Tenant ID" name="firewall-tenant">
          <UInput
            id="firewall-tenant"
            v-model="tenantId"
            class="simulator-identifiers w-full max-w-lg"
            placeholder="Tenant containing the policies"
          />
        </UFormField>
        <UFormField
          label="Policy or firewall resource IDs"
          name="firewall-resource-ids"
          help="One resource ID per line"
        >
          <UTextarea
            id="firewall-resource-ids"
            v-model="resourceIds"
            class="simulator-identifiers w-full min-w-0"
            :rows="3"
            placeholder="/subscriptions/…/resourceGroups/…/providers/Microsoft.Network/firewallPolicies/…"
            :spellcheck="false"
          />
        </UFormField>
        <div class="flex flex-wrap gap-2">
          <UButton
            ref="readButton"
            :icon="loading ? 'i-lucide-loader-circle' : 'i-lucide-download'"
            :color="!hasConfiguration && canRead ? 'primary' : 'neutral'"
            :variant="!hasConfiguration && canRead ? 'solid' : 'outline'"
            :disabled="!canRead && !loading"
            :aria-disabled="loading || !canRead"
            :aria-busy="loading"
            @click="loadAzure"
            >Read Azure configuration</UButton
          >
          <UButton v-if="loading" color="neutral" variant="outline" @click="cancelRead"
            >Cancel</UButton
          >
        </div>
        <p v-if="loading" role="status" class="text-sm text-muted">
          Reading policies, rule collections and IP groups…
        </p>
        <p class="max-w-3xl text-xs text-muted">
          Read access required across all referenced subscriptions.
        </p>
      </template>
    </div>
    <AppNotice
      v-if="mode === 'azure' && sourceError"
      tone="error"
      title="Azure request failed"
      :description="sourceError"
      class="[overflow-wrap:anywhere]"
      role="alert"
    />
  </div>
</template>
