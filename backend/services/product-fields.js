const { fields, layouts, aliases } = require('../config/product-fields.json');
const { currencyFields } = require('./product-field-access');

// Unknown/custom series use the union, including the separate whole-carton weight.
function productColumns(series) {
  const name = Object.hasOwn(aliases, series) ? aliases[series] : series;
  const layout = Object.hasOwn(layouts, name) ? layouts[name] : null;
  return (layout?.keys || Object.keys(fields)).map(key => ({
    key, header: layout?.headers?.[key] || fields[key].header
  }));
}

// The API uses camelCase (including cost1, remark2); never take SQL keys from the request.
function productValues(body) {
  const values = {};
  for (const key of Object.keys(fields)) {
    const prop = key.replace(/_(\w)/g, (_, char) => char.toUpperCase());
    if (!Object.hasOwn(body, prop)) continue;
    const value = body[prop];
    values[key] = value === '' ? null : value;
  }
  return values;
}

// Older products may store the same images as NULL, a path, or a JSON list.
// Compare without rewriting existing storage or hiding a real removal/reorder.
function imageList(value) {
  if (value == null || value === '') return [];
  if (typeof value === 'string') {
    try { value = JSON.parse(value); }
    catch { value = value.split(/,\s*(?=https?:\/\/|\/?uploads\/)/i); }
  }
  return Array.isArray(value) ? value : [value];
}

function productChanges(body, current) {
  const values = productValues(body);
  for (const [key, value] of Object.entries(values)) {
    const previous = current[key];
    const unchanged = fields[key].type === 'image'
      ? JSON.stringify(imageList(previous)) === JSON.stringify(imageList(value))
      : String(previous ?? '') === String(value ?? '');
    if (unchanged) delete values[key];
  }
  return values;
}

// Retail prices are independent, not currency conversions. Legacy CNY prices are text.
const priceColumns = new Map([
  ['CNY', `CASE WHEN TRIM(p.china_retail_price) REGEXP '^[0-9]+([.][0-9]+)?$'
    THEN CAST(TRIM(p.china_retail_price) AS DECIMAL(24, 8)) END`],
  ['USD', 'p.usd_price'],
  ['EUR', 'p.eur_price']
]);

// Use the same filters and department scope for the table and its Excel export.
function productFilter({ query, user }, visible = Object.keys(fields)) {
  const conditions = [];
  const params = [];
  const canSee = key => visible.includes(key);
  const denied = () => ({ status: 403, error: '没有权限按此产品字段筛选' });
  if (['keyword', 'productStatus', 'series'].some(key => query[key] !== undefined && typeof query[key] !== 'string')) {
    return { error: '产品筛选参数无效' };
  }
  if (user.role !== 'super_admin') {
    conditions.push('p.department_id = (SELECT department_id FROM users WHERE id = ?)');
    params.push(user.id);
  }
  if (query.keyword) {
    const searchable = ['product_name', 'sku'].filter(canSee);
    if (!searchable.length) return denied();
    conditions.push('(' + searchable.map(key => 'p.' + key + ' LIKE ?').join(' OR ') + ')');
    params.push(...searchable.map(() => `%${query.keyword}%`));
  }
  if (query.productStatus) {
    if (!canSee('product_status')) return denied();
    conditions.push('p.product_status = ?');
    params.push(query.productStatus);
  }
  if (query.series) {
    if (!canSee('series')) return denied();
    conditions.push('p.series = ?');
    params.push(query.series);
  }
  const { currency, minPrice, maxPrice } = query;
  const bounds = [minPrice, maxPrice].filter(v => v !== undefined && v !== '');
  if (bounds.length) {
    const column = priceColumns.get(currency);
    if (!column) return { error: '请选择有效的售价币种' };
    if (!canSee(currencyFields[currency])) return denied();
    if (bounds.some(v => typeof v !== 'string' || !/^[0-9]{1,12}([.][0-9]{1,2})?$/.test(v))) {
      return { error: '售价须为非负数字，最多保留两位小数' };
    }
    if (bounds.length === 2 && Number(minPrice) > Number(maxPrice)) {
      return { error: '最低价不能高于最高价' };
    }
    const range = bounds.length === 2 ? 'BETWEEN ? AND ?' : minPrice ? '>= ?' : '<= ?';
    conditions.push(`${column} ${range}`);
    params.push(...bounds.map(Number));
  }
  return { whereSql: conditions.length ? 'WHERE ' + conditions.join(' AND ') : '', params };
}

module.exports = { productColumns, productValues, productChanges, productFilter };
