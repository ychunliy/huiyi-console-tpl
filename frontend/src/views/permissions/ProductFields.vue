<template>
  <section class="field-permissions" v-loading="loading">
    <header class="heading">
      <div>
        <h2>{{ $t('产品字段权限') }}</h2>
        <p>{{ $t('设置员工在产品列表、详情和 Excel 导出中能使用的 SKU 字段。') }}</p>
      </div>
      <div class="actions">
        <el-button :disabled="busy" :loading="syncing" @click="syncMembers">{{ $t('同步飞书通讯录') }}</el-button>
        <el-button :disabled="busy" @click="load">{{ $t('刷新') }}</el-button>
      </div>
    </header>
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    <el-alert v-else-if="kind === 'group'" :title="$t('默认跟随飞书部门，可单独加减人员。只影响已绑定飞书的 ERP 账号。')" type="info" show-icon :closable="false" />
    <p v-if="settings?.directory.syncedAt">{{ $t('通讯录上次同步：') }}{{ new Date(settings.directory.syncedAt).toLocaleString() }}</p>
    <div v-if="settings" class="workspace">
      <aside class="targets">
        <el-segmented :model-value="kind" :options="targetKinds" block :disabled="busy" @change="changeKind" />
        <el-input v-model.trim="searchTarget" :placeholder="$t('搜索权限组、部门或账号')" :aria-label="$t('搜索权限组、部门或账号')" clearable />
        <p v-if="kind === 'department'" class="search-note">{{ $t('原有 ERP 部门设置，适用于尚未绑定飞书的账号。') }}
          <el-button link type="primary" :disabled="busy" @click="addDepartments">{{ $t('加入飞书部门') }}</el-button>
        </p>
        <div class="target-list">
          <button v-for="target in targets" :key="target.id" type="button" class="target"
            :class="{ active: selected === target.id }" :disabled="busy" :aria-pressed="selected === target.id"
            @click="selectTarget(target.id)">
            <span>{{ target.label }}</span>
            <el-tag v-if="profileFor(kind, target.id)" size="small" type="success">{{ $t('已配置') }}</el-tag>
          </button>
          <el-empty v-if="!targets.length" :image-size="55" :description="$t('没有匹配项')" />
        </div>
      </aside>
      <div v-if="selected != null" class="editor">
        <h3 v-if="currentGroup">{{ selectedLabel }}</h3>
        <template v-if="currentGroup">
          <el-segmented class="group-panels" v-model="groupPanel" :options="groupPanels" :disabled="busy" />
          <div v-show="groupPanel !== 'fields'" class="group-scope">
            <p v-if="currentGroup.issue === 'pending'" class="warning">{{ $t('范围待确认；此组暂不生效。') }}</p>
            <p v-if="currentGroup.issue === 'missing'" class="warning">{{ $t('飞书未找到唯一匹配的部门；此组暂不生效。') }}</p>
            <p v-if="!settings.directory.syncedAt">{{ $t('请先同步飞书通讯录，再选择部门和人员。') }}</p>
            <el-alert v-else-if="!editableGroup" :title="$t('当前后台版本不支持编辑成员范围。请更新后台后刷新；字段权限仍可查看。')"
              type="warning" :closable="false" show-icon />
            <GroupScopeEditor v-else :key="editableGroup.id" ref="scopeEditor" :group="editableGroup" :directory="settings.directory"
              :show-people="groupPanel === 'people'" :busy="busy" :saving="scopeSaving" @save="commitScope" @restore="restoreScope" />
          </div>
        </template>
        <div v-show="!currentGroup || groupPanel === 'fields'">
          <header class="editor-heading">
            <div>
              <h3 v-if="!currentGroup">{{ selectedLabel }}</h3>
              <p>{{ profile ? $t('已单独配置，保存后整套生效。') : sourceLabel }}</p>
              <p v-if="kind === 'department'">{{ $t('该部门的非超管 ERP 账号：') }}{{ departmentAccountCount }}</p>
            </div>
            <div class="actions">
              <el-button v-if="profile" :disabled="busy" @click="clearProfile">{{ kind === 'account' ? $t('取消个人设置') : $t('恢复默认设置') }}</el-button>
              <el-button type="primary" :disabled="busy || (!dirty && !!profile)" :loading="saving" @click="save">{{ $t('保存权限') }}</el-button>
            </div>
          </header>
          <div v-if="kind === 'account'" class="directory-card">
            <p v-if="account"><strong>{{ $t('ERP 账号') }}：</strong>{{ account.username }}　<strong>{{ $t('初始密码') }}：</strong><PasswordStatus :key="account.id" :account="account" /></p>
            <p><strong>{{ $t('飞书成员：') }}</strong>{{ binding ? (boundPerson?.name || $t('已不在当前通讯录')) : $t('未绑定') }}</p>
            <p v-if="boundPerson">{{ boundPerson.paths.join('；') }}</p>
            <el-button link type="primary" :disabled="busy || !settings.directory.linkable" @click="showBinding">{{ $t('选择飞书成员') }}</el-button>
            <el-button v-if="binding" link type="danger" :disabled="busy" @click="removeBinding">{{ $t('解除绑定') }}</el-button>
            <p v-if="!settings.directory.linkable">{{ $t('如需绑定，请先同步一次飞书通讯录。') }}</p>
          </div>
          <div class="filters">
            <el-input v-model.trim="searchField" :placeholder="$t('搜索字段，例如：成本、售价')" :aria-label="$t('搜索字段，例如：成本、售价')" clearable />
            <div class="counts">
              <el-tag effect="plain">{{ $t('仅查看') }} {{ counts.view }}</el-tag>
              <el-tag type="success" effect="plain">{{ $t('查看＋下载') }} {{ counts.download }}</el-tag>
              <el-tag type="info" effect="plain">{{ $t('不可见') }} {{ counts.hidden }}</el-tag>
            </div>
          </div>
          <el-table :data="displayFields" row-key="key" stripe max-height="570" :empty-text="$t('没有匹配的字段')">
            <el-table-column prop="label" :label="$t('产品字段')" min-width="180">
              <template #default="{ row }">{{ $t(row.label) }}</template>
            </el-table-column>
            <el-table-column :label="$t('字段权限')" min-width="280">
              <template #default="{ row }">
                <el-radio-group :model-value="draft[row.key] || 'hidden'" :aria-label="$t(row.label)" :disabled="busy"
                  @change="(level: unknown) => setLevel(row.key, level)">
                  <el-radio-button value="hidden">{{ $t('不可见') }}</el-radio-button>
                  <el-radio-button value="view">{{ $t('仅查看') }}</el-radio-button>
                  <el-radio-button value="download">{{ $t('查看＋下载') }}</el-radio-button>
                </el-radio-group>
              </template>
            </el-table-column>
          </el-table>
          <p class="note">{{ $t('仅查看：系统不提供该字段的导出；无法阻止复制、截图或保存已经看到的内容。产品编辑仍由原有管理员权限控制。') }}</p>
        </div>
      </div>
      <el-empty v-else class="editor" :description="$t('请先选择左侧的权限组、部门或账号')" />
    </div>
    <el-dialog v-model="bindingVisible" :title="$t('绑定飞书成员')" width="min(680px, 94vw)" destroy-on-close>
      <p>{{ selectedLabel }} · {{ $t('请核对姓名和部门。绑定只影响产品字段权限，不修改账号部门或角色。') }}</p>
      <el-select v-model="chosenMember" filterable :disabled="bindingBusy" :placeholder="$t('搜索姓名或飞书部门')" class="member-select">
        <el-option v-for="person in linkOptions" :key="person.memberKey!" :label="personLabel(person)"
          :value="person.memberKey!" :disabled="ambiguousLabels.has(personLabel(person)) || (person.accountId != null && person.accountId !== selected)" />
      </el-select>
      <p v-if="ambiguousLabels.size">{{ $t('同名且部门相同的成员不能从此处绑定，请先核对通讯录。') }}</p>
      <template #footer>
        <el-button :disabled="bindingBusy" @click="bindingVisible = false">{{ $t('取消') }}</el-button>
        <el-button type="primary" :loading="bindingBusy" :disabled="!chosenMember" @click="chosenMember && saveBinding(chosenMember)">{{ $t('确认绑定') }}</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { t } from '@/i18n'
import PasswordStatus from './PasswordStatus.vue'
import { bindFieldAccount, getFieldSettings, importDirectoryDepartments, saveFieldGroupScope, saveFieldSettings, syncFieldDirectory, type FieldGroup, type FieldGroupScope, type FieldRules, type FieldSettings, type FieldTarget } from '@/api/productFieldAccess'
import GroupScopeEditor from './GroupScopeEditor.vue'

const loading = ref(false)
const saving = ref(false)
const importing = ref(false)
const syncing = ref(false)
const bindingBusy = ref(false)
const scopeSaving = ref(false)
const scopeEditor = ref<InstanceType<typeof GroupScopeEditor> | null>(null)
const busy = computed(() => loading.value || syncing.value || saving.value || importing.value || bindingBusy.value || scopeSaving.value)
const error = ref('')
const settings = ref<FieldSettings>()
const kind = ref<FieldTarget>('group')
const selected = ref<number | null>(null)
const searchTarget = ref('')
const searchField = ref('')
const draft = ref<FieldRules>({})
const groupPanel = ref('departments')
const groupPanels = computed(() => [
  { label: t('飞书部门'), value: 'departments' },
  { label: t('飞书人员'), value: 'people' },
  { label: t('字段权限'), value: 'fields' }
])
const bindingVisible = ref(false)
const chosenMember = ref<string>()
const targetKinds = computed(() => [
  { label: t('权限组'), value: 'group' }, { label: t('按账号'), value: 'account' }, { label: t('原有部门'), value: 'department' }
])
const profileFor = (type: FieldTarget, id: number | null) => settings.value?.profiles.find(p => p.type === type && p.id === id)
const profile = computed(() => profileFor(kind.value, selected.value))
const account = computed(() => settings.value?.accounts.find(row => row.id === selected.value))
const currentGroup = computed(() => kind.value === 'group' ? settings.value?.directory.groups.find(g => g.id === selected.value) : undefined)
// Older backend responses omit the scope and some directory details. Never
// substitute an empty range: saving that could remove existing group access.
const editableGroup = computed(() => {
  const group = currentGroup.value
  const directory = settings.value?.directory
  if (!group || !directory || !hasScope(group) || !Array.isArray(directory.departments) ||
      !directory.people.every(person => Array.isArray(person.departmentPaths))) return undefined
  return group
})
function hasScope(group: FieldGroup): group is FieldGroup & { scope: FieldGroupScope } {
  return Array.isArray(group.scope?.departments) && Array.isArray(group.scope?.includeMembers) &&
    Array.isArray(group.scope?.excludeMembers)
}
const binding = computed(() => kind.value === 'account' ? settings.value?.directory.bindings.find(row => row.accountId === selected.value) : undefined)
const linkOptions = computed(() => settings.value?.directory.people.filter(p => p.memberKey) ?? [])
const personLabel = (person: FieldSettings['directory']['people'][number]) => person.name + ' · ' + [...person.paths].sort().join('；')
const ambiguousLabels = computed(() => {
  const seen = new Set<string>(), duplicate = new Set<string>()
  for (const person of linkOptions.value) {
    const label = personLabel(person)
    if (seen.has(label)) duplicate.add(label)
    seen.add(label)
  }
  return duplicate
})
const boundPerson = computed(() => linkOptions.value.find(person => binding.value && person.memberKey === binding.value.memberKey))
const departmentAccountCount = computed(() => settings.value?.accounts.filter(row => row.department_id === selected.value).length ?? 0)
const departmentProfile = computed(() => kind.value === 'account' && !binding.value ? profileFor('department', account.value?.department_id ?? null) : undefined)
const inheritedGroupRules = computed<FieldRules | undefined>(() => {
  if (!settings.value || !binding.value) return undefined
  const base = settings.value.baseline
  const rulesets = binding.value.groups.map(id => profileFor('group', id)?.rules ?? base)
  if (!rulesets.length) return base
  return Object.fromEntries(settings.value.fields.flatMap(({ key }) => {
    if (!rulesets.every(rules => rules[key] === 'view' || rules[key] === 'download')) return []
    return [[key, rulesets.every(rules => rules[key] === 'download') ? 'download' : 'view']]
  }))
})
const sourceLabel = computed(() => binding.value?.groups.length ? t('当前按飞书所属权限组生效。')
  : departmentProfile.value ? t('当前使用直属部门的设置；保存后改用单独配置。') : t('当前使用默认基础字段，仅查看。'))
const effective = computed(() => profile.value?.rules ?? inheritedGroupRules.value ?? departmentProfile.value?.rules ?? settings.value?.baseline ?? {})
const dirty = computed(() => settings.value?.fields.some(field => (draft.value[field.key] || 'hidden') !== (effective.value[field.key] || 'hidden')) ?? false)
const counts = computed(() => {
  const result = { hidden: 0, view: 0, download: 0 }
  for (const field of settings.value?.fields ?? []) result[draft.value[field.key] || 'hidden']++
  return result
})
const departments = computed(() => new Map(settings.value?.departments.map(dept => [dept.id, dept])))
function deptPath(id: number | null) {
  const parts: string[] = [], seen = new Set<number>()
  while (id != null && !seen.has(id)) {
    seen.add(id)
    const dept = departments.value.get(id)
    if (!dept) break
    parts.unshift(dept.name)
    id = dept.parent_id
  }
  return parts.join(' / ')
}
// Lookup only: alternate labels never assign accounts or grant permissions.
const departmentAliases: ReadonlyMap<string, readonly string[]> = new Map([
  ['独立站', ['海外市场部+独立站']],
  ['ID设计组', ['ID/平面组', '平面组']],
  ['平板结构组', ['结构组']],
  ['品牌结构组', ['结构组']],
  ['项目落地组', ['项目组']],
  ['装配部', ['装配组']],
  ['计划部', ['PMC组']],
  ['品质部', ['品质组']],
  ['仓储部', ['仓储组']]
])
const targetOptions = computed(() => {
  if (!settings.value) return []
  if (kind.value === 'group') return settings.value.directory.groups.map(group => ({
    id: group.id, label: group.name, aliases: group.paths
  }))
  if (kind.value === 'department') return settings.value.departments.map(d => ({
    id: d.id, label: deptPath(d.id), aliases: departmentAliases.get(d.name) ?? []
  }))
  return settings.value.accounts.map(user => ({
    id: user.id,
    label: [user.real_name && user.real_name !== user.username ? `${user.real_name}（${user.username}）` : user.username,
      user.employee_department || deptPath(user.department_id), user.employee_active === 0 ? t('飞书已停用') : user.status === 1 ? '' : t('停用')].filter(Boolean).join(' · '),
    aliases: []
  }))
})
const selectedLabel = computed(() => targetOptions.value.find(target => target.id === selected.value)?.label ?? '')
const targets = computed(() => targetOptions.value.filter(target =>
  [target.label, ...target.aliases].some(value => value.toLowerCase().includes(searchTarget.value.toLowerCase()))))
const displayFields = computed(() => settings.value?.fields.filter(field =>
  [field.key, field.label, t(field.label)].some(value => value.toLowerCase().includes(searchField.value.toLowerCase()))) ?? [])
function setLevel(key: string, level: unknown) {
  if (level === 'hidden' || level === 'view' || level === 'download') draft.value[key] = level
}
async function canLeave() {
  if (busy.value) return false
  if (!dirty.value && !scopeEditor.value?.dirty) return true
  try {
    await ElMessageBox.confirm(t('有未保存的修改，确定放弃吗？'), t('提示'), { type: 'warning' })
    return true
  } catch { return false }
}
function resetDraft() { draft.value = { ...effective.value } }
async function selectTarget(id: number) {
  if (id === selected.value || !(await canLeave())) return
  selected.value = id
  groupPanel.value = 'departments'
  resetDraft()
}
async function changeKind(value: unknown) {
  if ((value !== 'group' && value !== 'department' && value !== 'account') || value === kind.value || !(await canLeave())) return
  kind.value = value
  searchTarget.value = ''
  selected.value = defaultTarget()
  groupPanel.value = 'departments'
  resetDraft()
}
function failureMessage(err: unknown, fallback: string) {
  const failure = err as { response?: { data?: { message?: string } } }
  return failure.response?.data?.message || t(fallback)
}
async function load() {
  if (loading.value || !(await canLeave())) return
  loading.value = true
  error.value = ''
  try {
    setSettings(await getFieldSettings())
  } catch (err) { error.value = failureMessage(err, '读取产品字段权限失败') }
  finally { loading.value = false }
}
function defaultTarget() {
  return kind.value === 'group' ? targetOptions.value[0]?.id ?? null : null
}
function setSettings(next: FieldSettings) {
  settings.value = next
  if (!targetOptions.value.some(target => target.id === selected.value)) selected.value = defaultTarget()
  resetDraft()
}
async function syncMembers() {
  if (!(await canLeave())) return
  syncing.value = true
  try {
    setSettings(await syncFieldDirectory())
    error.value = ''
    ElMessage.success(t('飞书成员已更新'))
  } catch (err) { ElMessage.error(failureMessage(err, '同步飞书通讯录失败')) }
  finally { syncing.value = false }
}
async function commitScope(scope: FieldGroupScope | null) {
  const group = editableGroup.value
  if (!group || busy.value || !settings.value?.directory.syncedAt) return
  const unsavedFields = dirty.value ? { ...draft.value } : undefined
  scopeSaving.value = true
  try {
    const next = await saveFieldGroupScope(group.id, scope)
    setSettings(next)
    if (unsavedFields) draft.value = unsavedFields
    ElMessage.success(t('成员范围已保存'))
  } catch (err) { ElMessage.error(failureMessage(err, '保存成员范围失败')) }
  finally { scopeSaving.value = false }
}
async function restoreScope() {
  if (busy.value) return
  try {
    await ElMessageBox.confirm(t('恢复后将使用 Excel 默认的部门范围，并清除这个组的人员例外。字段权限设置不变。'),
      t('恢复 Excel 默认范围'), { type: 'warning' })
    await commitScope(null)
  } catch { /* canceled */ }
}
async function showBinding() {
  if (!(await canLeave())) return
  resetDraft()
  chosenMember.value = boundPerson.value?.memberKey ?? undefined
  bindingVisible.value = true
}
async function saveBinding(memberKey: string | null) {
  if (kind.value !== 'account' || selected.value == null || busy.value) return
  bindingBusy.value = true
  try {
    await bindFieldAccount(selected.value, memberKey)
    bindingVisible.value = false
    setSettings(await getFieldSettings())
    ElMessage.success(t('已保存'))
  } catch (err) { ElMessage.error(failureMessage(err, '更新飞书绑定失败')) }
  finally { bindingBusy.value = false }
}
async function removeBinding() {
  if (!(await canLeave())) return
  try {
    await ElMessageBox.confirm(t('解除后将恢复原有部门或个人字段权限。'), t('解除绑定'), { type: 'warning' })
    await saveBinding(null)
  } catch { /* canceled */ }
}
async function addDepartments() {
  if (loading.value || !(await canLeave())) return
  try {
    await ElMessageBox.confirm(
      t('从已同步的飞书组织架构加入缺少的部门，不会修改现有部门、账号归属或字段权限。'),
      t('加入飞书部门'), { type: 'info' })
  } catch { return }
  importing.value = true
  let result: Awaited<ReturnType<typeof importDirectoryDepartments>>
  try {
    result = await importDirectoryDepartments()
  } catch (err) {
    ElMessage.error(failureMessage(err, '加入飞书部门失败'))
    return
  } finally { importing.value = false }
  resetDraft()
  await load()
  ElMessage.success(t('已加入 {p0} 个飞书部门', { p0: result.added }))
}
async function commit(rules: FieldRules | null) {
  if (!settings.value || selected.value == null || busy.value) return
  const id = selected.value, type = kind.value
  saving.value = true
  try {
    const stored = await saveFieldSettings(type, id, rules)
    settings.value.profiles = settings.value.profiles.filter(item => item.type !== type || item.id !== id)
    if (stored !== null) settings.value.profiles.push({ type, id, rules: stored })
    resetDraft()
    ElMessage.success(t('已保存'))
  } catch (err) { ElMessage.error(failureMessage(err, '保存产品字段权限失败')) }
  finally { saving.value = false }
}
async function save() {
  await commit({ ...draft.value })
}
async function clearProfile() {
  try {
    await ElMessageBox.confirm(t('确定移除此单独设置？保存后将使用继承或默认设置。'), t('提示'), { type: 'warning' })
    await commit(null)
  } catch { /* canceled */ }
}
onMounted(load)
onBeforeRouteLeave(canLeave)
</script>

<style scoped>
.field-permissions { padding: 20px; background: #fff; border-radius: 8px; }
.heading, .editor-heading, .filters { display: flex; justify-content: space-between; gap: 12px; align-items: center; flex-wrap: wrap; }
h2, h3 { margin: 0; color: #0f172a; }
p { color: #64748b; margin: 6px 0 0; font-size: 13px; }
.heading { margin-bottom: 16px; }
.workspace { display: grid; grid-template-columns: minmax(220px, 280px) minmax(0, 1fr); gap: 16px; margin-top: 16px; }
.targets, .editor { border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; min-width: 0; }
.targets > .el-input { margin: 10px 0 6px; }
.search-note { margin: 2px 0 8px; }
.directory-card { background: #f8fafc; border-radius: 6px; margin: 12px 0; padding: 8px 12px; }
.group-panels { margin: 12px 0; }
.group-scope .warning { color: #a15c06; }
.member-select { width: 100%; margin-top: 12px; }
.target-list { max-height: 600px; overflow: auto; }
.target { display: flex; align-items: center; gap: 6px; text-align: left; justify-content: space-between; width: 100%; min-height: 38px; padding: 6px 8px; border: 0; background: transparent; border-radius: 6px; color: #334155; cursor: pointer; }
.target:is(:hover, .active) { color: #2563eb; background: #eff6ff; }
.actions, .counts { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.filters { margin: 14px 0 10px; }
.filters > .el-input { max-width: 265px; }
.note { margin-top: 12px; }
@media (max-width: 980px) { .workspace { grid-template-columns: 1fr; } .target-list { max-height: 220px; } }
</style>
