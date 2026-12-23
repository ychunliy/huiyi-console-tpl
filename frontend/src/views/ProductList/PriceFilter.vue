<template>
  <el-popover ref="popover" trigger="click" placement="bottom-start" :width="320" @show="open">
    <template #reference>
      <el-button class="price-filter" plain>
        {{ label }}<el-icon class="el-icon--right"><ArrowDown /></el-icon>
      </el-button>
    </template>
    <form class="price-panel" @submit.prevent="apply" @keydown.esc="popover?.hide()">
      <div class="price-caption">{{ $t('币种') }}</div>
      <el-radio-group v-model="currency" :aria-label="$t('币种')" @change="clearBounds">
        <el-radio-button v-for="code in currencies" :key="code" :value="code">
          {{ symbols[code] }} {{ code }}
        </el-radio-button>
      </el-radio-group>
      <div class="price-caption">{{ $t('售价范围') }}</div>
      <div class="price-inputs">
        <el-input v-model.trim="minPrice" inputmode="decimal" :disabled="!currency"
          :placeholder="$t('最低价')" :aria-label="$t('最低价')" />
        <span>–</span>
        <el-input v-model.trim="maxPrice" inputmode="decimal" :disabled="!currency"
          :placeholder="$t('最高价')" :aria-label="$t('最高价')" />
      </div>
      <div v-if="error" class="price-error" role="alert">{{ error }}</div>
      <div class="price-actions">
        <el-button @click="reset">{{ $t('重置') }}</el-button>
        <el-button type="primary" native-type="submit" :disabled="!currency || (!minPrice && !maxPrice) || !!error">
          {{ $t('确定') }}
        </el-button>
      </div>
    </form>
  </el-popover>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowDown } from '@element-plus/icons-vue'
import { t } from '@/i18n'

const symbols = { CNY: '￥', USD: '$', EUR: '€' }
export type Currency = keyof typeof symbols
const props = defineProps<{ currencies: Currency[] }>()
export interface PriceRange { currency: Currency; minPrice: string; maxPrice: string }
const range = defineModel<PriceRange>()
const emit = defineEmits<{ change: [] }>()
const popover = ref<{ hide: () => void }>()
const currency = ref<Currency | ''>('')
const minPrice = ref('')
const maxPrice = ref('')

const label = computed(() => {
  if (!range.value) return t('售价范围')
  const { currency, minPrice, maxPrice } = range.value
  const bounds = minPrice && maxPrice ? `${minPrice} – ${maxPrice}` : minPrice ? `≥ ${minPrice}` : `≤ ${maxPrice}`
  return `${currency} ${bounds}`
})
const error = computed(() => {
  const min = minPrice.value, max = maxPrice.value
  if ([min, max].some(v => v && !/^\d{1,12}([.]\d{1,2})?$/.test(v))) return t('请输入有效售价（最多两位小数）')
  return min && max && Number(min) > Number(max) ? t('最低价不能高于最高价') : ''
})

// 未确认的输入不影响翻页或导出；不同币种之间不沿用之前的数值。
function open() {
  currency.value = range.value?.currency ?? (props.currencies.length === 1 ? props.currencies[0]! : '')
  minPrice.value = range.value?.minPrice ?? ''
  maxPrice.value = range.value?.maxPrice ?? ''
}
function clearBounds() {
  minPrice.value = maxPrice.value = ''
}
function apply() {
  if (!currency.value || !props.currencies.includes(currency.value) || (!minPrice.value && !maxPrice.value) || error.value) return
  range.value = { currency: currency.value, minPrice: minPrice.value, maxPrice: maxPrice.value }
  popover.value?.hide()
  emit('change')
}
function reset() {
  range.value = undefined
  popover.value?.hide()
  emit('change')
}
</script>

<style scoped lang="scss">
.price-filter { min-width: 116px; }
.price-panel {
  padding: 4px;
  .price-caption { margin-bottom: 8px; font-weight: 600; color: #334155; }
  .el-radio-group { display: flex; margin-bottom: 16px; }
  .el-radio-button { flex: 1; }
  :deep(.el-radio-button__inner) { width: 100%; padding-inline: 6px; }
  .price-inputs { display: flex; align-items: center; gap: 8px; color: #94a3b8; }
  .price-error { margin-top: 6px; font-size: 12px; color: var(--el-color-danger); }
  .price-actions { display: flex; justify-content: flex-end; margin-top: 16px; }
}
</style>
