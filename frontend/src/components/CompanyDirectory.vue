<template>
  <div class="company" v-loading="loading" :element-loading-text="syncing ? $t('正在读取飞书部门和成员…') : ''">
    <aside>
      <h2>{{ $t('组织架构') }}</h2>
      <p>{{ company ? `${company.departments.length} 个部门 · ${company.people.length} 名成员` : $t('结构预览 · 未同步') }}</p>
      <el-input v-model="deptQuery" clearable :prefix-icon="Search" :placeholder="$t('搜索部门')" />
      <button type="button" class="all" :class="{active: selected === null}" aria-label="全部部门" @click="select(null)">
        <b>广</b><span>广东硕为科技有限公司</span>
      </button>
      <el-tree ref="tree" class="tree" :key="company?.syncedAt || 'preview'" :data="nodes" node-key="id" :indent="16"
        :default-expanded-keys="expanded" :expand-on-click-node="false"
        :filter-node-method="filterNode" :empty-text="$t('暂无匹配部门')" @node-click="select">
        <template #default="{ data }">
          <div class="node" :class="{active: selected === data.id}">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
              <rect x="6" y="1" width="4" height="4" rx="1"/><path d="M8 5v3M3 11V8h10v3"/>
              <rect x="1" y="11" width="4" height="4" rx="1"/><rect x="11" y="11" width="4" height="4" rx="1"/>
            </svg>
            <span :title="data.path">{{ data.label }}</span><small v-if="company">{{ data.count }}</small>
          </div>
        </template>
      </el-tree>
    </aside>
    <section>
      <header>
        <div class="heading">
          <h2>{{ chosen?.name || $t('全部成员') }}</h2>
          <p v-if="company">{{ filtered.length }} 名成员{{ chosen ? '（含下级部门）' : '（已去重）' }}</p>
        </div>
        <div class="tools">
          <el-input v-model="query" :disabled="!company" clearable :prefix-icon="Search" :placeholder="$t('搜索姓名、工号或部门')" />
          <slot name="actions" />
          <el-button type="primary" :icon="Refresh" :loading="syncing" @click="load(true)">{{ $t('同步飞书') }}</el-button>
        </div>
      </header>
      <el-alert v-if="error" :title="error" type="warning" :closable="false" show-icon />
      <template v-if="company">
        <p v-if="chosen" class="path">{{ chosen.path }}</p>
        <el-table :data="filtered.slice((page - 1) * size, page * size)" height="100%" :empty-text="$t('暂无匹配成员')">
          <el-table-column :label="$t('姓名')" min-width="155">
            <template #default="{ row }"><div class="name"><b>{{ row.name[0] }}</b>{{ row.name }}</div></template>
          </el-table-column>
          <el-table-column :label="$t('所属部门')" min-width="215">
            <template #default="{ row }"><div v-for="id in row.departments" :key="id" class="path">{{ departmentPath(id) }}</div></template>
          </el-table-column>
          <el-table-column :label="$t('ERP 账号')" min-width="130">
            <template #default="{ row }">
              <span v-if="row.inactive">{{ $t('飞书未激活或冻结') }}</span>
              <span v-else-if="row.employeeNo">{{ row.employeeNo }}<small v-if="row.accountIssue" style="display:block;color:#b45309">{{ $t(row.accountIssue) }}</small></span>
              <el-button v-else-if="allowCreate" link type="primary" @click="create(row)">{{ $t('开通账号') }}</el-button>
              <span v-else>{{ $t('缺少工号，请同步飞书') }}</span>
            </template>
          </el-table-column>
        </el-table>
        <footer>
          <small>{{ $t('上次同步') }} · {{ new Date(company.syncedAt).toLocaleString(locale) }}</small>
          <el-pagination v-model:current-page="page" small background layout="prev, pager, next" :pager-count="5" :total="filtered.length" :page-size="size" />
        </footer>
      </template>
      <el-empty v-else-if="!loading" :description="$t('左侧仅预览已确认的部门，尚未导入人员。点击「同步飞书」获取完整组织架构和名单。')" />
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { Search, Refresh } from '@element-plus/icons-vue'
import { ElMessage, type ElTree } from 'element-plus'
import { locale, t } from '@/i18n'
import request from '@/utils/request'

interface Department { name: string; path: string; parent: number }
interface Person { employeeNo?: string; accountIssue?: string; name: string; departments: number[]; inactive: boolean; ambiguous?: boolean; sameNameAccount: boolean }
interface Company { departments: Department[]; people: Person[]; syncedAt: string; salesUpdated: boolean }
interface TreeNode { id: number; label: string; path: string; count: number; children: TreeNode[] }
defineProps<{ allowCreate?: boolean }>()
const emit = defineEmits<{ createAccount: [name: string, department: string | null] }>()
const company = shallowRef<Company | null>(null)
const tree = ref<InstanceType<typeof ElTree>>()
const loading = ref(false), syncing = ref(false), error = ref('')
const selected = ref<number | null>(null), deptQuery = ref(''), query = ref(''), page = ref(1)
const size = 15
// 未授权时仅预览管理员提供的明确层级，不能作为账号、权限或销售数据的来源。
const preview: Department[] = ['总经办', '研发中心', '营销中心', '制造中心', '供应链中心', '支持中心']
  .map(name => ({ name, path: name, parent: -1 }))
for (const name of ['ID设计组', '平板结构组', '品牌结构组', '项目落地组', '数据管理', '产品开发', '电子工程组']) {
  preview.push({ name, path: '研发中心 / ' + name, parent: 1 })
}
const departments = computed(() => company.value?.departments ?? preview)
const expanded = computed(() => departments.value.flatMap((dept, id) => dept.parent === -1 && dept.name === '研发中心' ? [id] : []))
const chosen = computed(() => selected.value === null ? null : departments.value[selected.value])
const departmentPath = (id: number) => company.value?.departments[id]?.path ?? t('直属公司')
// 以部门序号关联而非名称；同一成员在同一上级部门下只计一次。
const people = computed(() => {
  const org = company.value
  if (!org) return []
  return org.people.map(person => {
    const ancestors = new Set<number>()
    for (let id of person.departments) {
      while (id >= 0 && !ancestors.has(id)) {
        ancestors.add(id)
        id = org.departments[id].parent
      }
    }
    return { ...person, ancestors }
  })
})
const nodes = computed(() => {
  const depts = departments.value
  const all: TreeNode[] = depts.map((dept, id) => ({ id, label: dept.name, path: dept.path, children: [], count: 0 }))
  for (const person of people.value) for (const id of person.ancestors) all[id].count++
  const roots: TreeNode[] = []
  depts.forEach((dept, i) => (all[dept.parent]?.children ?? roots).push(all[i]))
  const order = preview.filter(item => item.parent === -1).map(item => item.name)
  const position = (node: TreeNode) => order.includes(node.label) ? order.indexOf(node.label) : order.length
  return roots.sort((a, b) => position(a) - position(b))
})
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase()
  return people.value.filter(person => (selected.value === null || person.ancestors.has(selected.value)) &&
    (!term || person.employeeNo?.toLowerCase().includes(term) || person.name.toLowerCase().includes(term) || person.departments.some(id => departmentPath(id).toLowerCase().includes(term))))
})
function filterNode(term: string, node: Record<string, any>) { return node.path.toLowerCase().includes(term.trim().toLowerCase()) }
watch(deptQuery, term => tree.value?.filter(term))
watch(query, () => { page.value = 1 })
function select(node: TreeNode | null) {
  selected.value = node?.id ?? null
  query.value = ''
  page.value = 1
}
function create(person: Person) {
  const dept = person.departments.length === 1 ? company.value?.departments[person.departments[0]] : null
  emit('createAccount', person.name, dept?.name ?? null)
}
async function load(sync: boolean) {
  if (loading.value) return
  loading.value = true
  syncing.value = sync
  error.value = ''
  try {
    const { data } = await request<{data: {company: Company | null}}>({
      method: sync ? 'post' : 'get', url: '/api/access/directory' + (sync ? '/sync' : ''), timeout: 120000
    })
    company.value = data.data.company
    select(null)
    deptQuery.value = ''
    if (sync && company.value) {
      ElMessage.success(`已同步 ${company.value.departments.length} 个部门、${company.value.people.length} 名成员`)
      const pending = company.value.people.filter(p => !p.inactive && p.accountIssue).length
      if (pending) error.value = t('有 {p0} 名成员账号待核对，请检查飞书工号及读取权限。', { p0: pending })
      else if (!company.value.salesUpdated) error.value = t('全员同步成功，销售部门需核对，原销售分组未更改。')
    }
  } catch (e: any) {
    error.value = e.response?.data?.message || t('读取通讯录失败，请稍后重试')
  } finally { loading.value = syncing.value = false }
}
onMounted(() => load(false))
</script>

<style scoped>
.company { display: grid; grid-template-columns: 280px minmax(0,1fr); gap: 18px; min-height: 0; flex: 1; }
aside, section { display: flex; flex-direction: column; min-height: 0; padding: 20px; background: #fff; border-radius: 18px; border: 1px solid #e9eef5; box-shadow: 0 10px 28px -24px #334155; }
h2 { font-size: 16px; margin: 0; color: #0f172a; }
p, small { color: #64748b; font-size: 12px; margin: 5px 0 12px; }
.all, .node { font-size: 13px; background: transparent; color: #334155; border: 0; cursor: pointer; text-align: left; border-radius: 8px; padding: 9px; }
.all { display: flex; align-items: center; gap: 9px; margin: 10px 0 4px; font-weight: 600; }
.all b { display: grid; place-items: center; width: 22px; height: 22px; color: white; border-radius: 4px; background: #4b83ff; }
.node svg { flex-shrink: 0; }
.tree :deep(.el-tree-node__expand-icon:not(.is-leaf)) { color: #64748b; }
.tree { min-height: 0; flex: 1; overflow: auto; }
.tree :deep(.el-tree-node__content) { height: 33px; border-radius: 6px; }
.tree :deep(.el-tree-node__content:has(.active)), .all.active { background: #eff6ff; }
.node { display: flex; align-items: center; gap: 6px; width: 100%; min-width: 0; padding-left: 1px; }
.node span { overflow: hidden; text-overflow: ellipsis; }
.node small { margin: 0 0 0 auto; border-radius: 12px; padding: 0 7px; background: #f1f5f9; }
.active { color: #2563eb; font-weight: 600; }
header, footer, .tools, .name { display: flex; gap: 10px; align-items: center; }
header, footer { justify-content: space-between; flex-wrap: wrap; }
header { margin-bottom: 10px; }
footer { padding-top: 14px; }
.tools { max-width: 100%; flex-wrap: wrap; }
.tools .el-input { width: 206px; min-width: 100px; }
.path { line-height: 1.55; font-size: 13px; overflow-wrap: anywhere; }
.name { font-weight: 600; color: #1e293b; }
.name b { flex: none; display: grid; place-items: center; color: #2563eb; background: #eff6ff; width: 30px; height: 30px; border-radius: 50%; }
section :deep(.el-table) { flex: 1; min-height: 0; border-radius: 12px; border: 1px solid #edf2f7; }
section :deep(th.el-table__cell) { background: #f8fafc; color: #64748b; }
section .el-alert { flex-shrink: 0; margin-bottom: 10px; }
@media (max-width: 950px) {
  .company { grid-template-columns: minmax(0,1fr); grid-template-rows: 300px 560px; overflow: auto; }
}
</style>
