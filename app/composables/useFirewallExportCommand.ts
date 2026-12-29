import type { ComputedRef, Ref } from 'vue'

import {
  createFirewallExportCommand,
  firewallExportNameError,
  firewallExportSourceError,
} from '~/utils/firewallExportCommand'
import type { FirewallExportCommandOptions } from '~/utils/firewallExportCommand'

type ExportTarget = 'firewall' | 'policy' | 'both'

interface FirewallExportCommandState {
  target: Ref<ExportTarget>
  options: FirewallExportCommandOptions
  command: ComputedRef<string>
  nameErrors: ComputedRef<{ firewall: string | undefined; policy: string | undefined }>
  instruction: ComputedRef<string | undefined>
  copied: Ref<boolean>
  copying: Ref<boolean>
  copyFeedback: Readonly<Ref<string>>
  copyError: Ref<string | null>
  copyCommand: () => Promise<void>
}

export function useFirewallExportCommand(): FirewallExportCommandState {
  const target = ref<ExportTarget>('firewall')
  const options = reactive<FirewallExportCommandOptions>({
    environment: 'bash-cli',
    script: 'inline',
    subscription: '',
    resourceGroup: '',
    firewallName: '',
    policyName: '',
    output: 'file',
  })
  const appConfig = useAppConfig()
  const command = computed(() => {
    const firewallName = target.value === 'policy' ? '' : options.firewallName.trim()
    const policyName = target.value === 'firewall' ? '' : options.policyName.trim()
    if (target.value === 'both' && (!firewallName || !policyName)) {
      return ''
    }
    return createFirewallExportCommand(
      { ...options, firewallName, policyName },
      appConfig.sourceRevision,
    )
  })
  const instruction = computed(() =>
    options.script === 'download' ? firewallExportSourceError(appConfig.sourceRevision) : undefined,
  )

  const nameErrors = computed(() => ({
    firewall: firewallExportNameError(options.firewallName),
    policy: firewallExportNameError(options.policyName),
  }))
  const clipboard = useClipboardFeedback()
  const copied = ref(false)
  const copying = ref(false)
  const copyError = ref<string | null>(null)
  watch(command, () => {
    copied.value = false
    copyError.value = null
  })
  async function copyCommand() {
    if (!command.value || copying.value) {
      return
    }
    const requestedCommand = command.value
    copied.value = false
    copying.value = true
    copyError.value = null
    const succeeded = await clipboard.copy(requestedCommand, {
      success: false,
      error: false,
    })
    copied.value = succeeded && command.value === requestedCommand
    if (!succeeded && command.value === requestedCommand) {
      copyError.value = 'Clipboard access is unavailable. Select the command and copy it manually.'
    }
    copying.value = false
  }
  return {
    target,
    options,
    command,
    nameErrors,
    instruction,
    copied,
    copying,
    copyError,
    copyFeedback: clipboard.announcement,
    copyCommand,
  }
}
