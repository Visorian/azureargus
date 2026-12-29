<script setup lang="ts">
const open = ref(false)
onDeactivated(() => {
  open.value = false
})
</script>
<template>
  <UPopover
    v-model:open="open"
    :content="{ align: 'end' }"
    :ui="{
      content:
        'max-h-(--reka-popover-content-available-height) w-104 max-w-[calc(100vw-2rem)] overflow-y-auto p-4 text-sm data-[state=closed]:animate-none',
    }"
  >
    <UButton
      aria-label="How processing works"
      icon="i-lucide-circle-help"
      variant="ghost"
      color="neutral"
    />
    <template #content>
      <h3 class="font-semibold">How processing works</h3>
      <p class="mt-2 font-medium">DNAT → Network → Application</p>
      <dl class="mt-3 space-y-3">
        <div>
          <dt class="font-medium">First match wins</dt>
          <dd class="text-muted">
            Parent policy → group priority → collection priority → rule order. Lowest numbers first.
            The simulator excludes parent DNAT rules.
          </dd>
        </div>
        <div>
          <dt class="font-medium">Configuration checks</dt>
          <dd class="text-muted">
            Broad access checks use known values. Overlap and DNAT checks combine one range at a
            time. Unresolved targets can only be compared by name.
          </dd>
        </div>
        <div>
          <dt class="font-medium">Offline simulation</dt>
          <dd class="text-muted">
            New connections only. Routing, live DNS, threat intelligence, TLS inspection and IDPS
            can change the outcome.
          </dd>
        </div>
      </dl>
      <div
        class="mt-3 flex flex-wrap gap-x-4 gap-y-2 border-t border-default pt-3 text-primary underline"
      >
        <a
          href="https://learn.microsoft.com/en-us/azure/firewall/rule-processing"
          target="_blank"
          rel="noopener noreferrer"
          >Rule processing</a
        >
        <a
          href="https://learn.microsoft.com/en-us/azure/firewall-manager/policy-overview"
          target="_blank"
          rel="noopener noreferrer"
          >Policy inheritance</a
        >
        <a
          href="https://learn.microsoft.com/en-us/azure/firewall/ip-groups"
          target="_blank"
          rel="noopener noreferrer"
          >IP groups</a
        >
      </div>
    </template>
  </UPopover>
</template>
