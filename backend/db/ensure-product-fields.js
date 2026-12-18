// Add missing SKU fields only. Existing 整箱毛重 is not interchangeable with 大箱毛重.
const additions = {
  inner_box_net_weight: "DECIMAL(12,5) COMMENT '小箱净重 (KG)'",
  inner_box_gross_weight: "DECIMAL(12,5) COMMENT '小箱毛重 (KG)'",
  outer_box_net_weight: "DECIMAL(12,5) COMMENT '大箱净重 (KG)'",
  outer_box_gross_weight: "DECIMAL(12,5) COMMENT '大箱毛重 (KG)'",
  sort_order: "VARCHAR(50) COMMENT '排序序号'",
  parent_record: "TEXT COMMENT '父记录'"
};

async function ensureProductFields(db) {
  const [columns] = await db.query('SHOW COLUMNS FROM products');
  const existing = new Set(columns.map(column => column.Field));
  const missing = Object.entries(additions).filter(([key]) => !existing.has(key));
  if (!missing.length) return;
  const clauses = missing.map(([key, type]) => `ADD COLUMN ${key} ${type}`);
  await db.query(`ALTER TABLE products ${clauses.join(', ')}`);
}

module.exports = ensureProductFields;
