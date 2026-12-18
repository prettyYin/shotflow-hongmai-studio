import assert from 'node:assert/strict'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { execFileSync } from 'node:child_process'
import { formatAuditTime } from '../src/audit-time.js'
import { validateAccountChange } from '../src/account-settings.js'

const utc = '2026-11-05T18:30:45Z'
assert.equal(formatAuditTime(utc), '2026-11-06 02:30:45', 'UTC 时间跨日转北京时间')
assert.equal(formatAuditTime('2026-11-06T02:30:45+08:00'), formatAuditTime(utc), 'offset 等价时刻结果一致')
assert.equal(formatAuditTime('2026-11-05T13:30:45-05:00'), formatAuditTime(utc))
assert.equal(formatAuditTime('2026-11-05T16:00:00.123456Z'), '2026-11-06 00:00:00', '午夜使用 00 时')
assert.equal(formatAuditTime('2024-02-29T00:00:00Z'), '2024-02-29 08:00:00', '接受合法闰日')
for (const value of [null, undefined, '', 0, '2026-11-05T18:30:45', '2026-11-05 18:30:45', 'bad', '2026-02-29T00:00:00Z', '2026-04-31T00:00:00Z', '2026-13-01T00:00:00Z', '2026-11-05T24:00:00Z', '2026-11-05T18:30:60Z', '2026-11-05T18:30:45+24:00']) {
  assert.equal(formatAuditTime(value), '—', `拒绝缺失、非法或无时区时间: ${value}`)
}
const formatterUrl = new URL('../src/audit-time.js', import.meta.url).href
for (const TZ of ['UTC', 'America/Los_Angeles', 'Asia/Tokyo']) {
  const script = `import { formatAuditTime } from ${JSON.stringify(formatterUrl)}; process.stdout.write(formatAuditTime(${JSON.stringify(utc)}))`
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ }, encoding: 'utf8' }), '2026-11-06 02:30:45', `浏览器默认时区 ${TZ} 不改变结果`)
}

const accountInput = { username: 'member', currentUsername: 'member', currentPassword: 'old', newPassword: '', confirmPassword: '' }
assert(validateAccountChange(accountInput).accountChange, '空修改不得提交')
assert(validateAccountChange({ ...accountInput, username: 'changed', currentPassword: '' }).currentPassword, '改账号必须验证当前密码')
assert.deepEqual(validateAccountChange({ ...accountInput, username: 'changed' }), {}, '支持单独修改账号名')
assert(validateAccountChange({ ...accountInput, username: 'a b' }).accountUsername, '新账号名遵守现有格式规则')
assert(validateAccountChange({ ...accountInput, newPassword: 'new', confirmPassword: 'different' }).confirmPassword, '拒绝不一致的新密码')
for (const secret of [' ', 'x', ' x '.repeat(100)]) {
  assert.deepEqual(validateAccountChange({ ...accountInput, username: '', newPassword: secret, confirmPassword: secret }), {}, '保持现有密码规则且不裁剪长密码')
}

// SSR 验证真实认证表单与角色外壳，不启动 HTTP、不登录、不访问数据库。
const server = await createServer({ root: process.cwd(), configFile: false, plugins: [vue()], server: { middlewareMode: true, hmr: false, ws: false, fs: { allow: [process.cwd()] } }, optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom' })
try {
  const { default: App } = await server.ssrLoadModule('/src/App.vue')
  const { default: Shell } = await server.ssrLoadModule('/src/components/AppShell.vue')
  const { default: AuthForm } = await server.ssrLoadModule('/src/components/AuthForm.vue')
  const { default: AccountSettings } = await server.ssrLoadModule('/src/components/AccountSettings.vue')
  const { default: Icon } = await server.ssrLoadModule('/src/components/AppIcon.vue')
  const render = component => renderToString(createSSRApp(component))
  const assertNoNavigation = html => {
    assert(!/<(?:header|aside|nav)\b/.test(html), '未登录页面不得渲染系统导航')
    assert(!html.includes('aria-label="退出登录"'))
  }
  const initial = await render(App)
  assertNoNavigation(initial)
  assert(initial.includes('正在打开工作台…'), '初始化会话期间显示加载状态')
  for (const mode of ['login', 'register']) {
    const secret = ' x '.repeat(100)
    const guest = await render({ render: () => h(Shell, { currentPage: mode }, {
      default: () => h(AuthForm, { mode, username: 'member', password: secret }),
    }) })
    assertNoNavigation(guest)
    assert(guest.includes('auth-content-area'))
    assert(guest.includes('class="auth-form"'))
    assert(guest.includes('name="username"') && guest.includes('name="password"'))
    assert(guest.includes(`autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}"`))
    const passwordInput = guest.match(/<input\b[^>]*name="password"[^>]*>/)?.[0]
    assert(passwordInput?.includes(`value="${secret}"`), '密码不得截断或裁剪')
    assert(!/\b(?:minlength|maxlength|pattern)=/.test(passwordInput), '密码只校验非空')
    assert(guest.includes(mode === 'login' ? '进入工作台' : '注册账号'))
    assert(guest.includes('aria-label="显示密码"') && guest.includes('aria-pressed="false"'), '登录和注册密码默认隐藏并提供切换')
  }
  const member = await renderToString(createSSRApp(Shell, { user: { username: 'member', role: 'MEMBER' }, currentPage: 'tools' }))
  assert(member.includes('<header') && member.includes('<aside'))
  const brandImage = member.match(/<img\b[^>]*alt="工作台"[^>]*>/)?.[0]
  assert(brandImage, '系统导航显示中性工作台标识')
  const brandSource = brandImage.match(/src="([^"]+)"/)?.[1]
  assert(brandSource === '/brand-logo.svg' || brandSource?.startsWith('data:image/svg+xml'), '标识使用可缩放矢量资源')
  assert(!member.includes('红魔方'), '默认应用不得带入设计来源的公司品牌')
  assert(member.includes('aria-label="文本工具"'))
  assert(member.includes('aria-label="账号设置"'), '成员可以打开自己的账号设置')
  const account = await renderToString(createSSRApp(AccountSettings, { username: 'member', currentPassword: 'old', newPassword: ' x '.repeat(100), confirmPassword: ' x '.repeat(100), busy: true, validation: { confirmPassword: '不一致' } }))
  for (const input of account.matchAll(/<input\b([^>]*)>/g)) {
    assert(/\bdisabled\b/.test(input[1]), '保存中禁止再次编辑')
    if (input[1].includes('type="password"')) assert(!/\b(?:minlength|maxlength|pattern)=/.test(input[1]), '账号设置不增加密码规则')
  }
  assert(account.includes('autocomplete="current-password"') && account.includes('autocomplete="new-password"'))
  assert(account.includes('name="confirmPassword"') && account.includes('aria-invalid="true"'), '二次确认有可访问错误状态')
  assert(account.includes('正在保存…'))
  for (const label of ['显示当前密码', '显示新密码', '显示确认新密码']) assert(account.includes(`aria-label="${label}"`))
  for (const button of account.matchAll(/<button\b([^>]*)>/g)) {
    assert(/\bdisabled\b/.test(button[1]), '保存中禁止重复操作')
    if (button[1].includes('password-toggle')) assert(button[1].includes('type="button"'), '密码切换不得提交表单')
  }
  for (const label of ['用户管理', '操作日志', '系统管理']) assert(!member.includes(`aria-label="${label}"`))
  const admin = await renderToString(createSSRApp(Shell, { user: { username: 'admin', role: 'ADMIN' }, currentPage: 'logs' }))
  assert(admin.includes('<header') && admin.includes('<aside'))
  for (const label of ['文本工具', '账号设置', '用户管理', '操作日志', '系统管理']) assert(admin.includes(`aria-label="${label}"`))
  const unresolved = await renderToString(createSSRApp(Shell, { user: { username: 'admin', role: 'ADMIN' }, loading: true }))
  assertNoNavigation(unresolved)
  const pending = await renderToString(createSSRApp(Shell, { user: { username: 'member', role: 'MEMBER' }, busy: true }))
  for (const button of pending.matchAll(/<button\b([^>]*)>/g)) assert(/\bdisabled\b/.test(button[1]))
  const icons = await render({ render: () => h('div', [h(Icon, { gradient: true }), h(Icon, { gradient: true })]) })
  const ids = [...icons.matchAll(/<linearGradient id="([^"]+)"/g)].map(match => match[1])
  assert.equal(ids.length, 2)
  assert.equal(new Set(ids).size, 2)
  for (const id of ids) assert(icons.includes(`stroke="url(#${id})"`))
  console.log('PASS: 独立认证、角色菜单、账号设置校验/保存状态、密码保留、SVG 渐变及北京时间严格解析/跨日/环境时区独立。')
} finally {
  await server.close()
}
