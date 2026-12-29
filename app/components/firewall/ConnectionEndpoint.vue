<script setup lang="ts">
import type { GroupOption } from '~/utils/simulatorGroups'
import { matchesIpGroupAddress } from '~/utils/simulatorInspection'

const ip = defineModel<string>({ required: true })
const group = defineModel<string>('group', { required: true })
const props = defineProps<{
  side: 'source' | 'destination'
  groups: GroupOption[]
  error?: string
}>()
defineEmits<{ blur: [] }>()
const open = ref(false)
const query = ref('')
const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  if (!term) {
    return props.groups
  }
  return props.groups.filter(
    (item) =>
      item.label.toLowerCase().includes(term) ||
      item.value.toLowerCase().includes(term) ||
      item.addresses.some((address) => matchesIpGroupAddress(address, term)),
  )
})
const searchInput = computed(() => ({
  placeholder: 'Search groups or addresses',
  'aria-label': `Search ${props.side} IP groups`,
}))
const selecting = computed(() => Boolean(group.value) || open.value)
const name = computed(() => (props.side === 'source' ? 'Source' : 'Destination'))
const toggle = useTemplateRef<HTMLButtonElement>('toggle')
const field = useTemplateRef<{ inputRef: HTMLInputElement }>('field')
async function switchInput() {
  if (selecting.value) {
    group.value = ''
    open.value = false
    await nextTick()
    field.value?.inputRef.focus()
  } else {
    open.value = true
  }
}
watch(open, async (value) => {
  if (!value) {
    query.value = ''
  }
  if (!value && !group.value) {
    await nextTick()
    toggle.value?.focus({ preventScroll: true })
  }
})
onDeactivated(() => {
  open.value = false
})
</script>
<template>
  <UFormField
    :label="`${name} ${selecting ? 'IP group' : 'IPv4 address'}`"
    :name="`${side}Ip`"
    :error="error"
    class="col-span-2 min-w-0 sm:col-span-3"
    required
  >
    <template v-if="groups.length" #hint>
      <button
        ref="toggle"
        type="button"
        :aria-label="`Use ${side} ${selecting ? 'IPv4 address' : 'IP group'}`"
        class="flex min-h-5 cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline max-lg:min-h-7"
        @click="switchInput"
      >
        <UIcon :name="selecting ? 'i-lucide-waypoints' : 'i-lucide-boxes'" class="size-3.5" />
        {{ selecting ? 'IPv4' : 'IP group' }}
      </button>
    </template>
    <USelectMenu
      v-if="selecting"
      :id="`simulator-${side}-group`"
      v-model:open="open"
      v-model="group"
      v-model:search-term="query"
      :items="visible"
      value-key="value"
      icon="i-lucide-boxes"
      placeholder="Select IP group"
      :search-input="searchInput"
      ignore-filter
      class="w-full"
      :ui="{
        content: 'min-w-64 max-w-[calc(100vw-2rem)] data-[state=closed]:animate-none',
        itemLabel: 'whitespace-normal wrap-anywhere',
        itemDescription: 'whitespace-normal wrap-anywhere font-mono text-xs',
        value: 'text-left',
      }"
      required
    />
    <UInput
      v-else
      :id="`simulator-${side}-ip`"
      ref="field"
      v-model.trim="ip"
      required
      :placeholder="side === 'source' ? 'e.g. 10.20.0.10' : 'IPv4 or IPv4:port'"
      :spellcheck="false"
      autocapitalize="off"
      autocomplete="off"
      class="simulator-identifiers w-full"
      @blur="$emit('blur')"
    />
  </UFormField>
</template>
