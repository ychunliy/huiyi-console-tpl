import schema from '../../../../backend/config/product-fields.json'
import { t } from '@/i18n'

type FieldKey = keyof typeof schema.fields
interface Field {
  header: string
  type?: string
  placeholder?: string
}
interface Layout {
  keys: string[]
  headers?: Record<string, string>
}
const layouts = new Map<string, Layout>(Object.entries(schema.layouts))
const aliases = new Map(Object.entries(schema.aliases))
export const imageMaxMB = schema.imageMaxMB
export const productStatuses = ['在线产品', '未在线产品', '清货待下架', '下架', '强制淘汰', '可定制']
export const allKeys = Object.keys(schema.fields) as FieldKey[]

const minWidths: Partial<Record<FieldKey, number>> = {
  sku: 132, series: 144, product_code: 144, ean_code: 144, hs_code: 144, us_barcode: 144,
  product_name: 210, english_name: 210, package_english_name: 210
}

export function productColumns(series: string) {
  const layout = layouts.get(aliases.get(series) ?? series)
  const keys = (layout?.keys ?? allKeys) as FieldKey[]
  return keys.map(key => {
    const field: Field = schema.fields[key]
    const header = layout?.headers?.[key] ?? field.header
    const label = t(header)
    const numeric = field.type === 'number' || /^(china_retail_price|cost|suggested_price)/.test(key)
    const labelWidth = Math.max(...label.split('\n').map(line => line.length)) * 14 + 32
    const width = field.type === 'image' ? 100 : Math.max(
      minWidths[key] ?? 110, field.type === 'textarea' ? 210 : 0, Math.min(280, labelWidth)
    )
    return { ...field, key, label, numeric, width }
  })
}

// Keep the existing form sections, with the same labels and fields as the chosen series.
const sections: Record<string, FieldKey[]> = {
  基础资料: ['sku', 'series', 'series_code', 'product_code', 'product_status', 'hs_code', 'ean_code', 'us_barcode',
    'product_name', 'english_name', 'package_english_name', 'model', 'sort_order', 'parent_record'],
  价格信息: ['china_retail_price', 'usd_price', 'eur_price', 'cost_1', 'suggested_price', 'competitor_price_ql',
    'competitor_price_sp', 'cost', 'suggested_price_1', 'competitor_price_ql_num', 'competitor_price_sp_num'],
  规格参数: ['compatible_vehicles', 'selling_points', 'specs', 'standard_config', 'production_process', 'material',
    'color', 'net_weight', 'gross_weight', 'inner_box_net_weight', 'inner_box_gross_weight', 'outer_box_net_weight',
    'outer_box_gross_weight', 'whole_box_weight'],
  包装信息: ['packaging_size', 'inner_box_size', 'outer_box_size', 'inner_box_qty', 'outer_box_qty', 'packing_qty',
    'moq', 'inner_box_sku', 'outer_box_sku', 'inner_barcode', 'product_supplying'],
  备注: ['remark_2', 'remark', 'remark_1']
}

// Only the form and detail view need multiline controls; keep list widths unchanged.
const multiline = new Set<FieldKey>(['product_code', 'product_name', 'english_name', 'package_english_name', 'material'])

export function productSections(data: Record<string, string>, visible?: readonly string[]) {
  const columns = new Map(productColumns(data.series).map(field => [field.key, field]))
  // Keep populated legacy fields accessible even when the new sheet omits them.
  for (const field of productColumns('')) {
    if (!columns.has(field.key) && data[field.key] != null && data[field.key] !== '') columns.set(field.key, field)
  }
  return Object.entries(sections).map(([title, keys]) => ({
    title, fields: keys.filter(key => columns.has(key) && (!visible || visible.includes(key))).map(key => {
      const field = columns.get(key)!
      return multiline.has(key) ? { ...field, type: 'textarea' } : field
    })
  })).filter(section => section.fields.length)
}

export function displayValue(value: unknown) {
  return value == null || value === '' ? '-' : String(value)
}
