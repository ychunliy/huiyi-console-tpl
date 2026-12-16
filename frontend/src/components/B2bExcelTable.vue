<template>
  <div class="excel-view">
    <div class="excel-caption">
      <span>Excel 明细 · {{ total.toLocaleString() }} 行 · {{ columns.length }} 个字段</span>
      <span v-if="!orderId">字段和行序与导入文件一致，可左右滚动查看全部列</span>
    </div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <el-table v-loading="loading" :data="rows" height="530" style="width:100%" @row-dblclick="openOrder">
      <el-table-column label="序号" width="70" fixed="left" align="center">
        <template #default="{ $index }">{{ (orderId ? 0 : (page - 1) * pageSize) + $index + 1 }}</template>
      </el-table-column>
      <el-table-column v-for="column in columns" :key="column.key" :label="column.label"
        :min-width="width(column)" :align="['doc_type', 'status'].includes(column.key) ? 'center' : column.numeric ? 'right' : 'left'" show-overflow-tooltip>
        <template #default="{ row }">
          <el-tag v-if="column.key === 'doc_type' && cell(row, column.label)" :type="docTypeTagType(cell(row, column.label))" effect="light" size="small">{{ cell(row, column.label) }}</el-tag>
          <el-tag v-else-if="column.key === 'status' && cell(row, column.label)" :type="cell(row, column.label) === '已核准' ? 'success' : 'info'" effect="light" size="small">{{ cell(row, column.label) }}</el-tag>
          <span v-else class="source-cell" :class="{ 'is-amount': ['tax_amount', 'sales_fx_amount', 'sales_local_amount', 'local_amount'].includes(column.key) }" :title="cell(row, column.label)">{{ displayCell(row, column) }}</span>
        </template>
      </el-table-column>
    </el-table>
    <el-pagination v-if="!orderId" v-model:current-page="page" v-model:page-size="pageSize"
      :page-sizes="[20, 50, 100, 200]" :total="total" layout="total, sizes, prev, pager, next, jumper"
      @size-change="page = 1; load()" @current-change="load" />
    <details v-if="!orderId && files.length" class="source-totals">
      <summary>查看 Excel 原表合计</summary>
      <section v-for="file in files" :key="file.hash">
        <strong>{{ file.name }}</strong>
        <template v-for="sheet in file.sheets" :key="sheet.name">
          <div class="sheet-name">{{ sheet.name }} · {{ sheet.rows.toLocaleString() }} 行明细</div>
          <div v-for="footer in sheet.totals" :key="footer.row" class="totals-grid">
            <template v-for="(value, index) in footer.values" :key="index">
              <div v-if="value !== null && value !== ''"><span>{{ sheet.headers[index] }}</span><b>{{ value }}</b></div>
            </template>
          </div>
        </template>
      </section>
    </details>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { locale } from '@/i18n'
import { useRouter } from 'vue-router'
import { getB2bExcelRows, getB2bOrderDetail, type B2bOrderListParams, type B2bExcelColumn, type B2bSourceRow, type B2bSourceFile } from '@/api/b2bOrder'
const props = defineProps<{ filters?: B2bOrderListParams; orderId?: string | number; revision?: number }>()
const router = useRouter()
const columns = ref<B2bExcelColumn[]>([]), rows = ref<B2bSourceRow[]>([]), files = ref<B2bSourceFile[]>([])
const total = ref(0), page = ref(1), pageSize = ref(50), loading = ref(false), error = ref('')
let requestId = 0
async function load() {
  const id = ++requestId; loading.value = true; error.value = ''
  try {
    const { data: response } = props.orderId
      ? await getB2bOrderDetail(props.orderId)
      : await getB2bExcelRows({ ...props.filters, page: page.value, pageSize: pageSize.value })
    if (id !== requestId) return
    if (response.code !== 200) throw new Error(response.message || '读取 Excel 明细失败')
    columns.value = response.data.columns || []
    rows.value = props.orderId ? response.data.items : response.data.list
    total.value = props.orderId ? rows.value.length : Number(response.data.total)
    files.value = response.data.files || []
  } catch (e: any) { if (id === requestId) error.value = e?.response?.data?.message || e.message }
  finally { if (id === requestId) loading.value = false }
}
function cell(row: B2bSourceRow, label: string) {
  const source = row.source
  if (!source) return ''
  const index = source.headers.indexOf(label)
  const value = (source.displayValues || source.values)[index]
  return value === null || value === undefined ? '' : String(value)
}
function displayCell(row: B2bSourceRow, column: B2bExcelColumn) {
  const value = cell(row, column.label)
  if (!value || !column.numeric || ['quantity', 'gross_profit_rate'].includes(column.key)) return value
  const amount = Number(value)
  return Number.isFinite(amount) ? amount.toLocaleString(locale.value, { minimumFractionDigits: 2, maximumFractionDigits: 14 }) : value
}
function docTypeTagType(value: string): 'success' | 'warning' | 'info' | 'primary' | 'danger' {
  const types = { 标准订单: 'success', 非标订单: 'warning', 样板订单: 'info', 外采订单: 'primary', 模具订单: 'danger', GR订单: 'success' } as const
  return types[value as keyof typeof types] || 'info'
}
function width(column: B2bExcelColumn) {
  if (['remark','address','material_name'].includes(column.key)) return 280
  if (column.key === 'customer') return 240
  if (['order_no','document_no','purchase_order_no','material_no'].includes(column.key)) return 185
  if (column.numeric) return Math.max(150, column.label.length * 14)
  if (['biz_date','created_time'].includes(column.key)) return 185
  return Math.max(115, column.label.length * 15)
}
function openOrder(row: B2bSourceRow) { if (!props.orderId) router.push(`/b2b-orders/${row.order_id}`) }
watch(() => [props.filters, props.orderId, props.revision], () => { page.value = 1; load() }, { deep:true, immediate:true })
</script>

<style scoped>
.excel-view { min-width: 0; }
.excel-caption { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; font-size: 13px; color: #64748b; margin-bottom: 12px; }
.source-cell { display: block; line-height: 21px; overflow: hidden; white-space: pre; text-overflow: ellipsis; }
.source-cell.is-amount { font-weight: 700; color: #0f172a; }
:deep(.el-table) {
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid #f1f5f9;
  --el-table-border-color: #f1f5f9;
  --el-table-row-hover-bg-color: #f8fafc;
}
:deep(.el-table th.el-table__cell) { height: 42px; background: #f8fafc; color: #64748b; font-size: 13px; font-weight: 600; border-bottom: 1px solid #e2e8f0; }
:deep(.el-table td.el-table__cell) { height: 56px; padding: 12px 0; background: #fff; color: #334155; font-size: 14px; }
:deep(.el-table .el-table__row) { cursor: pointer; }
:deep(.el-table .el-table__row:hover > td.el-table__cell) { background: #f8fafc; }
:deep(.el-tag) { border-radius: 8px; }
.el-pagination { margin-top: 18px; justify-content: flex-end; flex-wrap: wrap; }
.source-totals { margin-top: 22px; padding: 16px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; font-size: 13px; }
.source-totals summary { cursor: pointer; color: #2563eb; }
.source-totals section { margin-top: 18px; }
.sheet-name { color: #64748b; margin: 8px 0; }
.totals-grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(230px,1fr)); gap: 12px; }
.totals-grid div { display: flex; flex-direction: column; gap: 6px; }
.totals-grid span { color: #64748b; }
.totals-grid b { overflow-wrap: anywhere; }
</style>
