<script setup>
import { computed } from 'vue'
import AppIcon from './AppIcon.vue'

const props = defineProps({
  user: { type: Object, default: null },
  loading: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  currentPage: { type: String, default: 'login' },
})

const emit = defineEmits(['navigate', 'logout'])
const authenticated = computed(() => Boolean(props.user) && !props.loading)
const isAdmin = computed(() => props.user?.role === 'ADMIN')
const disabled = computed(() => props.busy || props.loading)
const isManagementPage = computed(() => ['users', 'logs', 'rules'].includes(props.currentPage))
const menuItems = computed(() => {
  if (!authenticated.value) return []
  const items = [{ page: 'tools', label: '文本工具', icon: 'tools' }, { page: 'video', label: '视频抽帧', icon: 'tools' }]
  if (isAdmin.value) {
    items.push({ page: 'rules', label: '规则库', icon: 'tools' })
    items.push({ page: 'users', label: '用户管理', icon: 'users' })
    items.push({ page: 'logs', label: '操作日志', icon: 'logs' })
  }
  items.push({ page: 'account', label: '账号设置', icon: 'user' })
  return items
})

function navigate(page) {
  if (!disabled.value) emit('navigate', page)
}
</script>

<template>
  <a class="skip-link" href="#main-content">跳到主要内容</a>
  <header v-if="authenticated" class="topbar">
    <a class="brand-link" href="/" aria-label="团队工具工作台首页" @click.prevent="navigate(user ? 'tools' : 'login')">
      <img class="brand-logo" src="/brand-logo.svg" alt="工作台" width="110" height="36" />
    </a>
    <nav class="top-navigation" aria-label="顶部导航">
      <button type="button" class="top-item" aria-label="工具工作台" :class="{ active: !isManagementPage }" :aria-current="!isManagementPage ? 'page' : undefined" :disabled="disabled" @click="navigate(user ? 'tools' : 'login')">
        <AppIcon name="grid" />
        <span>工具工作台</span>
      </button>
      <button v-if="isAdmin" type="button" class="top-item" aria-label="系统管理" :class="{ active: isManagementPage }" :aria-current="isManagementPage ? 'page' : undefined" :disabled="disabled" @click="navigate('users')">
        <AppIcon name="users" />
        <span>系统管理</span>
      </button>
    </nav>
    <div v-if="user" class="account-area">
      <span class="avatar" aria-hidden="true">{{ user.username?.slice(0, 1).toUpperCase() || 'U' }}</span>
      <span class="account-name">{{ user.username }}</span>
      <button type="button" class="shell-logout" :disabled="disabled" aria-label="退出登录" @click="emit('logout')">
        <AppIcon name="logout" />
        <span>退出</span>
      </button>
    </div>
    <span v-else class="anonymous-label">团队内部工具</span>
  </header>

  <aside v-if="authenticated" class="sidebar" aria-label="工作台菜单">
    <nav class="side-navigation" aria-label="侧边菜单">
      <button v-for="item in menuItems" :key="item.page" type="button" class="side-item" :class="{ active: currentPage === item.page }" :aria-label="item.label" :aria-current="currentPage === item.page ? 'page' : undefined" :disabled="disabled" @click="navigate(item.page)">
        <AppIcon :name="item.icon" :gradient="currentPage === item.page" />
        <span>{{ item.label }}</span>
      </button>
    </nav>
    <div class="sidebar-foot"><span class="environment-dot" aria-hidden="true"></span><span>本地开发</span></div>
  </aside>

  <main id="main-content" class="content-area" :class="{ 'auth-content-area': !authenticated }" tabindex="-1" :aria-busy="loading">
    <div class="content-inner" :class="{ 'auth-content-inner': !authenticated }"><slot /></div>
  </main>
</template>

<style scoped>
.skip-link { position: fixed; top: 8px; left: 20px; z-index: 100; padding: 8px 20px; background: var(--color-white, #fff); color: var(--color-primary, #fa0082); border-radius: 4px; transform: translateY(-160%); }
.skip-link:focus { transform: translateY(0); }
.topbar { position: fixed; z-index: 20; inset: 0 0 auto; height: 60px; display: flex; align-items: center; gap: 60px; padding: 0 20px; background: var(--color-white, #fff); }
.brand-link { display: flex; align-items: center; flex: 0 0 110px; border-radius: 4px; }
.brand-logo { display: block; width: 110px; height: 36px; object-fit: contain; }
.top-navigation { display: flex; align-items: center; gap: 20px; min-width: 0; }
.top-item { height: 36px; display: inline-flex; align-items: center; justify-content: center; gap: 10px; padding: 0 22px; border: 0; border-radius: 8px; background: transparent; color: var(--color-text, #666); font: inherit; font-size: 14px; line-height: 22px; white-space: nowrap; cursor: pointer; }
.top-item :deep(svg) { color: var(--color-placeholder, #b2b2b2); }
.top-item:hover:not(:disabled) { background: var(--color-bg-light, #f7f8fa); color: var(--color-title, #333); }
.top-item.active, .top-item.active:hover:not(:disabled) { background: linear-gradient(90deg, var(--color-nav-gradient-start), var(--color-nav-gradient-end)); color: var(--color-white, #fff); }
.top-item.active :deep(svg) { color: inherit; }
.account-area { display: flex; align-items: center; gap: 10px; margin-left: auto; min-width: 0; }
.avatar { flex: 0 0 36px; width: 36px; height: 36px; display: grid; place-items: center; border-radius: 50%; background: var(--color-primary-100, #ffe6f5); color: var(--color-primary, #fa0082); font-size: 14px; font-weight: 500; }
.account-name { max-width: 140px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-title, #333); font-size: 14px; }
.shell-logout { display: inline-flex; flex: 0 0 auto; align-items: center; gap: 6px; min-width: 64px; height: 32px; padding: 0 10px; margin-left: 10px; border: 0; border-radius: 4px; background: var(--color-bg-light, #f7f8fa); color: var(--color-secondary, #999); font: inherit; font-size: 14px; cursor: pointer; }
.shell-logout:hover:not(:disabled) { color: var(--color-text, #666); background: var(--color-bg-muted, #f2f3f5); }
.anonymous-label { margin-left: auto; color: var(--color-secondary, #999); font-size: 14px; white-space: nowrap; }
.sidebar { position: fixed; z-index: 10; left: 20px; top: 80px; bottom: 20px; width: 148px; display: flex; flex-direction: column; border-radius: 16px; background: var(--color-white, #fff); }
.side-navigation { display: flex; flex-direction: column; flex: 1; min-height: 0; padding-top: 20px; overflow-y: auto; }
.side-item { position: relative; display: flex; align-items: center; flex: 0 0 46px; width: 100%; min-height: 46px; gap: 10px; padding: 0 20px; border: 0; background: transparent; color: var(--color-title, #333); font: inherit; font-size: 14px; line-height: 22px; text-align: left; white-space: nowrap; cursor: pointer; }
.side-item :deep(svg) { color: var(--color-placeholder, #b2b2b2); }
.side-item:hover:not(:disabled) { background: var(--color-bg-light, #f7f8fa); }
.side-item.active, .side-item.active:hover:not(:disabled) { background: var(--color-primary-50, #fff5fb); font-weight: 500; }
.side-item.active::before { content: ''; position: absolute; left: 0; top: 11px; width: 4px; height: 24px; border-radius: 999px; background: var(--color-primary, #fa0082); }
.side-item.active :deep(svg) { color: var(--color-primary, #fa0082); }
.sidebar-foot { display: flex; align-items: center; justify-content: center; flex: 0 0 60px; gap: 6px; color: var(--color-secondary, #999); font-size: 12px; line-height: 18px; }
.environment-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--color-success, #06c44a); }
.content-area { position: fixed; z-index: 1; left: 188px; top: 80px; right: 0; bottom: 0; padding: 0; background: transparent; overflow: auto; outline: none; }
.content-area.auth-content-area { inset: 0; }
.auth-content-inner { display: grid; align-content: center; min-height: 100%; padding: 40px 20px; }
.content-inner { min-height: 100%; padding: 0 20px 20px 0; background: transparent; }
.content-inner.auth-content-inner { padding: 40px 20px; }
button:disabled { cursor: wait; opacity: .6; }
button:focus-visible, .brand-link:focus-visible { outline: 1px solid var(--color-primary, #fa0082); outline-offset: -1px; }
@media (max-width: 980px) {
  .topbar { gap: 20px; }
  .top-navigation { gap: 10px; }
  .top-item { padding: 0 10px; }
  .account-name { max-width: 100px; }
}
@media (max-width: 680px) {
  .topbar { gap: 10px; padding: 0 12px; }
  .top-navigation { gap: 6px; }
  .top-item { width: 36px; padding: 0; }
  .top-item > span { display: none; }
  .account-area { gap: 6px; }
  .account-name { max-width: 64px; font-size: 12px; }
  .avatar { width: 32px; height: 32px; flex-basis: 32px; }
  .shell-logout { width: 32px; min-width: 32px; padding: 0; margin-left: 0; justify-content: center; }
  .shell-logout > span { display: none; }
  .anonymous-label { font-size: 12px; }
  .sidebar { left: 12px; top: 72px; bottom: 12px; width: 72px; }
  .side-item { justify-content: center; padding: 0; }
  .side-item > span { display: none; }
  .sidebar-foot { gap: 6px; flex-direction: column; font-size: 12px; }
  .content-area { left: 96px; top: 72px; }
  .content-inner { padding: 0 12px 12px 0; }
  .content-area.auth-content-area { inset: 0; }
  .content-inner.auth-content-inner { padding: 24px 12px; }
}
</style>
