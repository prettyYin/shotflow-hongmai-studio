<script setup>
import AppIcon from './AppIcon.vue'
import PasswordInput from './PasswordInput.vue'

defineProps({
  mode: { type: String, default: 'login' },
  busy: { type: Boolean, default: false },
  username: { type: String, default: '' },
  password: { type: String, default: '' },
  validation: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['update:username', 'update:password', 'clear-validation', 'switch-mode', 'submit'])
function update(field, event) {
  emit(`update:${field}`, event.target.value)
  emit('clear-validation', field)
}
</script>

<template>
  <div class="auth-layout">
    <section class="card auth-card" :aria-label="mode === 'login' ? '账号登录' : '注册账号'" :aria-busy="busy">
      <div class="auth-tabs" role="group" aria-label="选择登录或注册">
        <button type="button" :class="{ selected: mode === 'login' }" :aria-pressed="mode === 'login'" :disabled="busy" @click="emit('switch-mode', 'login')">账号登录</button>
        <button type="button" :class="{ selected: mode === 'register' }" :aria-pressed="mode === 'register'" :disabled="busy" @click="emit('switch-mode', 'register')">注册账号</button>
      </div>
      <form novalidate class="auth-form" @submit.prevent="emit('submit')">
        <div class="field-row">
          <label for="username">用户名：</label>
          <input id="username" :aria-invalid="Boolean(validation.username)" :value="username" @input="update('username', $event)" name="username" autocomplete="username" required minlength="3" maxlength="40" pattern="[a-zA-Z0-9_-]{3,40}" placeholder="3–40 位字母、数字、_ 或 -" :disabled="busy" />
        </div>
        <div class="field-row">
          <label for="password">密码：</label>
          <PasswordInput id="password" :aria-invalid="Boolean(validation.password)" :value="password" @input="update('password', $event)" name="password" :reset-key="mode" :autocomplete="mode === 'login' ? 'current-password' : 'new-password'" required placeholder="请输入密码" :disabled="busy" />
        </div>
        <div class="auth-actions"><button class="primary large" type="submit" :disabled="busy">{{ busy ? '正在处理…' : mode === 'login' ? '进入工作台' : '注册账号' }}<AppIcon name="arrow" :size="16" /></button></div>
      </form>
    </section>
  </div>
</template>
