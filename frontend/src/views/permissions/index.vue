<template>
  <div class="permissions-page">
    <div class="page-heading">
      <div><h2>{{ $t("账号与角色权限") }}</h2><p>{{ $t("管理 ERP 账号，以及每个角色可以访问的模块。") }}</p></div>
      <el-button :loading="loading" @click="load">{{ $t("刷新") }}</el-button>
    </div>
    <el-alert v-if="error" :title="$t(error)" type="error" :closable="false" show-icon />
    <el-tabs v-model="activeTab">
      <el-tab-pane :label='$t("账号管理")' name="accounts">
        <div class="toolbar">
          <el-input v-model="keyword" :placeholder='$t("搜索工号、姓名、邮箱或手机号")' clearable @keyup.enter="search" @clear="search" />
          <el-button @click="search">{{ $t("搜索") }}</el-button>
          <SalesTeams mode="permissions" :departments="departments" @create-account="openSalesAccount" />
          <el-button type="primary" @click="openAccount()">{{ $t("新增账号") }}</el-button>
        </div>
        <el-table v-loading="loading" :data="accounts" stripe>
          <el-table-column prop="username" :label='$t("账号")' min-width="130" />
          <el-table-column :label="$t('初始密码')" width="128"><template #default="{ row }"><PasswordStatus :key="row.id" :account="row" /></template></el-table-column>
          <el-table-column prop="real_name" :label='$t("姓名")' min-width="110" />
          <el-table-column :label='$t("角色")' min-width="130"><template #default="{ row }">{{ roleName(row.role) }}</template></el-table-column>
          <el-table-column prop="department_name" :label='$t("部门")' min-width="130"><template #default="{ row }">{{ row.department_name || row.employee_department || $t('无部门') }}</template></el-table-column>
          <el-table-column :label='$t("状态")' width="90"><template #default="{ row }"><el-tag v-if="row.employee_active === 0" type="warning">{{ $t('飞书停用') }}</el-tag><el-tag v-else :type="row.status === 1 ? 'success' : 'info'">{{ row.status === 1 ? $t("启用") : $t("停用") }}</el-tag></template></el-table-column>
          <el-table-column prop="last_login" :label='$t("最后登录")' min-width="185"><template #default="{ row }">{{ formatDate(row.last_login) }}</template></el-table-column>
          <el-table-column :label='$t("操作")' min-width="240" fixed="right"><template #default="{ row }">
            <el-button link type="primary" :disabled="otherSuperAdmin(row)" @click="openAccount(row)">{{ $t("编辑 / 重置密码") }}</el-button>
            <el-button link :type="row.status === 1 ? 'danger' : 'success'" :disabled="row.role === 'super_admin'" @click="toggleAccount(row)">{{ row.status === 1 ? $t("停用") : $t("启用") }}</el-button>
          </template></el-table-column>
        </el-table>
        <el-pagination class="pagination" v-model:current-page="page" :page-size="20" :total="total" layout="total, prev, pager, next" @current-change="loadAccounts" />
      </el-tab-pane>
      <el-tab-pane :label="$t('飞书全员')" name="company" lazy>
        <CompanyDirectory v-if="activeTab === 'company'" class="company-panel" allow-create @create-account="openCompanyAccount" />
      </el-tab-pane>
      <el-tab-pane :label='$t("角色权限")' name="roles">
        <div class="toolbar"><span class="hint">{{ $t("勾选角色可访问的模块；未勾选的菜单和接口将禁止访问。") }}</span><el-button type="primary" @click="openRole()">{{ $t("新增角色") }}</el-button></div>
        <el-table :data="roles" stripe>
          <el-table-column prop="display_name" :label='$t("角色")' min-width="130"><template #default="{ row }">{{ row.is_system ? $t(row.display_name) : row.display_name }}</template></el-table-column>
          <el-table-column prop="name" :label='$t("角色标识")' min-width="140" />
          <el-table-column :label='$t("可访问模块")' min-width="320"><template #default="{ row }"><div class="tags"><el-tag v-for="key in row.modules" :key="key" size="small">{{ moduleLabel(key) }}</el-tag><span v-if="!row.modules.length" class="hint">{{ $t("尚未授权") }}</span></div></template></el-table-column>
          <el-table-column prop="user_count" :label='$t("账号数")' width="90" />
          <el-table-column :label='$t("操作")' width="170" fixed="right"><template #default="{ row }">
            <el-button link type="primary" :disabled="row.name === 'super_admin'" @click="openRole(row)">{{ $t("设置权限") }}</el-button>
            <el-button v-if="!row.is_system" link type="danger" @click="deleteRole(row)">{{ $t("删除") }}</el-button>
            <span v-if="row.name === 'super_admin'" class="hint">{{ $t("全部权限") }}</span>
          </template></el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="accountVisible" :title="accountForm.id ? $t('编辑账号') : $t('新增账号')" width="520px" destroy-on-close>
      <el-form ref="accountFormRef" :model="accountForm" :rules="accountRules" label-position="top">
        <el-form-item :label='$t("账号")' prop="username"><el-input v-model="accountForm.username" :readonly="managed" maxlength="50" autocomplete="off" /></el-form-item>
        <el-form-item :label="accountForm.id ? $t('新密码') : $t('密码')" prop="password"><el-input v-model="accountForm.password" type="password" show-password autocomplete="new-password" :placeholder="accountForm.id ? $t('留空保留原密码') : $t('至少6位')" /></el-form-item>
        <el-form-item :label='$t("姓名")'><el-input v-model="accountForm.real_name" maxlength="50" /></el-form-item>
        <el-form-item :label='$t("邮箱")' prop="email"><el-input v-model="accountForm.email" maxlength="100" /></el-form-item>
        <el-form-item :label='$t("部门")' prop="department_id"><el-select v-model="accountForm.department_id" :placeholder='$t("选择部门")' class="full"><el-option v-for="dept in departments" :key="dept.id" :value="dept.id" :label="dept.name" /></el-select></el-form-item>
        <el-form-item :label='$t("角色")' prop="role"><el-select v-model="accountForm.role" class="full" :disabled="accountForm.id === accessUser.id"><el-option v-for="role in roles" :key="role.id" :value="role.name" :label="role.is_system ? $t(role.display_name) : role.display_name" /></el-select></el-form-item>
        <el-form-item :label='$t("模块预览")'><div class="tags"><el-tag v-for="key in selectedRoleModules" :key="key" size="small">{{ moduleLabel(key) }}</el-tag><span v-if="!selectedRoleModules.length" class="hint">{{ $t("此角色尚未分配模块") }}</span></div></el-form-item>
      </el-form>
      <template #footer><el-button :disabled="saving" @click="accountVisible = false">{{ $t("取消") }}</el-button><el-button type="primary" :loading="saving" @click="saveAccount">{{ $t("保存") }}</el-button></template>
    </el-dialog>

    <el-dialog v-model="roleVisible" :title="roleForm.id ? $t('设置角色权限') : $t('新增角色')" width="620px" destroy-on-close>
      <el-form ref="roleFormRef" :model="roleForm" :rules="roleRules" label-position="top">
        <el-form-item :label='$t("角色名称")' prop="display_name"><el-input v-model="roleForm.display_name" maxlength="100" /></el-form-item>
        <el-form-item :label='$t("角色标识")' prop="name"><el-input v-model="roleForm.name" :disabled="!!roleForm.id" :placeholder='$t("例如 material_team")' maxlength="20" /></el-form-item>
        <el-form-item :label='$t("说明")'><el-input v-model="roleForm.description" maxlength="255" /></el-form-item>
        <el-form-item :label='$t("可访问模块")'><el-checkbox-group v-model="roleForm.modules" class="module-grid"><el-checkbox v-for="item in editableModules" :key="item.key" :value="item.key">{{ $t(item.label) }}</el-checkbox></el-checkbox-group></el-form-item>
      </el-form>
      <el-alert :title='$t("权限管理仅限超级管理员。更改模块权限会立即限制后端访问；用户切换页面或刷新后，菜单同步更新。模块内原有操作权限和部门范围仍然生效。")' type="info" :closable="false" />
      <template #footer><el-button :disabled="saving" @click="roleVisible = false">{{ $t("取消") }}</el-button><el-button type="primary" :loading="saving" @click="saveRole">{{ $t("保存权限") }}</el-button></template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { t, locale } from '@/i18n';

import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import PasswordStatus from './PasswordStatus.vue'
import CompanyDirectory from '@/components/CompanyDirectory.vue'
import SalesTeams from '@/components/SalesTeams.vue'
import request from '@/utils/request'
import { accessUser } from '@/utils/access'

interface Module { key: string; label: string }
interface Role { id: number; name: string; display_name: string; description: string; is_system: number; modules: string[]; user_count: number }
interface Account { initial_password?: number; employee_active?: number; employee_department?: string; id: number; username: string; real_name?: string; email?: string; role: string; status: number; department_id: number | null; department_name?: string; last_login?: string }
const activeTab = ref('accounts'), loading = ref(false), saving = ref(false), error = ref('')
const keyword = ref(''), page = ref(1), total = ref(0)
const accounts = ref<Account[]>([]), roles = ref<Role[]>([]), modules = ref<Module[]>([])
const departments = ref<{ id: number; name: string; status: number }[]>([])
const managed = ref(false)
const accountVisible = ref(false), roleVisible = ref(false)
const accountFormRef = ref<FormInstance>(), roleFormRef = ref<FormInstance>()
const accountForm = reactive({ id: 0, username: '', password: '', real_name: '', email: '', department_id: null as number | null, role: '' })
const roleForm = reactive({ id: 0, name: '', display_name: '', description: '', modules: [] as string[] })
const editableModules = computed(() => modules.value.filter(m => m.key !== 'permissions'))
const selectedRoleModules = computed(() => roles.value.find(role => role.name === accountForm.role)?.modules || [])
const accountRules: FormRules = {
  username: [{ required: true, get message() { return t("请输入账号") }, trigger: 'blur' }],
  password: [{ validator: (_rule, value, done) => {
    if ((!accountForm.id || value) && (!value || value.length < 6)) done(new Error(t('密码至少6位')))
    else done()
  }, trigger: 'blur' }],
  email: [{ type: 'email', get message() { return t("邮箱格式不正确") }, trigger: 'blur' }],
  role: [{ required: true, get message() { return t("请选择角色") }, trigger: 'change' }],
  department_id: [{ validator: (_rule, value, done) => done(value || managed.value ? undefined : new Error(t("请选择部门"))), trigger: 'change' }]
}
const roleRules: FormRules = {
  name: [{ required: true, pattern: /^[a-z][a-z0-9_]{2,19}$/, get message() { return t("3到20位小写英文、数字或下划线，以字母开头") }, trigger: 'blur' }],
  display_name: [{ required: true, get message() { return t("请输入角色名称") }, trigger: 'blur' }]
}
const roleName = (name: string) => {
  const role = roles.value.find(r => r.name === name)
  return role ? (role.is_system ? t(role.display_name) : role.display_name) : name
}
const moduleLabel = (key: string) => modules.value.find(m => m.key === key)?.label ? t(modules.value.find(m => m.key === key)!.label) : key
const formatDate = (value?: string) => value ? new Date(value).toLocaleString(locale.value, { hour12: false }) : t('尚未登录')
const otherSuperAdmin = (row: Account) => row.role === 'super_admin' && row.id !== accessUser.value.id
const message = (e: any) => e.response?.data?.message || '操作失败，请稍后重试'
async function loadAccounts() {
  try {
    const { data } = await request.get('/api/access/users', { params: { page: page.value, pageSize: 20, keyword: keyword.value } })
    accounts.value = data.data.list; total.value = data.data.total
  } catch (e) { error.value = message(e) }
}
function search() { page.value = 1; loadAccounts() }
async function load() {
  loading.value = true; error.value = ''
  try {
    const results = await Promise.allSettled([request.get('/api/access/roles'), request.get('/api/access/modules'), request.get('/api/departments')])
    const [r, m, d] = results
    roles.value = r.status === 'fulfilled' ? r.value.data.data : []
    modules.value = m.status === 'fulfilled' ? m.value.data.data : []
    departments.value = d.status === 'fulfilled' ? (d.value.data.data?.list || d.value.data.data || []) : []
    const labels = ['角色', '模块', '部门']
    const failures = results.flatMap((result, index) => result.status === 'rejected' ? [labels[index]] : [])
    if (failures.length) error.value = t("{p0}加载失败，请联系管理员检查；账号列表仍可查看。", {p0: failures.join('、')})
    await loadAccounts()
  } catch (e) { error.value = message(e) }
  finally { loading.value = false }
}
function openAccount(row?: Account) {
  managed.value = row?.initial_password != null
  Object.assign(accountForm, { id: row?.id || 0, username: row?.username || '', password: '', real_name: row?.real_name || '', email: row?.email || '', department_id: row?.department_id || null, role: row?.role || 'user' })
  accountVisible.value = true
}
function openSalesAccount(name: string, departmentId: number | null) {
  openAccount()
  Object.assign(accountForm, { real_name: name, department_id: departmentId, role: '' })
}
function openCompanyAccount(name: string, department: string | null) {
  const matches = departments.value.filter(d => d.name === department)
  openSalesAccount(name, matches.length === 1 && matches[0].status === 1 ? matches[0].id : null)
}
async function saveAccount() {
  if (saving.value || !await accountFormRef.value?.validate().catch(() => false)) return
  saving.value = true
  try {
    const { id, password, ...fields } = accountForm
    const payload = { ...fields, ...(password ? { password } : {}) }
    if (id) await request.put(`/api/access/users/${id}`, payload)
    else await request.post('/api/access/users', payload)
    accountForm.password = ''; accountVisible.value = false; activeTab.value = 'accounts'; ElMessage.success(t("账号已保存")); await load()
  } catch (e) { ElMessage.error(t(message(e))) }
  finally { saving.value = false }
}
async function toggleAccount(row: Account) {
  try {
    await ElMessageBox.confirm(t("确定{p0}账号 {p1}？", {p0: row.status === 1 ? t("停用") : t("启用"), p1: row.username}), t("账号状态"))
    await request.put(`/api/access/users/${row.id}/status`, { status: row.status === 1 ? 0 : 1 })
    ElMessage.success(t("账号状态已更新")); await loadAccounts()
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(t(message(e))) }
}
function openRole(row?: Role) {
  Object.assign(roleForm, { id: row?.id || 0, name: row?.name || '', display_name: row?.display_name || '', description: row?.description || '', modules: [...(row?.modules || [])] })
  roleVisible.value = true
}
async function saveRole() {
  if (saving.value || !await roleFormRef.value?.validate().catch(() => false)) return
  saving.value = true
  try {
    const { id, ...body } = roleForm
    if (id) await request.put(`/api/access/roles/${id}`, body)
    else await request.post('/api/access/roles', body)
    roleVisible.value = false; ElMessage.success(t("角色权限已保存")); await load()
  } catch (e) { ElMessage.error(t(message(e))) }
  finally { saving.value = false }
}
async function deleteRole(row: Role) {
  try {
    await ElMessageBox.confirm(t("确定删除角色“{p0}”？", {p0: row.display_name}), t("删除角色"))
    await request.delete(`/api/access/roles/${row.id}`); ElMessage.success(t("角色已删除")); await load()
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(t(message(e))) }
}
onMounted(load)
</script>

<style scoped>
.permissions-page { padding: 24px; background: #fff; border-radius: 16px; min-height: 500px; }
.page-heading { display: flex; justify-content: space-between; align-items: center; gap: 20px; margin-bottom: 20px; }
h2 { margin: 0 0 8px; color: #0f172a; font-size: 23px; }
p, .hint { margin: 0; color: #64748b; font-size: 13px; }
.company-panel { height: 65vh; }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin: 16px 0 20px; }
.permissions-page :deep(.el-table .el-button) { height: auto; white-space: normal; text-align: left; line-height: 1.5; margin: 2px 8px 2px 0; }
.permissions-page :deep(.el-tag) { height: auto; white-space: normal; line-height: 1.5; padding: 2px 8px; }
.module-grid :deep(.el-checkbox) { height: auto; white-space: normal; margin: 6px 0; }
.toolbar .el-input { max-width: 300px; }
.toolbar .hint { flex: 1; }
.tags { display: flex; flex-wrap: wrap; gap: 6px; }
.pagination { justify-content: flex-end; margin-top: 20px; }
.full { width: 100%; }
.module-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; }
</style>
