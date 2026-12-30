<script setup lang="ts">
// Both Logs and the analyzer use the same in-memory Azure session across route changes.
const temporaryAzure = useTemporaryLogAnalyticsAuth()
const { capabilities } = useDeploymentCapabilities()
const cachedPages = computed(() =>
  capabilities.value?.mode === 'managed'
    ? ['FirewallAnalyzerPage', 'LogsPage']
    : ['FirewallAnalyzerPage'],
)
onScopeDispose(() => {
  void temporaryAzure.disconnect()
})
</script>

<template>
  <UApp :toaster="{ position: 'bottom-right' }">
    <NuxtLayout>
      <NuxtPage :keepalive="{ include: cachedPages }" />
    </NuxtLayout>
  </UApp>
</template>
