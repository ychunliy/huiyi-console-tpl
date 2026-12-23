<template>
  <el-button type="primary" plain @click="show">{{ $t('B端销售组') }}</el-button>
  <el-dialog v-model="visible" :title="$t('B端销售组')" width="min(780px, 94vw)" append-to-body destroy-on-close>
    <div class="directory" v-loading="loading">
      <div class="sync-row">
        <span>{{ syncedAt ? $t('上次同步') + ' · ' + new Date(syncedAt).toLocaleString(locale) : $t('尚未同步飞书通讯录') }}</span>
        <el-button type="primary" :loading="loading" @click="refresh(true)">{{ $t('同步全公司') }}</el-button>
      </div>
      <p>{{ $t('MK 按已确认的分组核对姓名，GR 按飞书部门归组。同步将更新全公司通讯录，不更改账号和权限。') }}</p>
      <el-alert v-if="error" :title="error" type="warning" :closable="false" show-icon />
      <section v-for="group in groups" :key="group.name">
        <div class="group-head">
          <strong>{{ group.name }}</strong>
          <small>{{ group.pending ? $t('待同步') : group.members.length + ' ' + $t('人') }}</small>
          <template v-if="mode === 'departments'">
            <el-button v-if="!matches(group.name).length" link type="primary" @click="createGroup(group.name)">{{ $t('创建同名部门') }}</el-button>
            <small v-else>{{ departmentId(group.name) ? $t('已有同名部门') : $t('请核对重名或停用的部门') }}</small>
          </template>
        </div>
        <div v-if="group.members.length" class="members">
          <div v-for="member in group.members" :key="member.name" class="member">
            <span>{{ member.name }}</span>
            <small v-if="member.orderAliases?.length">U9：{{ member.orderAliases.join('、') }}</small>
            <small :class="{ warning: member.ambiguous || (syncedAt && !member.verified) }">{{ member.ambiguous ? $t('重名或跨组，待核对') : member.verified ? $t('飞书已核对') : syncedAt ? $t('飞书未匹配') : $t('人工分组') }}</small>
            <small v-if="member.sameNameAccount">{{ $t('已有同名账号，请核对') }}</small>
            <el-button v-else-if="mode === 'permissions' && !member.ambiguous" link type="primary" @click="createAccount(member.name, group.name)">{{ $t('开通账号') }}</el-button>
          </div>
        </div>
      </section>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { locale, t } from '@/i18n'
import request from '@/utils/request'

interface Member { name: string; ambiguous: boolean; verified: boolean; orderAliases?: string[]; sameNameAccount: boolean }
interface TeamDirectory { company: { salesUpdated: boolean } | null; syncedAt: string | null; groups: { name: string; pending: boolean; members: Member[] }[] }
const props = defineProps<{
  mode: 'departments' | 'permissions'
  departments: { id: number; name: string; status?: number }[]
}>()
const emit = defineEmits<{
  createGroup: [name: string]
  createAccount: [name: string, departmentId: number | null]
}>()
const visible = ref(false), loading = ref(false), error = ref('')
const groups = ref<TeamDirectory['groups']>([]), syncedAt = ref<string | null>(null)
const matches = (name: string) => props.departments.filter(dept => dept.name === name)
function departmentId(name: string) {
  const found = matches(name)
  return found.length === 1 && found[0].status === 1 ? found[0].id : null
}
function createGroup(name: string) {
  visible.value = false
  emit('createGroup', name)
}
function createAccount(name: string, team: string) {
  visible.value = false
  emit('createAccount', name, departmentId(team))
}
function show() {
  visible.value = true
  if (!loading.value) refresh(false)
}
async function refresh(sync: boolean) {
  loading.value = true
  error.value = ''
  try {
    const { data } = await request<{ data: TeamDirectory }>({
      method: sync ? 'post' : 'get', url: '/api/access/directory' + (sync ? '/sync' : ''), timeout: 120000
    })
    groups.value = data.data.groups
    syncedAt.value = data.data.syncedAt
    if (data.data.company && !data.data.company.salesUpdated) error.value = t('全员名单已同步，销售部门名称或成员需核对，销售组保留原名单。')
  } catch (e: any) {
    error.value = e.response?.data?.message || t('读取销售组失败，请稍后重试')
    if (!sync) { groups.value = []; syncedAt.value = null }
  } finally { loading.value = false }
}
</script>

<style scoped>
.directory { min-height: 130px; max-height: 65vh; overflow-y: auto; padding: 0 6px; }
.sync-row, .group-head, .member { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.sync-row { justify-content: space-between; }
p, small { color: #64748b; font-size: 12px; line-height: 1.6; }
section { border-top: 1px solid #e2e8f0; padding: 14px 0; }
strong { color: #1e293b; }
.group-head > :last-child:not(:nth-child(2)), .member .el-button { margin-left: auto; }
.members { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr)); gap: 6px; margin-top: 10px; }
.member { background: #f6f8fc; padding: 6px 10px; border-radius: 6px; min-height: 28px; }
.warning { color: #b45309; }
</style>
