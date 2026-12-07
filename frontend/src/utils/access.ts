import { ref } from 'vue'
import request from './request'

export interface AccessUser {
  id?: number; username: string; role: string; email?: string; department_name?: string;
  modules: string[]
}
function storedUser(): AccessUser {
  try { return JSON.parse(localStorage.getItem('userInfo') || 'null') || { username: '', role: '', modules: [] } }
  catch { return { username: '', role: '', modules: [] } }
}
export const accessUser = ref<AccessUser>(storedUser())
export function hasModule(key: string) {
  return accessUser.value.role === 'super_admin' || accessUser.value.modules?.includes(key)
}
export const modulePaths: Record<string, string> = {
  home: '/homeView', products: '/products', tasks: '/tasks', orders: '/orders',
  b2b_orders: '/b2b-orders', shop_stats: '/shop-stats', logistics: '/logistics',
  materials: '/materials', h5_accounts: '/h5-login-info', departments: '/departments', permissions: '/permissions'
}
export function landingPath() {
  if (hasModule('home')) return '/homeView'
  return Object.entries(modulePaths).find(([key]) => hasModule(key))?.[1] || '/no-access'
}
export async function refreshAccess() {
  const { data } = await request.get('/api/users/me')
  accessUser.value = { ...storedUser(), ...data.data }
  localStorage.setItem('userInfo', JSON.stringify(accessUser.value))
}
