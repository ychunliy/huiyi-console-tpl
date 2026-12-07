<template>
  <section class="materials">
    <div class="page-heading">
      <div>
        <h2>{{ $t("素材管理") }}</h2>
        <p>{{ $t("上传、整理与发布品牌图片和视频，PC / H5 素材库共用一份数据。") }}</p>
      </div>
      <div>
        <el-button @click="scanOss(false)">{{ $t("导入 OSS 素材") }}</el-button
        ><el-button
          :loading="publishingAll"
          :disabled="!!busyId || loading"
          @click="publishAll"
          >{{ $t("全部发布") }}</el-button
        ><el-button type="primary" @click="open()">{{ $t("上传素材") }}</el-button>
      </div>
    </div>
    <el-alert v-if="error" :title="$t(error)" type="error" :closable="false" />
    <el-tabs
      v-model="kind"
      @tab-change="
        page = 1;
        load();
      "
    >
      <el-tab-pane :label='$t("全部素材")' name="" /><el-tab-pane
        :label='$t("Videos 视频")'
        name="video"
      /><el-tab-pane :label='$t("Images 图片")' name="image" />
    </el-tabs>
    <div class="tools">
      <el-input
        v-model="keyword"
        placeholder="Product / Series / Model / SKU"
        clearable
        @keyup.enter="
          page = 1;
          load();
        "
        @clear="
          page = 1;
          load();
        "
      />
      <el-select
        v-model="status"
        :placeholder='$t("全部发布状态")'
        clearable
        @change="
          page = 1;
          load();
        "
        ><el-option :label='$t("已发布")' value="published" /><el-option
          :label='$t("已下架")'
          value="draft"
      /></el-select>
      <el-button
        @click="
          page = 1;
          load();
        "
        >{{ $t("查询") }}</el-button
      ><el-button @click="load">{{ $t("刷新") }}</el-button>
    </div>
    <el-table
      v-loading="loading"
      :data="items"
      stripe
      border
      :empty-text='$t("暂无素材，请上传第一份素材")'
      class="metadata-table"
    >
      <el-table-column
        prop="name"
        :label='$t("Product / 素材名称")'
        min-width="300"
        fixed="left"
        show-overflow-tooltip
      />
      <el-table-column :label='$t("Source Type / 来源类型")' min-width="180"
        ><template #default="{ row }"
          ><div class="material-tags">
            <el-tag
              v-for="tag in row.sourceTypeTags"
              :key="tag"
              effect="light"
              >{{ tag }}</el-tag
            ><span v-if="!row.sourceTypeTags.length">—</span>
          </div></template
        ></el-table-column
      >
      <el-table-column :label='$t("Type / 内容类型")' min-width="155"
        ><template #default="{ row }"
          ><div class="material-tags">
            <el-tag
              v-for="tag in row.typeTags"
              :key="tag"
              type="warning"
              effect="light"
              >{{ tag }}</el-tag
            >
          </div></template
        ></el-table-column
      >
      <el-table-column :label='$t("Series / 系列")' min-width="145"
        ><template #default="{ row }"
          ><div class="material-tags">
            <el-tag
              v-for="tag in row.seriesTags"
              :key="tag"
              type="success"
              effect="light"
              >{{ tag }}</el-tag
            >
          </div></template
        ></el-table-column
      >
      <el-table-column :label='$t("Model / 型号")' min-width="145"
        ><template #default="{ row }"
          ><div class="material-tags">
            <el-tag v-for="tag in row.modelTags" :key="tag" effect="light">{{
              tag
            }}</el-tag>
          </div></template
        ></el-table-column
      >
      <el-table-column prop="sku" label="SKU" min-width="145"
        ><template #default="{ row }">{{
          row.sku || "—"
        }}</template></el-table-column
      >
      <el-table-column
        :label="$t(
          kind === 'video'
            ? $t('Video / 视频文件')
            : kind === 'image'
              ? $t('图片链接 / 文件')
              : $t('Video / 图片链接')
        )"
        min-width="300"
        show-overflow-tooltip
      >
        <template #default="{ row }"
          ><el-button
            link
            type="primary"
            class="file-link"
            @click="showPreview(row)"
            >{{ row.originalName || row.name }}</el-button
          ><span v-if="row.demo" class="demo-label">DEMO</span></template
        >
      </el-table-column>
      <el-table-column prop="platform" :label='$t("Platform / 平台")' min-width="145"
        ><template #default="{ row }">{{
          row.platform || "—"
        }}</template></el-table-column
      >
      <el-table-column
        prop="operatorName"
        :label='$t("操作人")'
        min-width="175"
        show-overflow-tooltip
        ><template #default="{ row }">{{
          row.operatorName || "—"
        }}</template></el-table-column
      >
      <el-table-column
        v-for="item in optionalFields.filter(
          (item) => !['sourceType', 'commercialUseStatus'].includes(item.field),
        )"
        :key="item.field"
        :label="$t(item.label)"
        min-width="185"
        ><template #default="{ row }"
          ><div class="material-tags">
            <el-tag v-for="tag in row[item.key]" :key="tag" effect="light">{{
              tag
            }}</el-tag
            ><span v-if="!row[item.key].length">—</span>
          </div></template
        ></el-table-column
      >
      <el-table-column
        prop="vehicleBrandModel"
        :label='$t("Vehicle Brand Model / 车辆型号")'
        min-width="230"
        show-overflow-tooltip
        ><template #default="{ row }">{{
          row.vehicleBrandModel || "—"
        }}</template></el-table-column
      >
      <el-table-column :label='$t("Commercial Use Status / 商用状态")' min-width="230"
        ><template #default="{ row }"
          ><div class="material-tags">
            <el-tag
              v-for="tag in row.commercialUseStatusTags"
              :key="tag"
              effect="light"
              >{{ tag }}</el-tag
            ><span v-if="!row.commercialUseStatusTags.length">—</span>
          </div></template
        ></el-table-column
      >
      <el-table-column
        prop="licenseTerm"
        :label='$t("License Term / 授权期限")'
        min-width="190"
        show-overflow-tooltip
        ><template #default="{ row }">{{
          row.licenseTerm || "—"
        }}</template></el-table-column
      >
      <el-table-column :label='$t("Status / 发布状态")' width="175"
        ><template #default="{ row }"
          ><el-tag :type="row.status === 'published' ? 'success' : 'info'">{{
            row.status === "published" ? $t("已发布") : $t("已下架")
          }}</el-tag></template
        ></el-table-column
      >
      <el-table-column :label='$t("操作")' width="210" fixed="right"
        ><template #default="{ row }"
          ><el-button link type="primary" @click="showPreview(row)"
            >{{ $t("预览") }}</el-button
          ><el-button link type="primary" @click="open(row)">{{ $t("编辑") }}</el-button
          ><el-button
            link
            type="primary"
            :disabled="!!busyId || publishingAll"
            @click="toggle(row)"
            >{{ row.status === "published" ? $t("下架") : $t("发布") }}</el-button
          ><el-button
            link
            type="danger"
            :disabled="!!busyId || publishingAll"
            @click="remove(row)"
            >{{ $t("删除") }}</el-button
          ></template
        ></el-table-column
      >
    </el-table>
    <p class="table-hint">
      {{ $t("左右滚动查看全部字段。系列使用固定选项，其他标签可多选和创建；操作人由系统自动记录。") }}
    </p>
    <el-pagination
      v-model:current-page="page"
      :page-size="12"
      :total="total"
      layout="total, prev, pager, next"
      @current-change="load"
    />
    <el-dialog
      v-model="importVisible"
      :title='$t("导入 OSS 素材")'
      width="min(620px, 94vw)"
      :close-on-click-modal="false"
      :close-on-press-escape="!importBusy"
      :show-close="!importBusy"
    >
      <p>
        {{ $t("导入来源：") }}<code>{{ importBucket || $t("读取中…") }}</code
        >{{ $t("。扫描") }} <code>Images/</code> {{ $t("和") }}
        <code>Videos/</code
        >{{ $t("。新记录初始为已下架，可在列表直接发布或全部发布，分类可稍后补充。") }}
      </p>
      <el-alert
        v-if="importError"
        :title="$t(importError)"
        type="error"
        :closable="false"
      />
      <div v-loading="importBusy" class="import-result">
        <p>
          {{ $t("已扫描") }} {{ importCounts.scanned }} {{ $t("项 · 已登记") }}
          {{ importCounts.alreadyImported }} {{ $t("项 · 已跳过") }}
          {{ importCounts.skipped }} {{ $t("项") }}
        </p>
        <p v-if="importStage === 'preview'">
          {{ $t("可导入") }} {{ importCounts.pending }} {{ $t("项") }}
        </p>
        <p v-if="importStage === 'done'">
          {{ $t("本次已导入") }} {{ importCounts.added }} {{ $t("条素材，状态为已下架") }}
        </p>
        <ul v-if="importSample.length">
          <li v-for="key in importSample" :key="key">{{ key }}</li>
        </ul>
      </div>
      <template #footer>
        <el-button :disabled="importBusy" @click="importVisible = false"
          >{{ $t("关闭") }}</el-button
        >
        <el-button
          v-if="importError"
          :disabled="importBusy"
          @click="scanOss(false)"
          >{{ $t("重新预览") }}</el-button
        >
        <el-button
          v-if="importStage === 'preview' && importCounts.pending"
          type="primary"
          @click="scanOss(true)"
          >{{ $t("导入素材") }}</el-button
        >
      </template>
    </el-dialog>
    <el-dialog
      v-model="visible"
      :title="editing ? $t('编辑素材') : $t('上传新素材')"
      width="700px"
      :close-on-click-modal="!saving"
      :close-on-press-escape="!saving"
      :show-close="!saving"
    >
      <el-form label-position="top" class="material-form">
        <el-form-item
          v-if="!editing"
          :label='$t("Video / 图片文件")'
          required
          class="full"
          ><input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
            :disabled="saving"
            @change="selectFile"
          /><small
            >{{ $t("默认单文件最大 200MB；推荐 MP4 视频，可兼容手机浏览器。") }}</small
          ></el-form-item
        >
        <el-form-item :label='$t("Product / 素材名称（自动生成）")' class="full"
          ><el-input
            :model-value="generatedName"
            type="textarea"
            :autosize="{ minRows: 2, maxRows: 5 }"
            readonly
            :placeholder='$t("选择下方字段后自动生成")'
          /><small
            >{{ $t("按下方字段顺序生成；空值跳过，多选用 + 连接。未填写字段时保留原名称。") }}</small
          ></el-form-item
        >
        <el-form-item :label='$t("Source Type / 来源类型")'
          ><el-select
            v-model="form.sourceTypeTags"
            multiple
            filterable
            allow-create
            default-first-option
            :multiple-limit="50"
            clearable
            :placeholder='$t("查找或创建选项")'
            ><el-option
              v-for="value in optionsFor(optionalFields[0])"
              :key="value"
              :label="value"
              :value="value" /></el-select
        ></el-form-item>
        <el-form-item :label='$t("Type / 内容类型")'
          ><el-select
            v-model="form.typeTags"
            multiple
            filterable
            allow-create
            default-first-option
            :multiple-limit="50"
            :placeholder='$t("查找或创建选项")'
            ><el-option
              v-for="value in types"
              :key="value"
              :label="value"
              :value="value" /></el-select
        ></el-form-item>
        <el-form-item :label='$t("Series / 系列")'
          ><el-select
            v-model="form.seriesTags"
            multiple
            filterable
            default-first-option
            :multiple-limit="6"
            :placeholder='$t("选择系列")'
            @keydown.enter.capture="guardSeriesSearch"
            @change="changeSeries"
            ><el-option
              v-for="value in SERIES_OPTIONS"
              :key="value"
              :label="value"
              :value="value" /><el-option
              v-for="value in legacySeries"
              :key="value"
              :label="value"
              :value="value"
              disabled /></el-select
        ></el-form-item>
        <el-form-item :label='$t("Model / 型号")'
          ><el-select
            v-model="form.modelTags"
            multiple
            filterable
            allow-create
            default-first-option
            :multiple-limit="50"
            :loading="optionsLoading"
            :placeholder='$t("查找或创建选项")'
            ><el-option
              v-for="value in models"
              :key="value"
              :label="value"
              :value="value" /></el-select
        ></el-form-item>
        <el-form-item label="SKU"
          ><el-input v-model="form.sku" maxlength="100" :placeholder='$t("输入 SKU")'
        /></el-form-item>
        <el-form-item :label='$t("Platform / 平台")'
          ><el-input
            v-model="form.platform"
            maxlength="100"
            :placeholder='$t("输入平台")'
        /></el-form-item>
        <el-form-item
          v-for="item in optionalFields.filter(
            (item) =>
              !['sourceType', 'commercialUseStatus'].includes(item.field),
          )"
          :key="item.field"
          :label="$t(item.label)"
          ><el-select
            v-model="form[item.key]"
            multiple
            filterable
            allow-create
            default-first-option
            :multiple-limit="50"
            clearable
            :placeholder='$t("查找或创建选项")'
            ><el-option
              v-for="value in optionsFor(item)"
              :key="value"
              :label="value"
              :value="value" /></el-select
        ></el-form-item>
        <el-form-item :label='$t("Vehicle Brand Model / 车辆型号")'
          ><el-input
            v-model="form.vehicleBrandModel"
            maxlength="100"
            :placeholder='$t("输入车辆型号")'
        /></el-form-item>
        <el-form-item :label='$t("Commercial Use Status / 商用状态")'
          ><el-select
            v-model="form.commercialUseStatusTags"
            multiple
            filterable
            allow-create
            default-first-option
            :multiple-limit="50"
            clearable
            :placeholder='$t("查找或创建选项")'
            ><el-option
              v-for="value in optionsFor(optionalFields[5])"
              :key="value"
              :label="value"
              :value="value" /></el-select
        ></el-form-item>
        <el-form-item :label='$t("License Term / 授权期限")'
          ><el-input
            v-model="form.licenseTerm"
            maxlength="200"
            :placeholder='$t("输入授权期限")'
        /></el-form-item>
        <el-form-item :label='$t("文件类型")'
          ><el-select v-model="form.kind" :disabled="!!editing || !!file"
            ><el-option :label='$t("图片 Images")' value="image" /><el-option
              :label='$t("视频 Videos")'
              value="video" /></el-select
        ></el-form-item>
        <div v-if="optionsError || metadataError" class="full options-warning">
          <span>{{ optionsError || metadataError }}</span
          ><el-button
            link
            type="primary"
            @click="
              loadProductOptions();
              loadMetadata();
            "
            >{{ $t("重新加载选项") }}</el-button
          >
        </div>
        <el-form-item :label='$t("Status / 发布状态")'
          ><el-select v-model="form.status"
            ><el-option :label='$t("已下架")' value="draft" /><el-option
              :label='$t("已发布")'
              value="published" /></el-select
        ></el-form-item>
        <el-progress
          v-if="saving && !editing"
          class="full"
          :percentage="progress"
        />
      </el-form>
      <template #footer
        ><el-button :disabled="saving" @click="visible = false">{{ $t("取消") }}</el-button
        ><el-button type="primary" :loading="saving" @click="save">{{
          form.status === "published" ? $t("保存并发布") : $t("保存")
        }}</el-button></template
      >
    </el-dialog>
    <el-dialog
      v-model="previewVisible"
      :title='$t("素材预览")'
      width="800px"
      @closed="revokePreview"
      ><video
        v-if="previewKind === 'video'"
        :src="previewUrl"
        controls
        playsinline
        class="preview" /><img
        v-else
        :src="previewUrl"
        class="preview"
        :alt='$t("素材预览")'
    /></el-dialog>
  </section>
</template>

<script setup lang="ts">
import { t } from '@/i18n';

import { computed, onMounted, onUnmounted, ref, reactive } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { assetDisplayName, originalAssetStem } from "@/utils/asset-names";
import {
  mediaRequest,
  mediaEndpoint,
  mediaError,
  previewBlob,
  SERIES_OPTIONS,
  type MediaAsset,
  type MetadataOptions,
  type OssImportPage,
} from "@/api/media";
interface Product {
  id: number;
  product_name: string;
  series: string;
  model: string;
  sku: string;
}
const items = ref<MediaAsset[]>([]),
  total = ref(0),
  page = ref(1),
  keyword = ref(""),
  status = ref(""),
  kind = ref(""),
  loading = ref(false),
  error = ref(""),
  saving = ref(false),
  visible = ref(false),
  progress = ref(0);
const editing = ref<MediaAsset | null>(null),
  file = ref<File | null>(null),
  previewUrl = ref(""),
  previewKind = ref("image"),
  previewVisible = ref(false);
const busyId = ref(""),
  publishingAll = ref(false);
const productOptions = ref<Product[]>([]),
  optionsLoading = ref(false),
  optionsError = ref(""),
  metadataError = ref("");
const metadata = ref<MetadataOptions>({
  type: [],
  series: [],
  model: [],
  sku: [],
  platform: [],
  creator: [],
  theme: [],
  source: [],
  sourceType: [],
  aspectRatio: [],
  vehicleBrand: [],
  commercialUseStatus: [],
});
const optionalFields = [
  {
    field: "sourceType",
    key: "sourceTypeTags",
    label: "Source Type / 来源类型",
  },
  { field: "theme", key: "themeTags", label: "Theme / 主题" },
  { field: "source", key: "sourceTags", label: "Source / 来源" },
  {
    field: "aspectRatio",
    key: "aspectRatioTags",
    label: "Aspect ratio / 画幅比例",
  },
  {
    field: "vehicleBrand",
    key: "vehicleBrandTags",
    label: "Vehicle Brand / 车辆品牌",
  },
  {
    field: "commercialUseStatus",
    key: "commercialUseStatusTags",
    label: "Commercial Use Status / 商用状态",
  },
] as const;
const newMaterial = () => ({
  name: "",
  kind: "image",
  typeTags: ["Lifestyle"],
  seriesTags: [] as string[],
  modelTags: [] as string[],
  sourceTypeTags: [] as string[],
  themeTags: [] as string[],
  sourceTags: [] as string[],
  aspectRatioTags: [] as string[],
  vehicleBrandTags: [] as string[],
  commercialUseStatusTags: [] as string[],
  sku: "",
  platform: "",
  vehicleBrandModel: "",
  licenseTerm: "",
  status: "published",
});
const form = reactive(newMaterial());
const generatedName = computed(() =>
  assetDisplayName(
    form,
    editing.value?.name ||
      (file.value ? originalAssetStem(file.value.name) : ""),
  ),
);
const importVisible = ref(false),
  importBusy = ref(false),
  importError = ref("");
const importStage = ref<"idle" | "preview" | "done">("idle");
const importCounts = reactive({
  scanned: 0,
  skipped: 0,
  alreadyImported: 0,
  pending: 0,
  added: 0,
});
const importSample = ref<string[]>([]);
const importBucket = ref("");
let loadId = 0,
  optionsLoadId = 0;
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
const types = computed(() =>
  unique([...metadata.value.type, ...form.typeTags]),
);
const legacySeries = computed(() =>
  form.seriesTags.filter(
    (value) =>
      !SERIES_OPTIONS.includes(value as (typeof SERIES_OPTIONS)[number]),
  ),
);
const models = computed(() =>
  unique([
    ...metadata.value.model,
    ...productOptions.value.map((p) => p.model),
    ...form.modelTags,
  ]),
);
function optionsFor(item: (typeof optionalFields)[number]) {
  return unique([...form[item.key], ...metadata.value[item.field]]);
}
async function load() {
  const id = ++loadId;
  loading.value = true;
  error.value = "";
  try {
    const { data } = await mediaRequest.get(`${mediaEndpoint}/assets`, {
      params: {
        q: keyword.value,
        status: status.value,
        kind: kind.value,
        page: page.value,
      },
    });
    if (id !== loadId) return;
    items.value = data.items;
    total.value = data.total;
  } catch (e) {
    if (id === loadId) error.value = mediaError(e);
  } finally {
    if (id === loadId) loading.value = false;
  }
}
async function loadProductOptions() {
  const id = ++optionsLoadId,
    selected = [...form.seriesTags];
  optionsLoading.value = true;
  optionsError.value = "";
  productOptions.value = [];
  try {
    const rows: Product[] = [];
      const { data } = await mediaRequest.get(`${mediaEndpoint}/product-options`);
      if (id !== optionsLoadId) return;
      rows.push(...data.items.filter((p: Product) => !selected.length || selected.includes(p.series)));
    if (id === optionsLoadId) productOptions.value = rows;
  } catch {
    if (id === optionsLoadId)
      optionsError.value = t("ERP 型号下拉加载失败，请重试，也可手动输入。");
  } finally {
    if (id === optionsLoadId) optionsLoading.value = false;
  }
}
function changeSeries() {
  loadProductOptions();
}
function guardSeriesSearch(event: KeyboardEvent) {
  const query = (event.target as HTMLInputElement).value?.trim().toLowerCase();
  if (
    query &&
    !SERIES_OPTIONS.some((value) => value.toLowerCase().includes(query))
  ) {
    event.preventDefault();
    event.stopPropagation();
  }
}
async function loadMetadata() {
  metadataError.value = "";
  try {
    const { data } = await mediaRequest.get<MetadataOptions>(
      `${mediaEndpoint}/metadata-options`,
    );
    metadata.value = data;
  } catch {
    metadataError.value = t("素材已有选项加载失败，可重试或输入新值。");
  }
}
function open(row: MediaAsset | null = null) {
  editing.value = row;
  file.value = null;
  progress.value = 0;
  const values = row || newMaterial();
  for (const key of Object.keys(form) as (keyof typeof form)[]) {
    const value = values[key];
    Object.assign(form, { [key]: Array.isArray(value) ? [...value] : value });
  }
  visible.value = true;
  loadProductOptions();
  loadMetadata();
}
async function scanOss(write: boolean) {
  importVisible.value = true;
  importBusy.value = true;
  importError.value = "";
  importStage.value = "idle";
  importSample.value = [];
  importBucket.value = "";
  Object.assign(importCounts, {
    scanned: 0,
    skipped: 0,
    alreadyImported: 0,
    pending: 0,
    added: 0,
  });
  try {
    const endpoint = `${mediaEndpoint}/oss-import`;
    for (const prefix of ["Images/", "Videos/"]) {
      let cursor: string | undefined;
      do {
        const params = { prefix, cursor };
        const { data } = write
          ? await mediaRequest.post<OssImportPage>(endpoint, params)
          : await mediaRequest.get<OssImportPage>(endpoint, { params });
        importBucket.value = data.bucket || "服务端配置的素材桶";
        for (const field of Object.keys(
          importCounts,
        ) as (keyof typeof importCounts)[])
          importCounts[field] += data[field];
        importSample.value.push(
          ...data.sample
            .slice(0, Math.max(0, 10 - importSample.value.length))
            .map((item) => item.key),
        );
        cursor = data.nextCursor || undefined;
      } while (cursor);
    }
    importStage.value = write ? "done" : "preview";
    if (write)
      ElMessage.success(t("已导入 {p0} 条素材，状态为已下架", {p0: importCounts.added}));
  } catch (e) {
    importError.value = write
      ? t("{p0}。已导入的素材会保留，可以重新预览并继续导入。", {p0: mediaError(e)})
      : mediaError(e);
  } finally {
    importBusy.value = false;
    if (write) {
      page.value = 1;
      keyword.value = "";
      kind.value = "";
      status.value = "draft";
      await load();
    }
  }
}
function selectFile(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0] || null;
  if (file.value) {
    form.kind = file.value.type.startsWith("video/") ? "video" : "image";
  }
}
async function save() {
  if (!editing.value && !file.value) {
    ElMessage.warning(t("请选择素材文件"));
    return;
  }
  saving.value = true;
  const values = { ...form, name: generatedName.value };
  try {
    if (editing.value)
      await mediaRequest.patch(
        `${mediaEndpoint}/assets/${editing.value.id}`,
        values,
      );
    else {
      const body = new FormData();
      for (const [key, value] of Object.entries(values))
        body.append(key, Array.isArray(value) ? JSON.stringify(value) : value);
      body.append("file", file.value!);
      await mediaRequest.post(`${mediaEndpoint}/assets`, body, {
        onUploadProgress: (event) => {
          if (event.total)
            progress.value = Math.round((event.loaded * 100) / event.total);
        },
      });
    }
    visible.value = false;
    ElMessage.success(
      form.status === "published"
        ? t("素材已发布，H5 / PC 素材库刷新后即可看到")
        : t("已保存，素材处于已下架状态"),
    );
    await load();
  } catch (e) {
    ElMessage.error(t(mediaError(e)));
  } finally {
    saving.value = false;
  }
}
async function toggle(row: MediaAsset) {
  if (busyId.value || publishingAll.value) return;
  busyId.value = row.id;
  const next = row.status === "published" ? "draft" : "published";
  try {
    await mediaRequest.patch(`${mediaEndpoint}/assets/${row.id}`, {
      status: next,
    });
    ElMessage.success(next === "published" ? t("素材已发布") : t("素材已下架"));
    await load();
  } catch (e) {
    ElMessage.error(t(mediaError(e)));
  } finally {
    busyId.value = "";
  }
}
async function publishAll() {
  if (publishingAll.value || busyId.value) return;
  publishingAll.value = true;
  try {
    const { data } = await mediaRequest.post<{ published: number }>(
      `${mediaEndpoint}/assets/publish-all`,
      {},
    );
    page.value = 1;
    keyword.value = "";
    kind.value = "";
    status.value = "published";
    ElMessage.success(
      data.published
        ? t("已发布 {p0} 条素材，H5 / PC 素材库刷新后即可看到", {p0: data.published})
        : t("全部素材均已发布"),
    );
    await load();
  } catch (e) {
    ElMessage.error(t(mediaError(e)));
  } finally {
    publishingAll.value = false;
  }
}
async function remove(row: MediaAsset) {
  if (busyId.value || publishingAll.value) return;
  const message = row.importedFromOss
    ? t("确定删除「{p0}」的素材登记？OSS 原文件会保留。", {p0: row.name})
    : t('确定删除「{p0}」及对应文件吗？此操作无法撤销。', { p0: row.name });
  try {
    await ElMessageBox.confirm(message, t("删除素材"), { type: "warning" });
  } catch {
    return;
  }
  if (busyId.value || publishingAll.value) return;
  busyId.value = row.id;
  try {
    await mediaRequest.delete(`${mediaEndpoint}/assets/${row.id}`);
    ElMessage.success(t("素材已删除"));
    await load();
  } catch (e) {
    ElMessage.error(t(mediaError(e)));
  } finally {
    busyId.value = "";
  }
}
function revokePreview() {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  previewUrl.value = "";
}
async function showPreview(row: MediaAsset) {
  try {
    revokePreview();
    previewKind.value = row.demo ? "image" : row.kind;
    if (row.demo || row.kind === "image")
      previewUrl.value = await previewBlob(row);
    else {
      const { data } = await mediaRequest.get(
        `${mediaEndpoint}${row.url.replace(/^\/media\//, "/file/")}`,
        { responseType: "blob" },
      );
      previewUrl.value = URL.createObjectURL(data);
    }
    previewVisible.value = true;
  } catch (e) {
    ElMessage.error(t(mediaError(e)));
  }
}
onMounted(load);
onUnmounted(() => {
  loadId++;
  optionsLoadId++;
  revokePreview();
});
</script>

<style scoped>
.materials {
  padding: 25px;
  background: white;
  border-radius: 16px;
}
.page-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 24px;
}
.page-heading h2 {
  margin: 0;
  font-size: 24px;
  color: #162b45;
}
.page-heading p {
  font-size: 13px;
  color: #94a3b8;
  margin: 10px 0 0;
}
.tools {
  display: flex;
  gap: 12px;
  margin-bottom: 22px;
}
.tools .el-input {
  max-width: 330px;
}
.tools .el-select {
  width: 160px;
}
.thumbnail {
  border: 0;
  background: #eff4fa;
  padding: 0;
  border-radius: 6px;
  width: 70px;
  height: 55px;
  overflow: hidden;
  cursor: pointer;
  color: #94a3b8;
}
.thumbnail img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.sub {
  font-size: 12px;
  color: #94a3b8;
  margin-top: 5px;
}
.el-pagination {
  margin-top: 22px;
  justify-content: flex-end;
}
.material-form {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 18px;
}
.material-form .full {
  grid-column: 1/-1;
}
.material-form .el-select {
  width: 100%;
}
.material-form small {
  display: block;
  color: #94a3b8;
  font-size: 12px;
}
.preview {
  max-width: 100%;
  max-height: 65vh;
  display: block;
  margin: auto;
}
@media (max-width: 767px) {
  .materials {
    padding: 15px;
  }
  .page-heading {
    align-items: flex-start;
    flex-direction: column;
  }
  .tools {
    flex-wrap: wrap;
  }
  .material-form {
    grid-template-columns: 1fr;
  }
  .tools .el-select {
    width: 140px;
  }
}
.file-link {
  max-width: 260px;
  overflow: hidden;
  justify-content: flex-start;
}
.file-link :deep(span) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.table-hint {
  font-size: 12px;
  color: #94a3b8;
  margin: 12px 0 0;
}
.demo-label {
  font-size: 10px;
  color: #94a3b8;
  margin-left: 8px;
}
.metadata-table {
  font-size: 12px;
}
.options-warning {
  color: #b57b30;
  font-size: 12px;
  padding: 0 0 15px;
}
.import-result {
  min-height: 54px;
}
.import-result ul {
  max-height: 180px;
  overflow: auto;
  padding-left: 20px;
  overflow-wrap: anywhere;
}
.material-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
</style>
