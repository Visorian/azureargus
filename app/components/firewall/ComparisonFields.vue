<script setup lang="ts">
import type { AnalyzerIpGroup } from '#shared/types/firewallAnalyzer'
import { firewallResourceKey } from '#shared/utils/firewallAnalyzer'
import { resourceName } from '~/utils/analyzerPresentation'
import type { ConfigurationChange } from '~/utils/firewallComparison'

const props = defineProps<{
  change: ConfigurationChange
  groups: Record<'before' | 'after', AnalyzerIpGroup[]>
}>()
function groupPart(id: string, side: 'before' | 'after') {
  const match = props.groups[side].find(
    (group) => firewallResourceKey(group.id) === firewallResourceKey(id),
  )
  return { label: resourceName(id), values: match?.addresses ?? [], groupId: id, missing: !match }
}
</script>
<template>
  <div class="min-w-0 wrap-anywhere">
    <table
      v-if="change.fields.length"
      class="w-full table-fixed text-left text-xs max-sm:block sm:text-sm"
    >
      <caption class="sr-only">
        {{ change.name }}
        · differing values
      </caption>
      <thead class="text-xs text-muted max-sm:sr-only">
        <tr>
          <th scope="col" class="w-1/4 p-2">Field</th>
          <th scope="col" class="p-2">Left</th>
          <th scope="col" class="p-2">Right</th>
        </tr>
      </thead>
      <tbody
        v-for="(field, index) in change.fields"
        :key="index"
        class="border-y border-default max-sm:block"
      >
        <tr class="align-top max-sm:grid min-[25rem]:max-sm:grid-cols-2">
          <th scope="row" class="p-2 font-medium text-default min-[25rem]:max-sm:col-span-2">
            {{ field.label }}
          </th>
          <td
            v-for="side in ['before', 'after'] as const"
            :key="side"
            :class="{
              'bg-error/5': !field.order && side === 'before',
              'bg-success/5': !field.order && side === 'after',
            }"
            class="min-w-0 p-2 font-mono text-xs leading-5 text-default"
          >
            <span
              aria-hidden="true"
              class="block font-sans font-medium text-muted capitalize sm:hidden"
              >{{ side === 'before' ? 'Left' : 'Right' }}</span
            >
            <div v-for="(value, i) in field[side]" :key="i" class="flex gap-1.5">
              <span
                v-if="!field.order"
                aria-hidden="true"
                :class="side === 'before' ? 'text-error' : 'text-success'"
                >{{ side === 'before' ? '−' : '+' }}</span
              >
              <FirewallAddressLink v-if="field.ipGroups" :parts="[groupPart(value, side)]">
                <span class="min-w-0 wrap-anywhere">{{ resourceName(value) }}</span>
              </FirewallAddressLink>
              <span v-else class="min-w-0 whitespace-pre-wrap">{{ value }}</span>
            </div>
            <span v-if="!field[side].length" class="font-sans text-muted">
              <template v-if="field.common?.length">{{
                side === 'before' ? 'None removed' : 'None added'
              }}</template>
              <template v-else>—</template>
            </span>
          </td>
        </tr>
        <tr v-if="field.common?.length" class="max-sm:block">
          <td colspan="3" class="px-2 max-sm:block">
            <AppDisclosure class="compact-disclosure" :title="`${field.common.length} unchanged`">
              <ul class="grid gap-x-3 gap-y-1 font-mono text-xs sm:grid-cols-2">
                <li
                  v-for="value in field.common"
                  :key="value"
                  :title="field.ipGroups ? value : undefined"
                >
                  {{ field.ipGroups ? resourceName(value) : value }}
                </li>
              </ul>
            </AppDisclosure>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
