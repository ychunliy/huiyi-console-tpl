<template>
  <div class="product-images" :class="{ compact }">
    <template v-if="sources.length">
      <div v-for="(image, i) in thumbnails" :key="image.index" class="image-item">
        <el-image
          :src="image.src" :alt="alt" fit="contain" :preview-src-list="urls"
          :initial-index="compact ? cover : i" preview-teleported hide-on-click-modal
          :show-progress="urls.length > 1" @error="nextCover"
        >
          <template #error><div class="no-image-placeholder">{{ $t('无图') }}</div></template>
        </el-image>
        <slot name="action" :index="image.index" />
      </div>
    </template>
    <slot v-else name="empty"><div class="no-image-placeholder">{{ $t('无图') }}</div></slot>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { baseURL } from '@/utils/request'
import { imageSources } from './images'

const props = defineProps<{ images: unknown; alt: string; compact?: boolean }>()
const sources = computed(() => imageSources(props.images, baseURL))
const urls = computed(() => sources.value.map(image => image.src))
const cover = ref(0)
const thumbnails = computed(() => props.compact ? sources.value.slice(cover.value, cover.value + 1) : sources.value)
watch(sources, () => { cover.value = 0 })
function nextCover() {
  if (props.compact && cover.value + 1 < sources.value.length) cover.value++
}
</script>

<style scoped lang="scss">
.product-images {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.image-item {
  position: relative;
  width: var(--image-size, 120px);
  height: var(--image-size, 120px);
  border-radius: 6px;
  overflow: hidden;
  border: 1px solid #e2e8f0;
  background: #fff;
}
.compact {
  --image-size: 44px;
  width: var(--image-size);
  height: var(--image-size);
  margin: auto;
  border-radius: 10px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);

  .image-item {
    border: none;
    border-radius: inherit;
  }
}
.el-image, .no-image-placeholder {
  width: 100%;
  height: 100%;
}
:deep(.el-image__inner) { cursor: zoom-in; }
.no-image-placeholder {
  display: grid;
  place-items: center;
  border-radius: inherit;
  background: #f1f5f9;
  color: #64748b;
  font-size: 11px;
  font-weight: 500;
}
</style>
