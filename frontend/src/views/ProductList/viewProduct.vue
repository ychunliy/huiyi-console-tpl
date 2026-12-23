<template>
  <div class="view-product" v-loading="loading">
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />

    <div v-for="section in sections" :key="section.title" class="form-section">
      <div class="section-title">{{ $t(section.title) }}</div>
      <div class="product-info">
        <div v-for="field in section.fields" :key="field.key" class="info-item" :class="{ 'info-item--full': field.type === 'textarea' }">
          <div class="item-label" :class="{ must: field.key === 'sku' || field.key === 'product_name' }">{{ field.label }}</div>
          <div class="item-value">
            <span>{{ field.key === 'product_status' && productData.product_status ? $t(productData.product_status) : displayValue(productData[field.key]) }}</span>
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
          <ProductImages :images="productData.product_image" :alt="$t('产品图片')">
            <template #empty><div class="plain-text">{{ $t("暂无产品图片") }}</div></template>
          </ProductImages>
        </div>

        <div v-if="activeImageTab === 'brand'" class="extra-tab-content">
          <ProductImages :images="productData.brand_package_image" :alt="$t('品牌包装图片')">
            <template #empty><div class="plain-text">{{ $t("暂无品牌包装图片") }}</div></template>
          </ProductImages>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { productSections, displayValue } from './fields'
import { ref, computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import request from '@/utils/request'
import ProductImages from './ProductImages.vue'
import { t } from '@/i18n'

const route = useRoute()
const loading = ref(false)
const error = ref('')

const activeImageTab = ref('product')
const imageTabList = computed(() => [
  { label: '产品图片', key: 'product', field: 'product_image' },
  { label: '品牌包装图片', key: 'brand', field: 'brand_package_image' }
].filter(tab => visible.value.includes(tab.field)))

const productData = ref<Record<string, string>>({})
const visible = ref<string[]>([])
const sections = computed(() => productSections(productData.value, visible.value))

watch(() => route.query.id, async (id, _previous, onCleanup) => {
  error.value = ''
  productData.value = {}
  visible.value = []
  if (typeof id !== 'string' || !/^\d+$/.test(id)) { loading.value = false; return }
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  loading.value = true
  try {
    const res = await request.get(`/api/products/${id}`, { signal: controller.signal })
    if (!controller.signal.aborted && res.data.code === 200 && res.data.data) {
      productData.value = res.data.data
      visible.value = res.data.access?.visible ?? []
      activeImageTab.value = imageTabList.value[0]?.key ?? ''
    }
  } catch (err: unknown) {
    if (!controller.signal.aborted) error.value = (err as { response?: { data?: { message?: string } } })
      .response?.data?.message || t('获取产品详情失败')
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}, { immediate: true })
</script>

<style lang="scss" scoped>
.view-product {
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
  margin-bottom: 24px;
}

.product-info {
  width: 100%;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;

  .info-item {
    display: flex;
    border: 1px solid #d9dde3;
    border-radius: 6px;
    overflow: hidden;

    &.info-item--full {
      grid-column: 1 / -1;
      .item-label { width: 25%; }
      .item-value { width: 75%; text-align: left; justify-content: flex-start; }
    }

    .item-label {
      width: 50%;
      text-align: center;
      padding: 10px 8px;
      font-weight: 600;
      color: #8A92A0;
      background: #F5F7FA;
      line-height: 1.5;
      display: flex;
      align-items: center;
      justify-content: center;

      &::after {
        content: ':';
        margin-left: 2px;
      }

      &.must::before {
        content: '*';
        color: #e74c3c;
        margin-right: 3px;
      }
    }

    .item-value {
      width: 50%;
      text-align: center;
      padding: 8px;
      background: #fff;
      color: #151515;
      display: flex;
      align-items: center;
      justify-content: center;

      span {
        white-space: pre-wrap;
        word-break: break-all;
        line-height: 1.5;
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

.plain-text {
  font-size: 14px;
  color: #303133;
  line-height: 1.6;
  white-space: pre-wrap;
}
</style>
