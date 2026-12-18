let onUnauthorized = () => {}

export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler
}

async function decode(response) {
  const contentType = response.headers.get('content-type') || ''
  const data = contentType.includes('application/json')
    ? await response.json()
    : null
  if (!response.ok) {
    if (response.status === 401) onUnauthorized()
    const error = new Error(data?.message || `请求失败（${response.status}），请稍后重试。`)
    error.status = response.status
    throw error
  }
  return data
}

export async function api(path, { method = 'GET', data, form = false } = {}) {
  const headers = { Accept: 'application/json' }
  const options = { method, credentials: 'same-origin', headers }

  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    // 登录、注册、退出也必须携带 CSRF token。会话变化后重新获取，避免缓存旧 token。
    const csrf = await decode(await fetch('/api/auth/csrf', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    }))
    headers[csrf.headerName] = csrf.token
  }
  if (data !== undefined) {
    headers['Content-Type'] = form
      ? 'application/x-www-form-urlencoded;charset=UTF-8'
      : 'application/json'
    options.body = form ? new URLSearchParams(data).toString() : JSON.stringify(data)
  }
  return decode(await fetch(path, { ...options, cache: 'no-store' }))
}
