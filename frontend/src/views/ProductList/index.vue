<template>
  <div class="container">

    <div class="search-area">
      <el-button v-if="access?.canCreate" type="primary" @click="handleClick">
        <el-icon style="margin-right: 4px;"><Plus /></el-icon>
        {{ $t("添加产品") }}
      </el-button>
      <el-button v-if="canExport" @click="handleExport">
        <el-icon style="margin-right: 4px;"><Download /></el-icon>
        {{ $t("导出Excel") }}
      </el-button>
      <el-input
        v-if="searchLabel"
        v-model="searchKeyword"
        :placeholder="searchLabel" :aria-label="searchLabel"
        class="search-input"
        @keyup.enter="handleSearch"
      >
        <template #append>
          <el-button @click="handleSearch">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="11" cy="11" r="8"></circle>
              <path d="m21 21-4.35-4.35"></path>
            </svg>
          </el-button>
        </template>
      </el-input>
      <el-select v-if="canSee('series')" v-model="filterSeries" :placeholder='$t("全部系列")'" clearable class="series-filter" @change="handleSearch">
        <el-option v-for="s in seriesOptions" :key="s" :label="s" :value="s"></el-option>
      </el-select>
      <el-select v-if="canSee('product_status')" v-model="filterStatus" :placeholder="$t('产品状态')" :aria-label="$t('产品状态')"
        clearable class="status-filter" @change="handleSearch">
        <el-option v-for="status in productStatuses" :key="status" :label="$t(status)" :value="status" />
      </el-select>
      <PriceFilter v-if="priceCurrencies.length" v-model="priceFilter" :currencies="priceCurrencies" @change="handleSearch" />
      <el-button v-if="access?.canManageSeries" @click="seriesDialogVisible = true">
        <el-icon style="margin-right: 4px;"><Setting /></el-icon>
        {{ $t("管理系列") }}
      </el-button>
    </div>

    <el-empty v-if="access && !access.visible.length" :description="$t('当前账号没有可查看的产品字段')" />
    <div v-else class="table-container">
      <el-table
        :key="filterSeries" :data="tableData" style="width: 100%" height="calc(100vh - 230px)"
        :tooltip-options="{ popperClass: 'product-cell-tooltip' }"
        v-loading="loading" stripe scrollbar-always-on
      >
        <el-table-column
          v-for="field in columns" :key="field.key" :prop="field.key" :label="field.label"
          :fixed="field.key === 'sku' ? 'left' : false" :width="field.width"
          :align="field.type === 'image' ? 'center' : field.numeric ? 'right' : 'left'"
          :show-overflow-tooltip="field.type !== 'image' && field.key !== 'product_code'"
        >
          <template #default="{ row }">
            <ProductImages
              v-if="field.type === 'image'" compact :alt="field.label"
              :images="row[field.key]"
            />
            <el-tag v-else-if="field.key === 'series' && row.series" :type="getSeriesTagType(row.series)">{{ row.series }}</el-tag>
            <el-tag v-else-if="field.key === 'product_status' && row.product_status" :type="getStatusType(row.product_status)">
              {{ $t(row.product_status) }}
            </el-tag>
            <template v-else>{{ displayValue(row[field.key]) }}</template>
          </template>
        </el-table-column>
        <el-table-column fixed="right" :label='$t("操作")' width="150" align="center">
          <template #default="{ row }">
            <span class="op-link" @click="handleView(row.id)">{{ $t("查看") }}</span>
            <span v-if="access?.canEdit" class="op-link" @click="handleEdit(row.id)">{{ $t("编辑") }}</span>
            <span v-if="access?.canDelete" class="op-link op-link--danger" @click="handleDelete(row.id)">{{ $t("删除") }}</span>
          </template>
        </el-table-column>
      </el-table>

      <div class="table-page">
        <el-pagination
          background
          layout="prev, pager, next"
          :total="total"
          :page-size="pageSize"
          :current-page="currentPage"
          @current-change="handlePageChange"
        />
      </div>
    </div>

    <el-dialog v-model="seriesDialogVisible" :title='$t("产品系列管理")' width="480px" @closed="newSeriesName = ''">
      <div class="series-add">
        <el-input
          v-model="newSeriesName"
          :placeholder='$t("输入新系列名称，如 MM系列")'
          maxlength="50"
          @keyup.enter="handleAddSeries"
        />
        <el-button type="primary" :loading="seriesAdding" @click="handleAddSeries">{{ $t("添加") }}</el-button>
      </div>
      <div class="series-list" v-loading="seriesLoading">
        <div v-for="s in seriesList" :key="s.id" class="series-row">
          <div class="series-info">
            <template v-if="editingId === s.id">
              <el-input
                v-model="editingName"
                size="small"
                maxlength="50"
                style="width: 160px"
                @keyup.enter="handleSaveEdit"
                @keyup.escape="editingId = null"
                ref="editInputRef"
              />
              <el-button link type="success" @click="handleSaveEdit">{{ $t("保存") }}</el-button>
              <el-button link @click="editingId = null">{{ $t("取消") }}</el-button>
            </template>
            <template v-else>
              <el-tag :type="getSeriesTagType(s.name)">{{ s.name }}</el-tag>
              <span class="series-count">{{ s.productCount }} {{ $t("个产品") }}</span>
            </template>
          </div>
          <template v-if="editingId !== s.id">
            <el-button link type="primary" @click="startEditSeries(s)">{{ $t("编辑") }}</el-button>
            <el-button link type="danger" @click="handleDeleteSeries(s)">{{ $t("删除") }}</el-button>
          </template>
        </div>
        <el-empty v-if="!seriesLoading && !seriesList.length" :description='$t("暂无系列")' :image-size="60" />
      </div>
    </el-dialog>
  </div>
</template>

<script lang="ts" setup>
import { t } from '@/i18n';

import { ref, computed, nextTick, onMounted } from 'vue'
import { productColumns, displayValue, productStatuses } from './fields'
import { useRouter } from 'vue-router'
import { ElMessageBox, ElMessage } from 'element-plus'
import { Plus, Download, Setting } from '@element-plus/icons-vue'
import ProductImages from './ProductImages.vue'
import PriceFilter, { type Currency, type PriceRange } from './PriceFilter.vue'
import { getProductFieldAccess, type ProductFieldAccess } from '@/api/productFieldAccess'
import request, { downloadFile } from '@/utils/request'
import {
  getProductSeries,
  addProductSeries,
  editProductSeries,
  deleteProductSeries,
  type ProductSeries
} from '@/api/productSeries'

const router = useRouter()
const loading = ref(false)
const tableData = ref<any[]>([])
const searchKeyword = ref('')
const filterSeries = ref('')
const filterStatus = ref('')
const priceFilter = ref<PriceRange>()
const total = ref(0)
const pageSize = ref(10)
const currentPage = ref(1)

const access = ref<ProductFieldAccess>()
const canSee = (key: string) => !!access.value?.visible.includes(key)
const columns = computed(() => productColumns(filterSeries.value).filter(field => canSee(field.key)))
const canExport = computed(() => columns.value.some(field => access.value?.download.includes(field.key)))
const searchLabel = computed(() => canSee('product_name')
  ? t(canSee('sku') ? '请输入产品名称或SKU搜索' : '请输入产品名称')
  : canSee('sku') ? t('请输入SKU') : '')
const priceFields: Record<Currency, string> = { CNY: 'china_retail_price', USD: 'usd_price', EUR: 'eur_price' }
const priceCurrencies = computed(() => (Object.keys(priceFields) as Currency[]).filter(code => canSee(priceFields[code])))

const seriesOptions = ref<string[]>([])
const seriesList = ref<ProductSeries[]>([])
const seriesDialogVisible = ref(false)
const seriesLoading = ref(false)
const seriesAdding = ref(false)
const newSeriesName = ref('')
const editingId = ref<number | null>(null)
const editingName = ref('')
const editInputRef = ref()

const fetchSeries = async () => {
  seriesLoading.value = true
  try {
    const res = await getProductSeries()
    if (res.data.code === 200) {
      seriesList.value = res.data.data || []
      seriesOptions.value = seriesList.value.map((s) => s.name)
      if (filterSeries.value && !seriesOptions.value.includes(filterSeries.value)) {
        filterSeries.value = ''
      }
    }
  } catch (error) {
    console.error('获取产品系列失败', error)
  } finally {
    seriesLoading.value = false
  }
}

const handleAddSeries = async () => {
  const name = newSeriesName.value.trim()
  if (!name) {
    ElMessage.warning(t("请输入系列名称"))
    return
  }
  seriesAdding.value = true
  try {
    const res = await addProductSeries(name)
    if (res.data.code === 200) {
      ElMessage.success(t("添加成功"))
      newSeriesName.value = ''
      await fetchSeries()
    } else {
      ElMessage.error(res.data.message || t("添加失败"))
    }
  } catch (error: any) {
    ElMessage.error(error?.response?.data?.message || t("添加失败"))
  } finally {
    seriesAdding.value = false
  }
}

const startEditSeries = async (s: ProductSeries) => {
  editingId.value = s.id
  editingName.value = s.name
  await nextTick()
  editInputRef.value?.focus?.()
  // 选中文本方便直接替换
  const inputEl = editInputRef.value?.input as HTMLInputElement | undefined
  if (inputEl) inputEl.select()
}

const handleSaveEdit = async () => {
  const id = editingId.value
  const name = editingName.value.trim()
  if (!id) return
  if (!name) {
    ElMessage.warning(t("系列名称不能为空"))
    return
  }
  try {
    const res = await editProductSeries(id, name)
    if (res.data.code === 200) {
      const cascade = res.data.data?.cascadeProducts ?? 0
      ElMessage.success(cascade > 0 ? t("修改成功，已同步更新 {p0} 个产品", {p0: cascade}) : t("修改成功"))
      editingId.value = null
      await fetchSeries()
      fetchProducts()
    } else {
      ElMessage.error(res.data.message || t("修改失败"))
    }
  } catch (error: any) {
    ElMessage.error(error?.response?.data?.message || t("修改失败"))
  }
}

const handleDeleteSeries = (series: ProductSeries) => {
  ElMessageBox.confirm(
    t("确定删除系列「{p0}」吗？", {p0: series.name}),
    t("提示"),
    { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' }
  ).then(async () => {
    try {
      const res = await deleteProductSeries(series.id)
      if (res.data.code === 200) {
        ElMessage.success(t("删除成功"))
        await fetchSeries()
        if (filterSeries.value === series.name) {
          filterSeries.value = ''
          handleSearch()
        }
      }
    } catch (error: any) {
      ElMessage.error(error?.response?.data?.message || t("删除失败"))
    }
  }).catch(() => {})
}

const SERIES_TAG_TYPES = ['primary', 'warning', 'success', 'info', 'danger'] as const

const getStatusType = (status: string) => {
  const map: Record<string, typeof SERIES_TAG_TYPES[number]> = {
    '在线产品': 'success',
    '未在线产品': 'info',
    '清货待下架': 'warning',
    '强制淘汰': 'danger',
    '下架': 'danger',
    '可定制': 'info'
  }
  return map[status] || 'info'
}

const getSeriesTagType = (series: string) => {
  const map: Record<string, typeof SERIES_TAG_TYPES[number]> = {
    '单品系列': 'primary',
    'MS系列': 'warning',
    'MT系列': 'success',
    'MW系列': 'warning',
    'M66系列': 'danger',
    'ST06双向充系列': 'info',
    'CZ车载支架系列': 'success',
    'GT运动相机系列': 'info'
  }
  if (map[series] !== undefined) return map[series]
  // 新增系列按顺序循环取色
  const idx = seriesOptions.value.indexOf(series)
  return SERIES_TAG_TYPES[(idx >= 0 ? idx : 0) % SERIES_TAG_TYPES.length]
}

const handleView = (id: number) => {
  router.push(`/viewProduct?id=${id}`)
}

const handleEdit = (id: number) => {
  router.push(`/creatProduct?id=${id}`)
}

const handleClick = () => {
  router.push({ path: '/creatProduct', query: filterSeries.value ? { series: filterSeries.value } : {} })
}

const productFilters = () => {
  const params = new URLSearchParams()
  if (searchLabel.value && searchKeyword.value) params.set('keyword', searchKeyword.value)
  if (canSee('series') && filterSeries.value) params.set('series', filterSeries.value)
  if (canSee('product_status') && filterStatus.value) params.set('productStatus', filterStatus.value)
  if (priceFilter.value && priceCurrencies.value.includes(priceFilter.value.currency)) {
    const { currency, minPrice, maxPrice } = priceFilter.value
    params.set('currency', currency)
    if (minPrice) params.set('minPrice', minPrice)
    if (maxPrice) params.set('maxPrice', maxPrice)
  }
  return params
}

const handleExport = async () => {
  try {
    await downloadFile(`/api/export/products?${productFilters()}`, '产品列表.xlsx')
    ElMessage.success(t("导出成功"))
  } catch {
    ElMessage.error(t("导出失败"))
  }
}

const handleSearch = () => {
  currentPage.value = 1
  fetchProducts()
}

const handlePageChange = (page: number) => {
  currentPage.value = page
  fetchProducts()
}

let latestRequest = 0
const fetchProducts = async (retryPermissions = true) => {
  const requestId = ++latestRequest
  loading.value = true
  try {
    const params = productFilters()
    params.append('page', currentPage.value.toString())
    params.append('pageSize', pageSize.value.toString())
    const res = await request.get(`/api/products?${params.toString()}`)
    if (requestId !== latestRequest) return
    if (res.data.code === 200 && res.data.data) {
      access.value = res.data.data.access
      tableData.value = res.data.data.list || []
      total.value = res.data.data.total || 0
    }
  } catch (error: unknown) {
    if (requestId !== latestRequest) return
    tableData.value = []
    total.value = 0
    if ((error as { response?: { status?: number } }).response?.status === 403 && retryPermissions) {
      try {
        const freshAccess = await getProductFieldAccess()
        if (requestId !== latestRequest) return
        access.value = freshAccess
        if (!searchLabel.value) searchKeyword.value = ''
        if (!canSee('series')) { filterSeries.value = ''; seriesOptions.value = [] }
        if (!canSee('product_status')) filterStatus.value = ''
        if (priceFilter.value && !priceCurrencies.value.includes(priceFilter.value.currency)) priceFilter.value = undefined
        currentPage.value = 1
        await fetchProducts(false)
        return
      } catch { access.value = undefined }
    }
    console.error('获取数据失败', error)
    ElMessage.error(t("获取产品列表失败"))
  } finally {
    if (requestId === latestRequest) loading.value = false
  }
}

const handleDelete = (id: number) => {
  ElMessageBox.confirm(
    t("确定要删除该产品吗？此操作无法撤销"),
    t("警告"),
    {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning',
    }
  ).then(async () => {
    try {
      const res = await request.delete(`/api/products/${id}`)
      if (res.data.code === 200) {
        ElMessage.success(t("删除产品成功"))
        fetchProducts()
      }
    } catch (error) {
      ElMessage.error(t("删除产品失败"))
    }
  }).catch(() => {
    ElMessage.info(t("已取消删除"))
  })
}

onMounted(async () => {
  await fetchProducts()
  if (canSee('series')) await fetchSeries()
})
</script>

<style lang="scss" scoped>
:global(.el-popper.product-cell-tooltip) {
  box-sizing: border-box;
  max-width: min(400px, calc(100vw - 24px));
  white-space: normal;
  overflow-wrap: anywhere;
}

.container {
  background: #fff;
  padding: 24px;
  border-radius: 18px;
  height: 100%;
  display: flex;
  flex-direction: column;
  box-shadow:
    0 1px 3px rgba(15, 23, 42, 0.04),
    0 20px 40px rgba(15, 23, 42, 0.04);
  border: 1px solid rgba(148, 163, 184, 0.12);
}

.search-area {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  align-items: center;
  margin-bottom: 20px;

  .el-button + .el-button { margin-left: 0; }

  .search-input {
    width: 240px;
  }

  .series-filter, .status-filter {
    width: 140px;
  }
}

.series-add {
  display: flex;
  gap: 10px;
  margin-bottom: 16px;
}

.series-list {
  max-height: 60vh;
  overflow-y: auto;
}

.series-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 4px;
  border-bottom: 1px dashed #e2e8f0;

  &:last-child {
    border-bottom: none;
  }
}

.series-info {
  display: flex;
  align-items: center;
  gap: 10px;
}

.series-count {
  font-size: 12px;
  color: #94a3b8;
}

.search-area {
  :deep(.el-button--primary) {
    border-radius: 8px;
    height: 34px;
    padding: 0 16px;
    background: linear-gradient(135deg, #3b82f6 0%, #60a5fa 100%);
    border: none;
    box-shadow: 0 8px 18px rgba(59, 130, 246, 0.2);
    transition: all 0.2s;

    &:hover {
      transform: translateY(-1px);
      box-shadow: 0 12px 24px rgba(59, 130, 246, 0.3);
    }
  }

  :deep(.el-input-group) {
    border-radius: 12px;
    overflow: hidden;
    box-shadow: 0 0 0 1px #e2e8f0;
    transition: box-shadow 0.2s;

    &:hover,
    &:focus-within {
      box-shadow: 0 0 0 1px #60a5fa;
    }

    .el-input__wrapper {
      border-radius: 0;
      box-shadow: none !important;
    }

    .el-input-group__append {
      background: #f1f5f9;
      border: none;
      border-radius: 0;
      box-shadow: none;
      padding: 0 18px;

      .el-button {
        border: none;
        background: transparent;
        color: #64748b;
        padding: 0;
        height: 100%;

        svg {
          width: 20px;
          height: 20px;
        }

        &:hover {
          color: #3b82f6;
          background: transparent;
        }
      }
    }
  }

  :deep(.el-select .el-input__wrapper) {
    border-radius: 12px;
    box-shadow: 0 0 0 1px #e2e8f0 inset;
    transition: all 0.2s;

    &:hover {
      box-shadow: 0 0 0 1px #60a5fa inset;
    }
  }
}

.table-container {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow-x: auto;

  :deep(.el-table) {
    border-radius: 14px;
    overflow: hidden;
    border: 1px solid #f1f5f9;

    th.el-table__cell .cell { white-space: pre-line; }

    th.el-table__cell {
      background: #f8fafc;
      color: #64748b;
      font-weight: 600;
      font-size: 13px;
      border-bottom: 1px solid #e2e8f0;
    }

    td.el-table__cell {
      color: #334155;
      font-size: 14px;
    }

    .el-table__body tr:nth-child(even) > td {
      background: #f8fafc;
    }

    .el-table__body tr:nth-child(even):hover > td {
      background: #f1f5f9;
    }

    .el-table__row:hover > td {
      background: #f8fafc;
    }

    .el-tag {
      border-radius: 8px;
      padding: 0 10px;
      font-weight: 600;
    }

    .op-link {
      font-weight: 400;
      cursor: pointer;
      color: #3b82f6;
      margin-right: 12px;
      &:hover { color: #2563eb !important; }
      &--danger { color: #ef4444; &:hover { color: #dc2626 !important; } }
    }
  }

  :deep(.el-pagination) {
    .el-pager li {
      border-radius: 10px;
      font-weight: 600;
    }

    .btn-prev, .btn-next {
      border-radius: 10px;
    }
  }

  .table-page {
    display: flex;
    justify-content: center;
    margin-top: auto;
    margin-bottom: 0;
    padding-top: 20px;
  }
}
</style>
