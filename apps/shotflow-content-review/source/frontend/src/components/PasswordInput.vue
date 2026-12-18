<script setup>
import { ref, useAttrs, watch } from 'vue'

defineOptions({ inheritAttrs: false })
const props = defineProps({
  value: { type: String, default: '' },
  label: { type: String, default: '密码' },
  disabled: { type: Boolean, default: false },
  resetKey: { type: [String, Number], default: '' },
})
const attrs = useAttrs()
const emit = defineEmits(['input'])
const visible = ref(false)
watch(() => props.value, value => { if (!value) visible.value = false })
watch(() => props.resetKey, () => { visible.value = false })
watch(() => props.disabled, disabled => { if (disabled) visible.value = false })
</script>

<template>
  <div class="password-control">
    <input v-bind="attrs" :value="value" :type="visible ? 'text' : 'password'" :disabled="disabled" @input="emit('input', $event)" />
    <button type="button" class="password-toggle" :aria-label="`${visible ? '隐藏' : '显示'}${label}`" :aria-pressed="visible" :aria-controls="attrs.id" :disabled="disabled" @click="visible = !visible">{{ visible ? '隐藏' : '显示' }}</button>
  </div>
</template>

<style scoped>
.password-control { position: relative; display: flex; flex: 1; min-width: 0; width: 100%; }
.password-control > input { padding-right: 60px; }
.password-toggle { position: absolute; top: 0; right: 0; display: inline-flex; align-items: center; justify-content: center; width: 52px; height: 32px; border: 0; border-radius: 0 4px 4px 0; padding: 0 8px; background: transparent; color: var(--color-secondary); font-size: 12px; line-height: 18px; }
.password-toggle:hover:not(:disabled) { color: var(--color-primary); }
.password-toggle:disabled { color: var(--color-placeholder); }
</style>
