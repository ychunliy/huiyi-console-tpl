import request from '@/utils/request'

export type FieldLevel = 'hidden' | 'view' | 'download'
export type FieldRules = Record<string, FieldLevel>
export type FieldTarget = 'group' | 'department' | 'account'
export interface ProductFieldAccess {
  visible: string[]
  download: string[]
  canCreate: boolean
  canEdit: boolean
  canDelete: boolean
  canManageSeries: boolean
}

export interface FieldProfile {
  type: FieldTarget
  id: number
  rules: FieldRules
  updatedAt?: string
}
export interface FieldGroupScope {
  departments: { path: string; includeChildren: boolean }[]
  includeMembers: string[]
  excludeMembers: string[]
}
export interface FieldGroup {
  id: number
  name: string
  paths: string[]
  issue: 'missing' | 'pending' | null
  memberIndices: number[]
  scope?: FieldGroupScope
  custom: boolean
}
export interface FieldSettings {
  fields: { key: string; label: string }[]
  departments: { id: number; name: string; parent_id: number | null }[]
  accounts: { id: number; username: string; initial_password?: number; employee_active?: number; employee_department?: string; real_name: string | null; department_id: number | null; status: number }[]
  profiles: FieldProfile[]
  baseline: FieldRules
  directory: {
    syncedAt: string | null
    linkable: boolean
    departments: { path: string }[]
    groups: FieldGroup[]
    people: { memberKey: string | null; name: string; paths: string[]; departmentPaths: string[]; accountId: number | null }[]
    bindings: { accountId: number; memberKey: string; groups: number[] }[]
  }
}
type Envelope<T> = { code: number; data: T }

export async function getProductFieldAccess() {
  const { data } = await request.get<Envelope<ProductFieldAccess>>('/api/products/field-access')
  return data.data
}
export async function getFieldSettings() {
  const { data } = await request.get<Envelope<FieldSettings>>('/api/access/product-fields')
  return data.data
}
export async function syncFieldDirectory() {
  const { data } = await request.post<Envelope<FieldSettings>>('/api/access/product-fields/sync-directory', undefined, { timeout: 120000 })
  return data.data
}
export async function bindFieldAccount(id: number, memberKey: string | null) {
  await request.put('/api/access/product-fields/bindings/' + id, { memberKey })
}
export async function saveFieldGroupScope(id: number, scope: FieldGroupScope | null) {
  const { data } = await request.put<Envelope<FieldSettings>>('/api/access/product-fields/group-scope/' + id, { scope })
  return data.data
}
export async function importDirectoryDepartments() {
  const { data } = await request.post<Envelope<{ added: number; total: number }>>('/api/access/product-fields/import-departments')
  return data.data
}
export async function saveFieldSettings(type: FieldTarget, id: number, rules: FieldRules | null) {
  const { data } = await request.put<Envelope<{ rules: FieldRules | null }>>(`/api/access/product-fields/${type}/${id}`, { rules })
  return data.data.rules
}
