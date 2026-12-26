import type { AxiosError } from 'axios'

export function isLoginRequest(url = ''): boolean {
  return /\/api\/(?:(?:users\/)?login|users\/reset-(?:code|account))\/?$/.test(url.split(/[?#]/)[0] || '')
}

const erpAuthMessages = new Set(['未提供认证令牌', '认证令牌无效或已过期', '未认证'])
let redirecting = false

// 素材服务自身的 401 是服务间配置问题，不应清除有效的 ERP 登录。
export async function handleUnauthorized(error: AxiosError, erpOnly = false): Promise<void> {
  if (error.response?.status !== 401 || isLoginRequest(error.config?.url)) return

  if (erpOnly) {
    let data = error.response.data
    if (data instanceof Blob) {
      try {
        data = JSON.parse(await data.text())
      } catch {
        return
      }
    }
    const body = data as { code?: number; message?: string } | null
    if (body?.code !== 401 || !erpAuthMessages.has(body.message || '')) return
  }

  const token = localStorage.getItem('token')
  // 较早的请求可能在重新登录后才返回，不能把新登录清除。
  if (token && error.config?.headers.Authorization !== `Bearer ${token}`) return
  if (redirecting) return
  localStorage.removeItem('token')
  localStorage.removeItem('userInfo')
  if (window.location.pathname !== '/login') {
    redirecting = true
    window.location.replace('/login?reason=expired')
  }
}
