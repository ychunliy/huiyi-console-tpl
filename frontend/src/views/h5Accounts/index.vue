<template>
  <section class="h5-accounts">
    <div class="page-heading"><div><h2>{{ $t("登录信息") }}</h2><p>{{ $t("管理 PC / H5 素材库的登录账号。") }}</p></div><el-button type="primary" @click="open()">{{ $t("新增登录账号") }}</el-button></div>
    <el-alert v-if="error" :title="$t(error)" type="error" :closable="false" class="error-alert" />
    <div class="tools"><el-input v-model="keyword" :placeholder='$t("搜索登录名")' clearable @keyup.enter="page = 1; load()" @clear="page = 1; load()" /><el-button @click="page = 1; load()">{{ $t("查询") }}</el-button><el-button @click="load">{{ $t("刷新") }}</el-button></div>
    <el-table v-loading="loading" :data="items" stripe :empty-text='$t("暂无H5账号，请先新增登录账号")'>
      <el-table-column prop="username" :label='$t("登录名")' min-width="180" />
      <el-table-column :label='$t("密码")' min-width="175"><template #default="{ row }"><div class="password-cell"><span>{{ row.passwordAvailable ? '••••••' : $t("尚未记录") }}</span><el-button link type="primary" :loading="passwordBusy === row.id" @click="showPassword(row)">{{ $t("查看密码") }}</el-button></div></template></el-table-column>
      <el-table-column :label='$t("状态")' width="100"><template #default="{ row }"><el-tag :type="row.enabled ? 'success' : 'info'">{{ row.enabled ? $t("启用") : $t("停用") }}</el-tag></template></el-table-column>
      <el-table-column :label='$t("最近登录")' min-width="180"><template #default="{ row }">{{ row.lastLoginAt ? new Date(row.lastLoginAt).toLocaleString(locale) : $t("尚未登录") }}</template></el-table-column>
      <el-table-column prop="remark" :label='$t("备注")' min-width="160" show-overflow-tooltip />
      <el-table-column :label='$t("操作")' width="190" fixed="right"><template #default="{ row }"><el-button link type="primary" @click="open(row)">{{ $t("编辑 / 重置密码") }}</el-button><el-button link :type="row.enabled ? 'danger' : 'success'" @click="toggle(row)">{{ row.enabled ? $t("停用") : $t("启用") }}</el-button></template></el-table-column>
    </el-table>
    <el-pagination v-model:current-page="page" :page-size="12" :total="total" layout="total, prev, pager, next" @current-change="load" />
    <el-dialog v-model="visible" :title="editing ? $t('编辑登录信息') : $t('新增登录账号')" width="520px" :close-on-click-modal="!saving" :close-on-press-escape="!saving" :show-close="!saving" @closed="form.password = ''">
      <el-form label-position="top">
        <el-form-item :label='$t("登录名（至少3位）")' required><el-input v-model="form.username" maxlength="80" :placeholder='$t("字母、数字、_、.、@、-")' /></el-form-item>
        <el-form-item :label="editing ? $t('重置密码（留空不修改）') : $t('密码（至少6位）')" :required="!editing"><el-input v-model="form.password" type="password" show-password autocomplete="new-password" maxlength="128" /></el-form-item>
        <el-form-item :label='$t("账号状态")'><el-switch v-model="form.enabled" :active-text='$t("启用")' :inactive-text='$t("停用")' /></el-form-item>
        <el-form-item :label='$t("备注")'><el-input v-model="form.remark" type="textarea" maxlength="500" show-word-limit /></el-form-item>
      </el-form>
      <template #footer><el-button :disabled="saving" @click="visible = false">{{ $t("取消") }}</el-button><el-button type="primary" :loading="saving" @click="save">{{ $t("保存") }}</el-button></template>
    </el-dialog>
    <el-dialog v-model="passwordVisible" :title='$t("查看密码")' width="420px" @close="clearPassword">
      <el-form label-position="top"><el-form-item :label='$t("登录名")'><el-input :model-value="passwordUsername" readonly /></el-form-item><el-form-item :label='$t("密码")'><el-input :model-value="password" readonly autocomplete="off" /></el-form-item></el-form>
      <template #footer><el-button @click="clearPassword">{{ $t("关闭") }}</el-button></template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { t, locale } from '@/i18n';

import { onMounted, onUnmounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { mediaRequest, mediaEndpoint, mediaError } from '@/api/media'
interface Account { id: string; username: string; enabled: boolean; remark: string; lastLoginAt: string | null; passwordAvailable: boolean }
const items = ref<Account[]>([]), total = ref(0), page = ref(1), keyword = ref(''), loading = ref(false), saving = ref(false), visible = ref(false)
const editing = ref<Account | null>(null), error = ref(''), passwordBusy = ref(''), passwordVisible = ref(false)
const password = ref(''), passwordUsername = ref('')
const form = reactive({ username: '', password: '', enabled: true, remark: '' })
let passwordRequest = 0
function clearPassword() { passwordRequest++; passwordVisible.value = false; password.value = ''; passwordUsername.value = ''; passwordBusy.value = '' }
async function load() {
  clearPassword(); loading.value = true; error.value = ''
  try { const { data } = await mediaRequest.get(`${mediaEndpoint}/h5-accounts`, { params: { q: keyword.value, page: page.value } }); items.value = data.items; total.value = data.total }
  catch (e) { error.value = mediaError(e) } finally { loading.value = false }
}
function open(row: Account | null = null) {
  clearPassword(); editing.value = row
  Object.assign(form, { username: row?.username || '', password: '', enabled: row?.enabled ?? true, remark: row?.remark || '' })
  visible.value = true
}
async function save() {
  if (!form.username.trim()) { ElMessage.warning(t("请填写登录名")); return }
  if ((!editing.value || form.password) && form.password.length < 6) { ElMessage.warning(t("密码至少需要6位")); return }
  saving.value = true
  try {
    if (editing.value) await mediaRequest.patch(`${mediaEndpoint}/h5-accounts/${editing.value.id}`, form)
    else await mediaRequest.post(`${mediaEndpoint}/h5-accounts`, form)
    visible.value = false; form.password = ''; ElMessage.success(t("账号已保存")); await load()
  } catch (e) { ElMessage.error(t(mediaError(e))) } finally { saving.value = false }
}
async function showPassword(row: Account) {
  if (!row.passwordAvailable) { ElMessage.info(t("旧密码尚未记录，用户重新登录一次或重置密码后即可查看")); return }
  clearPassword(); const id = ++passwordRequest; passwordBusy.value = row.id
  try {
    const { data } = await mediaRequest.post<{ password: string }>(`${mediaEndpoint}/h5-accounts/${row.id}/password`, {})
    if (id !== passwordRequest) return
    password.value = data.password; passwordUsername.value = row.username; passwordVisible.value = true
  } catch (e) { if (id === passwordRequest) ElMessage.error(t(mediaError(e))) }
  finally { if (id === passwordRequest) passwordBusy.value = '' }
}
async function toggle(row: Account) {
  try { await ElMessageBox.confirm(t("确定{p0}账号「{p1}」？", {p0: row.enabled ? t("停用") : t("启用"), p1: row.username}), t("账号状态"), { type: 'warning' }) } catch { return }
  clearPassword()
  try { await mediaRequest.patch(`${mediaEndpoint}/h5-accounts/${row.id}`, { enabled: !row.enabled }); ElMessage.success(t("账号状态已更新")); await load() } catch (e) { ElMessage.error(t(mediaError(e))) }
}
onMounted(load); onUnmounted(clearPassword)
</script>

<style scoped>
.h5-accounts{padding:25px;background:white;border-radius:16px}.page-heading{display:flex;justify-content:space-between;gap:20px;align-items:center;margin-bottom:20px}.page-heading h2{margin:0;font-size:24px;color:#162b45}.page-heading p{font-size:13px;color:#94a3b8;margin:10px 0 0}.tools{display:flex;gap:12px;margin:22px 0}.tools .el-input{max-width:340px}.el-pagination{margin-top:22px;justify-content:flex-end}.error-alert{margin-top:12px}.password-cell{display:flex;gap:14px;align-items:center}.password-cell>span{color:#94a3b8}:deep(.el-dialog){max-width:calc(100vw - 32px)}@media(max-width:767px){.h5-accounts{padding:15px}.page-heading{align-items:flex-start;flex-direction:column}.tools{flex-wrap:wrap}}
</style>
