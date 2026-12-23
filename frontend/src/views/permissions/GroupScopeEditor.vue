<template>
  <section class="scope-editor">
    <div v-if="!showPeople">
      <el-input v-model.trim="departmentSearch" :placeholder="$t('搜索飞书部门')" :aria-label="$t('搜索飞书部门')" clearable />
      <el-table :data="departmentRows" row-key="path" max-height="330" :empty-text="$t('没有匹配项')">
        <el-table-column :label="$t('纳入')" width="64" align="center">
          <template #default="{ row }">
            <el-checkbox :aria-label="row.path" :model-value="picked.has(row.path)"
              :disabled="busy || (!row.available && !picked.has(row.path))"
              @change="(value: unknown) => toggleDepartment(row.path, value === true)" />
          </template>
        </el-table-column>
        <el-table-column :label="$t('飞书部门')" min-width="230">
          <template #default="{ row }">
            {{ row.path }}
            <el-tag v-if="!row.available" type="warning" size="small">{{ $t('不可用') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="$t('包含下级')" width="105" align="center">
          <template #default="{ row }">
            <el-checkbox v-if="picked.has(row.path)" :aria-label="$t('包含下级') + ' ' + row.path"
              :disabled="busy || !row.available" :model-value="picked.get(row.path)?.includeChildren ?? false"
              @change="(value: unknown) => setChildren(row.path, value === true)" />
          </template>
        </el-table-column>
      </el-table>
    </div>
    <div v-else>
      <div class="person-filter">
        <el-input v-model.trim="personSearch" :placeholder="$t('搜索姓名或飞书部门')" :aria-label="$t('搜索姓名或飞书部门')" clearable />
        <el-checkbox v-model="selectedPeopleOnly">{{ $t('仅看成员和例外') }}</el-checkbox>
      </div>
      <el-table :data="personRows" row-key="index" max-height="330" :empty-text="$t('当前通讯录没有匹配成员')">
        <el-table-column :label="$t('纳入')" width="64" align="center">
          <template #default="{ row }">
            <el-checkbox :aria-label="row.name + ' ' + row.paths.join('；')" :model-value="isMember(row)"
              :disabled="busy || !editable(row)" @change="(value: unknown) => togglePerson(row, value === true)" />
          </template>
        </el-table-column>
        <el-table-column :label="$t('姓名')" min-width="130">
          <template #default="{ row }">
            {{ row.name }}
            <el-tag v-if="!editable(row)" type="warning" size="small">{{ $t('无法唯一识别') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="$t('飞书部门')" min-width="200">
          <template #default="{ row }">{{ row.paths.join('；') }}</template>
        </el-table-column>
        <el-table-column :label="$t('成员来源')" width="112">
          <template #default="{ row }">
            <el-tag v-if="included.has(row.memberKey)" type="success" size="small">{{ $t('单独加入') }}</el-tag>
            <el-tag v-else-if="excluded.has(row.memberKey)" type="warning" size="small">{{ $t('单独排除') }}</el-tag>
            <span v-else-if="fromDepartment(row)">{{ $t('随部门') }}</span>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column width="95" align="right">
          <template #default="{ row }">
            <el-button v-if="included.has(row.memberKey) || excluded.has(row.memberKey)"
              link type="primary" :disabled="busy || !editable(row)" @click="setException(row.memberKey, null)">{{ $t('跟随部门') }}</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>
    <el-alert v-if="unavailableDepartments.length" :title="$t('请取消勾选已改名、移除或不唯一的部门，再保存。')"
      type="warning" :closable="false" show-icon />
    <div v-if="invalidExceptions.length" class="stale-people">
      <span>{{ $t('当前通讯录中有 {p0} 条无法识别的人员例外。', { p0: invalidExceptions.length }) }}</span>
      <el-button link type="danger" :disabled="busy" @click="removeInvalidExceptions">{{ $t('移除这些例外') }}</el-button>
    </div>
    <div class="scope-footer">
      <span class="scope-totals">{{ $t('已选部门') }} {{ draft.departments.length }}　{{ $t('当前成员') }} {{ memberCount }}</span>
      <div class="scope-buttons">
        <el-button v-if="group.custom" text :disabled="busy" @click="$emit('restore')">{{ $t('恢复 Excel 默认范围') }}</el-button>
        <el-button v-if="dirty" :disabled="busy" @click="discard">{{ $t('放弃修改') }}</el-button>
        <el-button type="primary" :loading="saving"
          :disabled="busy || !dirty || !!unavailableDepartments.length || !!invalidExceptions.length"
          @click="$emit('save', copy(draft))">{{ $t('保存成员范围') }}</el-button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { t } from '@/i18n'
import type { FieldGroup, FieldGroupScope, FieldSettings } from '@/api/productFieldAccess'

type Person = FieldSettings['directory']['people'][number]
const props = defineProps<{ group: FieldGroup & { scope: FieldGroupScope }; directory: FieldSettings['directory']; showPeople: boolean; busy: boolean; saving: boolean }>()
defineEmits<{ save: [value: FieldGroupScope]; restore: [] }>()
function copy(scope: FieldGroupScope): FieldGroupScope {
  return { departments: scope.departments.map(row => ({ ...row })),
    includeMembers: [...scope.includeMembers], excludeMembers: [...scope.excludeMembers] }
}
const draft = ref(copy(props.group.scope))
const resetDraft = () => { draft.value = copy(props.group.scope) }
watch(() => props.group.scope, resetDraft)
const departmentSearch = ref('')
const personSearch = ref('')
const selectedPeopleOnly = ref(false)
const picked = computed(() => new Map(draft.value.departments.map(row => [row.path, row])))
const included = computed(() => new Set(draft.value.includeMembers))
const excluded = computed(() => new Set(draft.value.excludeMembers))
const departmentCounts = computed(() => {
  const result = new Map<string, number>()
  for (const { path } of props.directory.departments) result.set(path, (result.get(path) ?? 0) + 1)
  return result
})
const savedPaths = computed(() => new Set(props.group.scope.departments.map(row => row.path)))
const sortedPaths = computed(() => [...new Set([...departmentCounts.value.keys(), ...savedPaths.value])]
  .sort((a, b) => Number(savedPaths.value.has(b)) - Number(savedPaths.value.has(a)) || a.localeCompare(b, 'zh-CN')))
const unavailableDepartments = computed(() => draft.value.departments.filter(row => departmentCounts.value.get(row.path) !== 1))
const departmentRows = computed(() => sortedPaths.value
  .filter(path => path.toLowerCase().includes(departmentSearch.value.toLowerCase()))
  .map(path => ({ path, available: departmentCounts.value.get(path) === 1 })))
const personKeys = computed(() => new Set(props.directory.people.flatMap(p => p.memberKey ?? [])))
const label = (p: Person) => JSON.stringify([p.name, [...p.paths].sort()])
const labelCounts = computed(() => {
  const result = new Map<string, number>()
  for (const person of props.directory.people) {
    const key = label(person)
    result.set(key, (result.get(key) ?? 0) + 1)
  }
  return result
})
const invalidExceptions = computed(() => [...included.value, ...excluded.value].filter(key => !personKeys.value.has(key)))
function editable(p: Person) {
  return p.memberKey != null && (included.value.has(p.memberKey) || excluded.value.has(p.memberKey) || labelCounts.value.get(label(p)) === 1)
}
function fromDepartment(p: Person) {
  return p.departmentPaths.some(path => departmentCounts.value.get(path) === 1 && draft.value.departments.some(dept =>
    departmentCounts.value.get(dept.path) === 1 && (path === dept.path || (dept.includeChildren && path.startsWith(dept.path + ' / ')))))
}
function isMember(p: Person) {
  return !(p.memberKey && excluded.value.has(p.memberKey)) && ((p.memberKey && included.value.has(p.memberKey)) || fromDepartment(p))
}
const memberCount = computed(() => props.directory.people.filter(isMember).length)
const personRows = computed(() => props.directory.people.map((p, index) => ({ ...p, index }))
  .filter(p => (!selectedPeopleOnly.value || isMember(p) || (p.memberKey && excluded.value.has(p.memberKey))) &&
    [p.name, ...p.paths].some(text => text.toLowerCase().includes(personSearch.value.toLowerCase()))))
const fingerprint = (scope: FieldGroupScope) => JSON.stringify([
  scope.departments.map(d => [d.path, d.includeChildren]).sort(),
  [...scope.includeMembers].sort(), [...scope.excludeMembers].sort()
])
const dirty = computed(() => fingerprint(draft.value) !== fingerprint(props.group.scope))
defineExpose({ dirty })

function toggleDepartment(path: string, checked: boolean) {
  if (checked && !picked.value.has(path)) draft.value.departments.push({ path, includeChildren: false })
  if (!checked) draft.value.departments = draft.value.departments.filter(row => row.path !== path)
}
function setChildren(path: string, checked: boolean) {
  const dept = picked.value.get(path)
  if (dept) dept.includeChildren = checked
}
function setException(key: string | null, value: 'include' | 'exclude' | null) {
  if (!key) return
  draft.value.includeMembers = draft.value.includeMembers.filter(item => item !== key)
  draft.value.excludeMembers = draft.value.excludeMembers.filter(item => item !== key)
  if (value === 'include') draft.value.includeMembers.push(key)
  if (value === 'exclude') draft.value.excludeMembers.push(key)
}
function togglePerson(p: Person, checked: boolean) {
  if (!editable(p)) return
  setException(p.memberKey, checked === fromDepartment(p) ? null : checked ? 'include' : 'exclude')
}
function removeInvalidExceptions() {
  for (const key of invalidExceptions.value) setException(key, null)
}
async function discard() {
  if (props.busy) return
  try {
    await ElMessageBox.confirm(t('成员范围尚未保存，确定放弃修改吗？'), t('提示'), { type: 'warning' })
    resetDraft()
  } catch { /* canceled */ }
}
</script>

<style scoped>
.scope-totals { color: #64748b; font-size: 13px; }
.person-filter, .scope-footer, .scope-buttons, .stale-people { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.person-filter > .el-input { flex: 1; min-width: 180px; }
.scope-editor .el-table { margin-top: 8px; }
.scope-buttons { margin-left: auto; }
.scope-buttons :deep(.el-button + .el-button) { margin-left: 0; }
.el-table { margin-bottom: 10px; }
.stale-people { margin-bottom: 8px; color: #a15c06; }
</style>
