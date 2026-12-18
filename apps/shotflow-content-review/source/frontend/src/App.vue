<script setup>
import { computed, onMounted, ref } from 'vue'
import { api, setUnauthorizedHandler } from './api'
import AppShell from './components/AppShell.vue'
import AppIcon from './components/AppIcon.vue'
import AuthForm from './components/AuthForm.vue'
import AccountSettings from './components/AccountSettings.vue'
import PasswordInput from './components/PasswordInput.vue'
import { validateAccountChange } from './account-settings'
import { formatAuditTime } from './audit-time'
import PrecheckWorkbench from './components/PrecheckWorkbench.vue'
import VideoWorkbench from './components/VideoWorkbench.vue'

const user = ref(null)
const loading = ref(true)
const busy = ref(false)
const mode = ref('login')
const page = ref('tools')
const username = ref('')
const password = ref('')
const error = ref('')
const notice = ref('')
const validation = ref({})
const text = ref('')
const result = ref('')
const logs = ref([])
const users = ref([])
const newUsername = ref('')
const newPassword = ref('')
const accountUsername = ref('')
const currentPassword = ref('')
const accountPassword = ref('')
const confirmPassword = ref('')
const isAdmin = computed(() => user.value?.role === 'ADMIN')
const currentPage = computed(() => user.value ? page.value : mode.value)

const eventLabels = {
  LOGIN: '账号登录', LOGOUT: '退出登录', REGISTER: '注册账号',
  CREATE_MEMBER: '创建成员', EXAMPLE_RUN: '运行文本工具',
  ADMIN_BOOTSTRAP: '初始化管理员', LOGIN_RATE_LIMIT: '登录频率限制',
  ACCOUNT_UPDATE: '修改账号信息',
}

function validateCredentials(name, secret) {
  const fields = {}
  if (!/^[a-zA-Z0-9_-]{3,40}$/.test(name)) fields.username = '账号需为 3–40 位字母、数字、下划线或短横线。'
  if (!secret) fields.password = '请输入密码。'
  return fields
}

function clearAccountFields() {
  accountUsername.value = ''
  currentPassword.value = ''
  accountPassword.value = ''
  confirmPassword.value = ''
}

function clearPrivateState() {
  clearAccountFields()
  user.value = null
  password.value = ''
  text.value = ''
  result.value = ''
  logs.value = []
  users.value = []
  newUsername.value = ''
  newPassword.value = ''
  notice.value = ''
  validation.value = {}
  mode.value = 'login'
  page.value = 'tools'
}

setUnauthorizedHandler(clearPrivateState)

function switchMode(next) {
  mode.value = next
  password.value = ''
  error.value = ''
  notice.value = ''
  validation.value = {}
}

async function navigate(next) {
  if (busy.value || loading.value) return
  error.value = ''
  notice.value = ''
  if (!user.value) {
    switchMode(next === 'register' ? 'register' : 'login')
    return
  }
  if (user.value.mustChangePassword && next !== 'account') {
    page.value = 'account'
    notice.value = '首次登录需要先修改初始密码，保存后重新登录即可继续使用。'
    accountUsername.value = user.value.username
    return
  }
  if (!['tools', 'video', 'account', 'users', 'logs', 'rules'].includes(next) || (['users', 'logs', 'rules'].includes(next) && !isAdmin.value)) return
  validation.value = {}
  if (page.value !== next) {
    newPassword.value = ''
    clearAccountFields()
    if (next === 'account') accountUsername.value = user.value.username
  }
  page.value = next
  if (next === 'users' || next === 'logs') await refreshAdmin()
}

async function authenticate() {
  if (busy.value) return
  error.value = ''
  notice.value = ''
  validation.value = validateCredentials(username.value, password.value)
  if (Object.keys(validation.value).length) {
    error.value = Object.values(validation.value)[0]
    return
  }
  busy.value = true
  try {
    if (mode.value === 'register') {
      await api('/api/auth/register', {
        method: 'POST', data: { username: username.value, password: password.value },
      })
      password.value = ''
      mode.value = 'login'
      notice.value = '注册成功，请使用新账号登录。'
    } else {
      await api('/api/auth/login', {
        method: 'POST', form: true,
        data: { username: username.value, password: password.value },
      })
      password.value = ''
      user.value = await api('/api/auth/me')
      page.value = user.value.mustChangePassword ? 'account' : 'tools'
      if (user.value.mustChangePassword) {
        accountUsername.value = user.value.username
        notice.value = '首次登录需要先修改初始密码，保存后重新登录即可继续使用。'
      }
    }
  } catch (failure) {
    password.value = ''
    error.value = failure.message
  } finally {
    busy.value = false
  }
}

async function logout() {
  busy.value = true
  error.value = ''
  try {
    await api('/api/auth/logout', { method: 'POST' })
    clearPrivateState()
  } catch (failure) {
    error.value = `${failure.message} 若退出未完成，请关闭浏览器并联系管理员。`
  } finally {
    busy.value = false
  }
}

async function runExample() {
  if (busy.value) return
  validation.value = {}
  if (!text.value.trim() || text.value.length > 1000) {
    validation.value.text = '请输入 1–1000 个字符的非空文本。'
    error.value = validation.value.text
    return
  }
  busy.value = true
  error.value = ''
  result.value = ''
  try {
    const response = await api('/api/tools/example', { method: 'POST', data: { text: text.value } })
    if (user.value) result.value = response.result
  } catch (failure) {
    error.value = failure.message
  } finally {
    busy.value = false
  }
}

async function refreshAdmin() {
  busy.value = true
  error.value = ''
  try {
    const target = page.value
    const data = await api(target === 'logs' ? '/api/admin/logs' : '/api/admin/users')
    if (isAdmin.value && page.value === target) {
      if (target === 'logs') logs.value = data
      else users.value = data
    }
  } catch (failure) {
    logs.value = []
    users.value = []
    error.value = failure.message
  } finally {
    busy.value = false
  }
}

async function createMember() {
  if (busy.value) return
  error.value = ''
  notice.value = ''
  const fields = validateCredentials(newUsername.value, newPassword.value)
  validation.value = { newUsername: fields.username, newPassword: fields.password }
  if (fields.username || fields.password) {
    error.value = fields.username || fields.password
    return
  }
  busy.value = true
  try {
    await api('/api/admin/users', {
      method: 'POST',
      data: { username: newUsername.value, password: newPassword.value },
    })
    newPassword.value = ''
    newUsername.value = ''
    notice.value = '普通成员账号已创建，请通过公司批准的渠道交付初始凭据。'
    await refreshAdmin()
  } catch (failure) {
    newPassword.value = ''
    error.value = failure.message
  } finally {
    busy.value = false
  }
}

async function updateAccount() {
  if (busy.value || !user.value) return
  error.value = ''
  notice.value = ''
  validation.value = validateAccountChange({
    username: accountUsername.value, currentUsername: user.value.username,
    currentPassword: currentPassword.value, newPassword: accountPassword.value,
    confirmPassword: confirmPassword.value,
  })
  if (Object.keys(validation.value).length) {
    error.value = Object.values(validation.value)[0]
    return
  }
  busy.value = true
  const nextUsername = accountUsername.value || user.value.username
  try {
    await api('/api/auth/account', {
      method: 'POST', data: { username: accountUsername.value, currentPassword: currentPassword.value, newPassword: accountPassword.value },
    })
    clearPrivateState()
    username.value = nextUsername
    notice.value = '账号信息已更新，请使用修改后的账号密码重新登录。'
  } catch (failure) {
    error.value = failure.message
  } finally {
    currentPassword.value = ''
    accountPassword.value = ''
    confirmPassword.value = ''
    busy.value = false
  }
}

onMounted(async () => {
  try {
    user.value = await api('/api/auth/me')
    if (user.value.mustChangePassword) {
      page.value = 'account'
      accountUsername.value = user.value.username
      notice.value = '首次登录需要先修改初始密码，保存后重新登录即可继续使用。'
    }
  } catch (failure) {
    if (failure.status !== 401) error.value = failure.message
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <AppShell :user="user" :loading="loading" :busy="busy" :current-page="currentPage" @navigate="navigate" @logout="logout">
    <div v-if="error || notice" class="global-feedback" :class="error ? 'feedback-error' : 'feedback-success'" :role="error ? 'alert' : 'status'">
      <AppIcon :name="error ? 'info' : 'check'" />
      <span>{{ error || notice }}</span>
      <button class="feedback-close" aria-label="关闭提示" @click="error = ''; notice = ''">×</button>
    </div>

    <div v-if="loading" class="loading-state" role="status">正在打开工作台…</div>
    <template v-else-if="!user">
      <AuthForm :mode="mode" :busy="busy" :username="username" :password="password" :validation="validation"
        @update:username="username = $event" @update:password="password = $event"
        @clear-validation="delete validation[$event]" @switch-mode="switchMode" @submit="authenticate" />
    </template>

    <PrecheckWorkbench v-else-if="page === 'tools'" :user="user" mode="tools" />
    <VideoWorkbench v-else-if="page === 'video'" />
    <PrecheckWorkbench v-else-if="isAdmin && page === 'rules'" :user="user" mode="rules" />

    <AccountSettings v-else-if="page === 'account'" :username="accountUsername" :current-password="currentPassword" :new-password="accountPassword" :confirm-password="confirmPassword" :busy="busy" :validation="validation"
      @update:username="accountUsername = $event" @update:current-password="currentPassword = $event"
      @update:new-password="accountPassword = $event" @update:confirm-password="confirmPassword = $event"
      @clear-validation="delete validation[$event]" @submit="updateAccount" />

    <template v-else-if="isAdmin && page === 'users'">
      <section class="card" aria-labelledby="member-title" :aria-busy="busy">
        <div class="section-heading"><h1 id="member-title" class="section-title">创建普通成员</h1><span class="tag tag-primary">管理员</span></div>
        <form novalidate class="member-form" @submit.prevent="createMember">
          <div class="field-row"><label for="new-username">用户名：</label><input id="new-username" :aria-invalid="Boolean(validation.newUsername)" @input="delete validation.newUsername" v-model="newUsername" autocomplete="off" placeholder="3–40 位字母、数字、_ 或 -" required minlength="3" maxlength="40" pattern="[a-zA-Z0-9_-]{3,40}" :disabled="busy" /></div>
          <div class="field-row"><label for="new-password">初始密码：</label><PasswordInput id="new-password" label="初始密码" :aria-invalid="Boolean(validation.newPassword)" :value="newPassword" @input="newPassword = $event.target.value; delete validation.newPassword" autocomplete="new-password" placeholder="请输入初始密码" required :disabled="busy" /></div>
          <button class="primary" type="submit" :disabled="busy">{{ busy ? '正在创建…' : '创建成员' }}</button>
        </form>
      </section>
      <section class="card table-card" aria-labelledby="users-title" :aria-busy="busy">
        <div class="section-heading"><h2 id="users-title" class="section-title">用户列表</h2><button class="weak" :disabled="busy" @click="refreshAdmin"><AppIcon name="refresh" :size="16" />{{ busy ? '正在读取…' : '刷新列表' }}</button></div>
        <div class="table-scroll" role="region" aria-label="用户列表" tabindex="0"><table><thead><tr><th scope="col">用户名</th><th scope="col">角色</th></tr></thead><tbody><tr v-for="member in users" :key="member.id"><td><span class="cell-text" :title="member.username">{{ member.username }}</span></td><td><span class="tag" :class="member.role === 'ADMIN' ? 'tag-primary' : 'tag-neutral'">{{ member.role === 'ADMIN' ? '管理员' : '普通成员' }}</span></td></tr><tr v-if="!users.length"><td colspan="2" class="empty">{{ busy ? '正在读取用户…' : '暂无用户记录' }}</td></tr></tbody></table></div>
      </section>
    </template>

    <section v-else-if="isAdmin && page === 'logs'" class="card table-card" aria-labelledby="logs-title" :aria-busy="busy">
      <div class="section-heading"><h1 id="logs-title" class="section-title">操作日志</h1><button class="weak" :disabled="busy" @click="refreshAdmin"><AppIcon name="refresh" :size="16" />{{ busy ? '正在读取…' : '刷新记录' }}</button></div>
      <div class="table-scroll" role="region" aria-label="操作日志" tabindex="0"><table class="logs-table"><thead><tr><th scope="col">操作时间（北京时间）</th><th scope="col">操作用户</th><th scope="col">操作内容</th><th scope="col">操作结果</th></tr></thead><tbody><tr v-for="entry in logs" :key="entry.id"><td class="numeric">{{ formatAuditTime(entry.occurredAt) }}</td><td><span class="cell-text" :title="entry.actor">{{ entry.actor === 'anonymous' || !entry.actor ? '未登录用户' : entry.actor }}</span></td><td>{{ eventLabels[entry.event] || entry.event }}</td><td><span class="tag" :class="entry.outcome === 'SUCCESS' ? 'tag-success' : entry.outcome === 'BLOCKED' ? 'tag-warning' : 'tag-error'">{{ entry.outcome === 'SUCCESS' ? '成功' : entry.outcome === 'BLOCKED' ? '已拦截' : '失败' }}</span></td></tr><tr v-if="!logs.length"><td colspan="4" class="empty">{{ busy ? '正在读取日志…' : '暂无操作记录' }}</td></tr></tbody></table></div>
    </section>
  </AppShell>
</template>
