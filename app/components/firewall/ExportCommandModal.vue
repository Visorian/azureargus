<script setup lang="ts">
import { useEventListener } from '@vueuse/core'

const {
  target,
  options,
  command,
  nameErrors,
  instruction,
  copied,
  copying,
  copyError,
  copyFeedback,
  copyCommand,
} = useFirewallExportCommand()
const open = ref(false)
onDeactivated(() => {
  open.value = false
})
const commandInput = useTemplateRef('commandInput')
const copyFailure = useTemplateRef<{ $el: HTMLElement }>('copyFailure')
watch(copyError, async (error) => {
  if (error !== null) {
    await nextTick()
    copyFailure.value?.$el.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  }
})
useEventListener('resize', () => commandInput.value?.autoResize())
function selectCommand() {
  commandInput.value?.textareaRef?.focus()
  commandInput.value?.textareaRef?.select()
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Export Azure Firewall configuration"
    description="The export includes all parent policies up to the root, rule collection groups and referenced IP groups."
    :ui="{ content: 'max-w-5xl' }"
  >
    <UButton icon="i-lucide-terminal" variant="outline" color="neutral" class="justify-center"
      >Get export command</UButton
    >
    <template #body>
      <div class="space-y-4">
        <p class="sr-only" role="status">{{ copyFeedback }}</p>
        <div class="grid gap-4 sm:grid-cols-2 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-[auto]">
          <UFormField name="export-target" label="Export by">
            <AppSegmentedControl
              id="export-target"
              v-model="target"
              label="Export by"
              :items="[
                { label: 'Firewall', value: 'firewall' },
                { label: 'Policy', value: 'policy' },
                { label: 'Both', value: 'both' },
              ]"
            />
          </UFormField>
          <UFormField
            v-if="target !== 'policy'"
            name="export-firewall"
            label="Firewall name"
            help="Uses the attached policy."
            :error="nameErrors.firewall"
          >
            <UInput
              id="export-firewall"
              v-model="options.firewallName"
              class="w-full min-w-0"
              placeholder="e.g. hub-firewall"
            />
          </UFormField>
          <UFormField
            v-if="target !== 'firewall'"
            name="export-policy"
            label="Policy name"
            help="A base policy includes its children."
            :error="nameErrors.policy"
          >
            <UInput
              id="export-policy"
              v-model="options.policyName"
              class="w-full min-w-0"
              placeholder="e.g. workload-policy"
            />
          </UFormField>
          <UFormField name="export-subscription" label="Subscription" help="Optional name or ID.">
            <UInput
              id="export-subscription"
              v-model="options.subscription"
              class="w-full min-w-0"
              placeholder="Current subscription"
            />
          </UFormField>
          <UFormField
            name="export-resource-group"
            label="Resource group"
            help="Optional. Limits name lookup."
          >
            <UInput
              id="export-resource-group"
              v-model="options.resourceGroup"
              class="w-full min-w-0"
              placeholder="All resource groups"
            />
          </UFormField>
        </div>
        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <UFormField
            name="export-environment"
            label="Cloud Shell environment"
            class="sm:col-span-2 lg:col-span-1"
          >
            <USelect
              id="export-environment"
              v-model="options.environment"
              :items="[
                { label: 'Azure CLI in Bash', value: 'bash-cli' },
                { label: 'Azure PowerShell', value: 'azure-powershell' },
                { label: 'Azure CLI in PowerShell', value: 'powershell-cli' },
              ]"
              class="w-full min-w-0"
            />
          </UFormField>
          <UFormField name="export-script" label="Script">
            <AppSegmentedControl
              id="export-script"
              v-model="options.script"
              label="Script"
              :items="[
                { label: 'Self-contained', value: 'inline' },
                { label: 'Download helper', value: 'download' },
              ]"
            />
          </UFormField>
          <UFormField name="export-output" label="Output">
            <AppSegmentedControl
              id="export-output"
              v-model="options.output"
              label="Output"
              :items="[
                { label: 'JSON file to upload', value: 'file' },
                { label: 'Text to paste', value: 'text' },
              ]"
            />
          </UFormField>
        </div>
        <div v-if="command !== ''" class="space-y-3">
          <p class="text-sm">
            Paste the entire script into
            <strong>{{ options.environment === 'bash-cli' ? 'Bash' : 'PowerShell' }}</strong>
            in Azure Cloud Shell.
            <template v-if="options.script === 'download'">
              This downloads and runs the Azure Argus export helper from GitHub.
            </template>
          </p>
          <AppNotice
            v-if="copyError"
            ref="copyFailure"
            tone="error"
            title="Copy the command manually"
            :description="copyError"
          >
            <template #actions
              ><UButton color="neutral" variant="outline" @click="selectCommand"
                >Select command</UButton
              ></template
            >
          </AppNotice>
          <UFormField name="export-command" label="Export command">
            <UTextarea
              id="export-command"
              ref="commandInput"
              :model-value="command"
              readonly
              autoresize
              :rows="3"
              wrap="soft"
              class="simulator-identifiers w-full min-w-0"
              :spellcheck="false"
            />
          </UFormField>
          <p class="text-sm text-muted">
            {{
              options.output === 'file'
                ? 'Download firewall-configuration.json from Cloud Shell, then upload it here. If that file already exists, the export stops. Rename or delete it before running the export again.'
                : 'When it finishes, copy the complete JSON output into Configuration text, then select Load configuration.'
            }}
          </p>
        </div>
        <p v-if="instruction" role="status" class="text-sm text-muted">{{ instruction }}</p>
      </div>
    </template>
    <template #footer="{ close }">
      <div class="export-modal-footer w-full items-center justify-between">
        <UButton color="neutral" variant="outline" @click="close">Close</UButton>
        <UButton
          class="export-copy-action"
          :aria-label="copied ? 'Copy command — Copied' : 'Copy command'"
          :icon="copying ? 'i-lucide-loader-circle' : copied ? 'i-lucide-check' : 'i-lucide-copy'"
          :aria-busy="copying"
          :aria-disabled="copying || command === ''"
          :disabled="command === ''"
          aria-live="polite"
          @click="copyCommand"
          >{{ copied ? 'Copied' : 'Copy command' }}</UButton
        >
      </div>
    </template>
  </UModal>
</template>
