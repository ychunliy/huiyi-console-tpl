const { fields } = require('../config/product-fields.json');
const { groupById, groupRulesFor, groupSettings } = require('./product-permission-groups');

const keys = Object.keys(fields);
const LEVELS = new Set(['hidden', 'view', 'download']);
// Accounts without a profile can still identify products in their existing
// department. They cannot see prices/costs or export by default.
const baseline = Object.freeze(Object.fromEntries(
  ['sku', 'product_code', 'product_name', 'series', 'product_status', 'product_image'].map(key => [key, 'view'])
));
const all = Object.fromEntries(keys.map(key => [key, 'download']));
const currencyFields = Object.freeze({ CNY: 'china_retail_price', USD: 'usd_price', EUR: 'eur_price' });
const sourceTables = Object.freeze({ department: 'departments', account: 'users' });

function normalizeRules(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('请提交有效的产品字段权限'), { status: 400 });
  }
  const entries = Object.entries(value);
  if (entries.some(([key, level]) => !Object.hasOwn(fields, key) || !LEVELS.has(level))) {
    throw Object.assign(new Error('存在无效的产品字段或权限'), { status: 400 });
  }
  return Object.fromEntries(entries.filter(([, level]) => level !== 'hidden'));
}

const schemaReady = new WeakMap();
const groupSchemaReady = new WeakMap();
function ensureGroupTable(db) {
  if (groupSchemaReady.has(db)) return groupSchemaReady.get(db);
  const ready = db.query(`CREATE TABLE IF NOT EXISTS product_field_group_profiles (
    target_id INT UNSIGNED NOT NULL PRIMARY KEY,
    rules_json TEXT NOT NULL,
    updated_by INT UNSIGNED NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(error => {
    groupSchemaReady.delete(db);
    throw error;
  });
  groupSchemaReady.set(db, ready);
  return ready;
}

async function readGroupProfiles(db, ids) {
  if (ids && !ids.length) return [];
  try {
    const [rows] = await db.query(`SELECT 'group' AS target_type, target_id, rules_json, updated_at
      FROM product_field_group_profiles${ids ? ' WHERE target_id IN (?)' : ''}`, ids ? [ids] : []);
    return rows;
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE') return [];
    throw error;
  }
}

function ensureTable(db) {
  if (schemaReady.has(db)) return schemaReady.get(db);
  const ready = db.query(`CREATE TABLE IF NOT EXISTS product_field_profiles (
    target_type ENUM('department', 'account') NOT NULL,
    target_id INT UNSIGNED NOT NULL,
    rules_json TEXT NOT NULL,
    updated_by INT UNSIGNED NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (target_type, target_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(error => {
    schemaReady.delete(db);
    throw error;
  });
  schemaReady.set(db, ready);
  return ready;
}

const storedRules = row => normalizeRules(JSON.parse(row.rules_json));

function fieldAccess(user, rules) {
  const visible = keys.filter(key => rules[key] === 'view' || rules[key] === 'download');
  const download = keys.filter(key => rules[key] === 'download');
  const productModule = user.role === 'super_admin' || user.modules?.includes('products');
  const manager = productModule && ['super_admin', 'admin'].includes(user.role);
  return {
    visible, download,
    canCreate: !!manager && visible.includes('sku') && visible.includes('product_name'),
    canEdit: !!manager && visible.length > 0,
    canDelete: !!manager && visible.length > 0,
    canManageSeries: !!manager && visible.includes('series')
  };
}

async function accessFor(db, user) {
  if (user.role === 'super_admin') return fieldAccess(user, all);
  await ensureTable(db);
  const [rows] = await db.query(`SELECT target_type, rules_json FROM product_field_profiles
    WHERE (target_type='account' AND target_id=?) OR (target_type='department' AND target_id=?)`,
  [user.id, user.department_id ?? null]);
  // A personal rule replaces the department rule. Even an empty account rule
  // is intentional and must not inherit broader department access.
  const personal = rows.find(row => row.target_type === 'account');
  if (personal) return fieldAccess(user, storedRules(personal));
  const groupIds = await groupRulesFor(db, user.id);
  if (groupIds !== null) {
    const profiles = await readGroupProfiles(db, groupIds);
    const byId = new Map(profiles.map(row => [row.target_id, storedRules(row)]));
    return fieldAccess(user, intersectGroupRules(groupIds.map(id => byId.get(id) ?? baseline)));
  }
  const department = rows.find(row => row.target_type === 'department');
  return fieldAccess(user, department ? storedRules(department) : baseline);
}

function intersectGroupRules(rulesets) {
  if (!rulesets.length) return baseline;
  return Object.fromEntries(keys.flatMap(key => {
    if (!rulesets.every(rules => LEVELS.has(rules[key]) && rules[key] !== 'hidden')) return [];
    return [[key, rulesets.every(rules => rules[key] === 'download') ? 'download' : 'view']];
  }));
}

function selectFields(fieldKeys) {
  return fieldKeys.map(key => {
    if (!Object.hasOwn(fields, key)) throw new Error('Unknown product field');
    return 'p.`' + key + '`';
  });
}

function safeRow(row, permitted, metadata = []) {
  return Object.fromEntries([...metadata, ...permitted]
    .filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));
}

async function listProfiles(db) {
  await ensureTable(db);
  const [[departments], [accounts], [profiles], directory, groupProfiles] = await Promise.all([
    db.query('SELECT id, name, parent_id FROM departments ORDER BY name, id'),
    db.query("SELECT id, username, real_name, department_id, status FROM users WHERE role <> 'super_admin' ORDER BY username, id"),
    db.query('SELECT target_type, target_id, rules_json, updated_at FROM product_field_profiles'),
    groupSettings(db),
    readGroupProfiles(db)
  ]);
  await require('./employee-accounts').accountDetails(db, accounts);
  return {
    departments, accounts, baseline, directory,
    fields: keys.map(key => ({ key, label: fields[key].header.replace(/\n/g, ' ') })),
    profiles: [...profiles, ...groupProfiles].map(row => ({ type: row.target_type, id: row.target_id, rules: storedRules(row), updatedAt: row.updated_at }))
  };
}

async function saveProfile(db, type, rawId, actor, value) {
  const id = Number(rawId);
  if ((type !== 'group' && !Object.hasOwn(sourceTables, type)) || !/^[1-9]\d{0,9}$/.test(rawId) || id > 2147483647) {
    throw Object.assign(new Error('请选择有效的权限组、部门或账号'), { status: 400 });
  }
  const rules = value === null ? null : normalizeRules(value);
  if (type === 'group') {
    if (!groupById.has(id)) throw Object.assign(new Error('未找到该产品权限组'), { status: 404 });
    await ensureGroupTable(db);
    if (rules === null) {
      await db.query('DELETE FROM product_field_group_profiles WHERE target_id=?', [id]);
    } else {
      await db.query(`INSERT INTO product_field_group_profiles (target_id, rules_json, updated_by)
        VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE rules_json=VALUES(rules_json), updated_by=VALUES(updated_by), updated_at=CURRENT_TIMESTAMP`,
      [id, JSON.stringify(rules), actor]);
    }
    return rules;
  }
  const extra = type === 'account' ? " AND role <> 'super_admin'" : '';
  const [[target]] = await db.query('SELECT id FROM ' + sourceTables[type] + ' WHERE id=?' + extra, [id]);
  if (!target) throw Object.assign(new Error('未找到可配置的部门或账号'), { status: 404 });
  await ensureTable(db);
  if (rules === null) {
    await db.query('DELETE FROM product_field_profiles WHERE target_type=? AND target_id=?', [type, id]);
  } else {
    await db.query(`INSERT INTO product_field_profiles (target_type, target_id, rules_json, updated_by)
      VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE rules_json=VALUES(rules_json), updated_by=VALUES(updated_by), updated_at=CURRENT_TIMESTAMP`,
      [type, id, JSON.stringify(rules), actor]);
  }
  return rules;
}

module.exports = { baseline, currencyFields, normalizeRules, fieldAccess, accessFor, selectFields, safeRow, listProfiles, saveProfile, intersectGroupRules };
