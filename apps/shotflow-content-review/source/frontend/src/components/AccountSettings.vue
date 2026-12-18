<script setup>
import PasswordInput from './PasswordInput.vue'
defineProps({
  username: { type: String, default: '' },
  currentPassword: { type: String, default: '' },
  newPassword: { type: String, default: '' },
  confirmPassword: { type: String, default: '' },
  busy: { type: Boolean, default: false },
  validation: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['update:username', 'update:currentPassword', 'update:newPassword', 'update:confirmPassword', 'clear-validation', 'submit'])
function update(field, event) {
  emit(`update:${field}`, event.target.value)
  emit('clear-validation', field === 'username' ? 'accountUsername' : field)
  emit('clear-validation', 'accountChange')
}
</script>

<template>
  <section class="card account-card" aria-labelledby="account-title" :aria-busy="busy">
    <div class="section-heading"><h1 id="account-title" class="section-title">账号设置</h1></div>
    <form novalidate class="account-form" @submit.prevent="emit('submit')">
      <div class="field-row"><label for="account-username">账号名：</label><input id="account-username" name="username" :value="username" @input="update('username', $event)" :aria-invalid="Boolean(validation.accountUsername)" autocomplete="username" placeholder="留空则保持原账号名" minlength="3" maxlength="40" pattern="[a-zA-Z0-9_-]{3,40}" :disabled="busy" /></div>
      <div class="field-row"><label for="current-password">当前密码：</label><PasswordInput id="current-password" name="currentPassword" label="当前密码" :value="currentPassword" @input="update('currentPassword', $event)" :aria-invalid="Boolean(validation.currentPassword)" autocomplete="current-password" placeholder="请输入当前密码以确认身份" required :disabled="busy" /></div>
      <div class="field-row"><label for="account-password">新密码：</label><PasswordInput id="account-password" name="newPassword" label="新密码" :value="newPassword" @input="update('newPassword', $event)" :aria-invalid="Boolean(validation.newPassword)" autocomplete="new-password" placeholder="留空则保持原密码" :disabled="busy" /></div>
      <div class="field-row"><label for="confirm-password">确认新密码：</label><PasswordInput id="confirm-password" name="confirmPassword" label="确认新密码" :value="confirmPassword" @input="update('confirmPassword', $event)" :aria-invalid="Boolean(validation.confirmPassword)" autocomplete="new-password" placeholder="再次输入新密码" :disabled="busy" /></div>
      <p class="small muted">账号名和密码可以分别修改，保存成功后需要重新登录。</p>
      <div class="account-actions"><button class="primary" type="submit" :disabled="busy">{{ busy ? '正在保存…' : '保存修改' }}</button></div>
    </form>
  </section>
</template>
