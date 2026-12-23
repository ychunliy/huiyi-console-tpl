<template>
  <div class="create-product" v-loading="loading">
    <el-alert v-if="accessError" :title="accessError" type="error" show-icon :closable="false" />

    <div v-for="section in sections" :key="section.title" class="form-section">
      <div class="section-title">{{ $t(section.title) }}</div>
      <div class="product-info">
        <div v-for="field in section.fields" :key="field.key" class="info-item" :class="{ 'info-item--full': field.type === 'textarea' }">
          <div class="item-label" :class="{ must: field.key === 'sku' || (field.key === 'product_name' && !allowEmptyName) }">{{ field.label }}</div>
          <div class="item-input">
            <el-select
              v-if="options[field.key]" v-model="formData[field.key]" clearable
              :placeholder="$t(field.placeholder || field.header)" :filterable="field.key === 'color'" :allow-create="field.key === 'color'"
            >
              <el-option v-for="option in options[field.key]" :key="option" :label="field.key === 'series' ? option : $t(option)" :value="option" />
            </el-select>
            <el-input
              v-else v-model="formData[field.key]" :type="field.type || 'text'"
              :autosize="field.type === 'textarea' ? { minRows: 2, maxRows: 8 } : false"
              :placeholder="field.placeholder ? $t(field.placeholder) : field.label"
            />
          </div>
        </div>
      </div>
    </div>

    <div v-if="imageTabList.length" class="form-section">
      <div class="section-title">{{ $t("产品图片") }}</div>

      <div class="extra-tabs">
        <div class="extra-tabs-nav">
          <div
            v-for="tab in imageTabList"
            :key="tab.key"
            class="extra-tab-item"
            :class="{ active: activeImageTab === tab.key }"
            @click="activeImageTab = tab.key"
          >
            {{ $t(tab.label) }}
          </div>
        </div>

        <div v-if="activeImageTab === 'product'" class="extra-tab-content">
          <el-upload
            :show-file-list="false"
            :http-request="handleProductUpload"
            accept=".jpg,.jpeg,.png,.webp"
            :before-upload="beforeImageUpload"
            multiple
          >
            <el-button type="primary">
              <el-icon style="margin-right: 4px;"><Plus /></el-icon>{{ $t("上传产品图片") }}
            </el-button>
          </el-upload>
          <ProductImages :images="productImages" :alt="$t('产品图片')" class="edit-images">
            <template #action="{ index }">
              <el-icon class="extra-image-remove" @click="removeProductImage(index)"><Close /></el-icon>
            </template>
            <template #empty><div class="upload-tip">{{ $t("暂未上传产品图片") }}</div></template>
          </ProductImages>
        </div>

        <div v-if="activeImageTab === 'brand'" class="extra-tab-content">
          <el-upload
            :show-file-list="false"
            :http-request="handleBrandUpload"
            accept=".jpg,.jpeg,.png,.webp"
            :before-upload="beforeImageUpload"
            multiple
          >
            <el-button type="primary">
              <el-icon style="margin-right: 4px;"><Plus /></el-icon>{{ $t("上传品牌包装图片") }}
            </el-button>
          </el-upload>
          <ProductImages :images="brandImages" :alt="$t('品牌包装图片')" class="edit-images">
            <template #action="{ index }">
              <el-icon class="extra-image-remove" @click="removeBrandImage(index)"><Close /></el-icon>
            </template>
            <template #empty><div class="upload-tip">{{ $t("暂未上传品牌包装图片") }}</div></template>
          </ProductImages>
        </div>
      </div>
    </div>

    <div class="product-actions">
      <el-button v-if="canSave" type="primary" :loading="isSubmitting" :disabled="loading || uploadsInProgress > 0" @click="handleSubmit">{{ $t("保存产品") }}</el-button>
      <el-button @click="router.push('/products')">{{ $t("取消") }}</el-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/i18n';

import { productSections, allKeys, productStatuses, imageMaxMB } from './fields'
import { ref, reactive, computed, onMounted, onUnmounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Plus, Close } from '@element-plus/icons-vue'
import request from '@/utils/request'
import ProductImages from './ProductImages.vue'
import { parseImageField } from './images'
import { getProductSeries } from '@/api/productSeries'
import { getProductFieldAccess, type ProductFieldAccess } from '@/api/productFieldAccess'

const router = useRouter()
const route = useRoute()
const productId = typeof route.query.id === 'string' ? route.query.id : undefined
const isSubmitting = ref(false)
const uploadsInProgress = ref(0)
const allowEmptyName = ref(false)
const loading = ref(true)
const access = ref<ProductFieldAccess>()
const accessError = ref('')
const canSave = computed(() => route.query.id ? access.value?.canEdit : access.value?.canCreate)
const canSee = (key: string) => !!canSave.value && !!access.value?.visible.includes(key)
let isUnmounted = false
const abortController = new AbortController()

const activeImageTab = ref('product')
const imageTabList = computed(() => [
  { label: '产品图片', key: 'product', field: 'product_image' },
  { label: '品牌包装图片', key: 'brand', field: 'brand_package_image' }
].filter(tab => canSee(tab.field)))

const seriesOptions = ref<string[]>([])

const fetchSeriesOptions = async () => {
  try {
    const res = await getProductSeries()
    if (res.data.code === 200) {
      seriesOptions.value = (res.data.data || []).map((s: { name: string }) => s.name)
    }
  } catch (error) {
    console.error('获取产品系列失败', error)
  }
}

const options = computed<Record<string, string[]>>(() => ({
  series: seriesOptions.value,
  product_status: productStatuses,
  color: ['黑色', '银色', '黑色/银色可选', '镀铬', '本色+黑色', '本色', '勃艮第酒红色', '牛油果绿', '石头灰'],
  product_supplying: ['供应中', '停产', '待上市']
}))

const productImages = ref<string[]>([])
const brandImages = ref<string[]>([])

const beforeImageUpload = (file: File) => {
  if (isSubmitting.value) return false
  const allowedTypes = ['image/jpeg', 'image/png', 'image/webp']
  if (!allowedTypes.includes(file.type)) {
    ElMessage.error(t("仅支持 jpg/png/webp 格式的图片"))
    return false
  }
  if (file.size > imageMaxMB * 1024 * 1024) {
    ElMessage.error(t("图片大小不能超过 {size}MB", { size: imageMaxMB }))
    return false
  }
  return true
}

const uploadImage = async (file: File, target: string[]) => {
  const fd = new FormData()
  fd.append('file', file)
  uploadsInProgress.value++
  try {
    const res = await request.post('/api/upload/image', fd, { timeout: 180000 })
    if (res.data.code === 200 && res.data.data?.url) {
      target.push(res.data.data.url)
      ElMessage.success(t('图片上传成功'))
    } else {
      ElMessage.error(res.data.message || t('图片上传失败'))
    }
  } catch {
    ElMessage.error(t('图片上传失败，请检查后端服务'))
  } finally {
    uploadsInProgress.value--
  }
}

const handleProductUpload = ({ file }: { file: File }) => uploadImage(file, productImages.value)
const handleBrandUpload = ({ file }: { file: File }) => uploadImage(file, brandImages.value)

const removeProductImage = (index: number) => {
  productImages.value.splice(index, 1)
}

const removeBrandImage = (index: number) => {
  brandImages.value.splice(index, 1)
}

const formData = reactive<Record<string, string>>({
  series: !route.query.id && typeof route.query.series === 'string' ? route.query.series : ''
})
const sections = computed(() => productSections(formData, canSave.value ? access.value?.visible ?? [] : []))

onMounted(async () => {
  try {
    const id = route.query.id
    if (id) {
      if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new Error('Invalid product id')
      const res = await request.get(`/api/products/${id}`, { signal: abortController.signal })
      if (isUnmounted) return
      const data = res.data.data
      access.value = res.data.access
      allowEmptyName.value = !data.product_name?.trim()
      for (const key of allKeys) if (canSee(key)) formData[key] = data[key] ?? ''
      productImages.value = parseImageField(data.product_image)
      brandImages.value = parseImageField(data.brand_package_image)
    } else {
      const permitted = await getProductFieldAccess()
      if (isUnmounted) return
      access.value = permitted
    }
    if (!canSave.value) accessError.value = t('没有相应的产品字段权限')
    activeImageTab.value = imageTabList.value[0]?.key ?? ''
    if (canSee('series')) void fetchSeriesOptions()
  } catch (error: unknown) {
    if (!isUnmounted) accessError.value = (error as { response?: { data?: { message?: string } } })
      .response?.data?.message || t('获取产品详情失败')
  } finally { loading.value = false }
})

onUnmounted(() => {
  isUnmounted = true
  abortController.abort()
})

const handleSubmit = async () => {
  if (!canSave.value || isSubmitting.value || loading.value || uploadsInProgress.value) return

  if (canSee('product_name') && !allowEmptyName.value && !formData.product_name?.trim()) {
    ElMessage.error(t("请输入产品名称"))
    return
  }
  if (canSee('sku') && !formData.sku?.trim()) {
    ElMessage.error(t("请输入SKU"))
    return
  }

  const id = productId
  try {
    isSubmitting.value = true

    const submitData: Record<string, string> = {}
    for (const key of allKeys) {
      if (!canSee(key) || key === 'product_image' || key === 'brand_package_image') continue
      const prop = key.replace(/_(\w)/g, (_, char) => char.toUpperCase())
      submitData[prop] = formData[key] ?? ''
    }
    if (canSee('product_image')) submitData.productImage = productImages.value.length ? JSON.stringify(productImages.value) : ''
    if (canSee('brand_package_image')) submitData.brandPackageImage = brandImages.value.length ? JSON.stringify(brandImages.value) : ''

    let response
    if (id) {
      response = await request.put(`/api/products/${id}`, submitData, {
        timeout: 10000
      })
    } else {
      response = await request.post('/api/products', submitData, {
        timeout: 10000
      })
    }

    if (response && response.data && response.data.code === 200) {
      ElMessage.success(t("保存成功！"))
      router.push('/products')
    } else {
      ElMessage.error(t("保存失败，响应异常"))
    }
  } catch (error) {
    console.error(error)
    if ((error as any).code === 'ECONNABORTED') {
      ElMessage.error(t("请求超时，请稍后重试"))
    } else {
      ElMessage.error((error as any).response?.data?.message || t("保存失败，请检查后端服务"))
    }
  } finally {
    isSubmitting.value = false
  }
}
</script>

<style lang="scss" scoped>
.create-product {
  padding: 20px;
  background: #fff;
  border-radius: 8px;
  color: #55585f;
}

.section-title {
  font-size: 16px;
  font-weight: 600;
  color: #0f172a;
  display: flex;
  align-items: center;
  height: 36px;
  padding: 0 0 0 12px;
  border-left: 3px solid #3b82f6;
  margin-bottom: 16px;
}

.form-section {
  margin-bottom: 32px;
}

.product-info {
  width: 100%;
  display: flex;
  flex-wrap: wrap;
  column-gap: 24px;

  .info-item {
    width: calc((100% - 48px) / 3);
    display: flex;
    align-items: flex-start;
    margin-bottom: 20px;

    &.info-item--full {
      width: 100%;
    }

    .item-label {
      width: 140px;
      font-weight: 500;
      text-align: right;
      padding-right: 12px;
      flex-shrink: 0;
      position: relative;
      line-height: 32px;

      &::after {
        content: ':';
      }

      &.must::before {
        content: '*';
        color: red;
        margin-right: 3px;
      }
    }

    .item-input {
      flex: 1;
      min-width: 0;

      :deep(.el-select) {
        width: 100%;
      }

      :deep(.el-input) {
        width: 100%;
      }

      :deep(.el-textarea) {
        width: 100%;
      }
    }
  }
}

.extra-tabs {
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  overflow: hidden;

  .extra-tabs-nav {
    display: flex;
    background: #f8fafc;
    border-bottom: 1px solid #e2e8f0;

    .extra-tab-item {
      padding: 0 20px;
      height: 36px;
      line-height: 36px;
      font-size: 14px;
      color: #64748b;
      cursor: pointer;
      position: relative;
      transition: all 0.2s;

      &:hover {
        color: #3b82f6;
      }

      &.active {
        color: #3b82f6;
        font-weight: 600;
        background: #fff;

        &::after {
          content: '';
          position: absolute;
          bottom: -1px;
          left: 0;
          right: 0;
          height: 2px;
          background: #3b82f6;
        }
      }
    }
  }

  .extra-tab-content {
    padding: 20px;
    background: #fff;
    min-height: 200px;
  }
}

.edit-images {
  --image-size: 100px;
  margin-top: 12px;

  .extra-image-remove {
    position: absolute;
    top: 2px;
    right: 2px;
    font-size: 14px;
    color: #fff;
    background: rgba(0, 0, 0, 0.5);
    border-radius: 50%;
    padding: 2px;
    cursor: pointer;

    &:hover {
      background: rgba(0, 0, 0, 0.8);
    }
  }
}

.upload-tip {
  font-size: 13px;
  color: #94a3b8;
}

.product-actions {
  margin-top: 24px;
  display: flex;
  gap: 12px;
}
</style>
