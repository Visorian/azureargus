<script setup lang="ts">
// Both Logs and the simulator use the same in-memory Azure session across route changes.
const temporaryAzure = useTemporaryLogAnalyticsAuth()
onScopeDispose(() => {
  void temporaryAzure.disconnect()
})
</script>

<template>
  <UApp :toaster="{ position: 'bottom-right' }">
    <NuxtLayout>
      <NuxtPage :keepalive="{ include: 'FirewallSimulatorPage' }" />
    </NuxtLayout>
  </UApp>
</template>
