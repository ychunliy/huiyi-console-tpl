const db = require('../config/db');

const MODULES = [
  ['home', '首页', '/homeView'], ['products', '产品管理', '/products'],
  ['tasks', '任务管理', '/tasks'], ['orders', 'C端订单', '/orders'],
  ['b2b_orders', 'B端订单', '/b2b-orders'], ['shop_stats', '店铺数据', '/shop-stats'],
  ['logistics', '物流管理', '/logistics'], ['materials', '素材管理', '/materials'],
  ['h5_accounts', '登录信息', '/h5-login-info'], ['departments', '部门管理', '/departments'],
  ['permissions', '权限管理', '/permissions']
].map(([key, label, path]) => ({ key, label, path }));
const business = ['home', 'products', 'tasks', 'orders', 'b2b_orders', 'shop_stats', 'logistics'];
const DEFAULTS = {
  super_admin: MODULES.map(m => m.key),
  admin: [...business, 'materials', 'h5_accounts'],
  dept_admin: [...business, 'departments'], user: business,
  material_admin: ['materials', 'h5_accounts']
};
let ready;
function ensureAccess() {
  if (!ready) ready = initialize().catch(error => { ready = undefined; throw error; });
  return ready;
}
async function initialize() {
  await db.query(`CREATE TABLE IF NOT EXISTS roles (
    id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(50) NOT NULL UNIQUE,
    display_name VARCHAR(100) NOT NULL, description VARCHAR(255),
    is_system TINYINT NOT NULL DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.query(`CREATE TABLE IF NOT EXISTS role_access_profiles (
    role_name VARCHAR(50) PRIMARY KEY, modules_json TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.query(`INSERT IGNORE INTO roles (name, display_name, description, is_system)
    VALUES ('material_admin', '素材管理员', '仅管理素材与素材库登录信息', 1)`);
  const [roles] = await db.query('SELECT name FROM roles');
  for (const role of roles) {
    await db.query('INSERT IGNORE INTO role_access_profiles (role_name, modules_json) VALUES (?, ?)',
      [role.name, JSON.stringify(DEFAULTS[role.name] || [])]);
  }
}
async function getModules(role) {
  await ensureAccess();
  if (role === 'super_admin') return MODULES.map(m => m.key);
  const [rows] = await db.query('SELECT modules_json FROM role_access_profiles WHERE role_name = ?', [role]);
  if (!rows.length) return [];
  const value = JSON.parse(rows[0].modules_json);
  return Array.isArray(value) ? value.filter(key => key !== 'permissions' && MODULES.some(m => m.key === key)) : [];
}
function moduleForRequest(path, method) {
  // Paths are decoded by Express routes; use the same representation for access checks.
  try { path = decodeURIComponent(path); } catch { return []; }
  path = path.replace(/\/+$/, '') || '/';
  if (/^\/users\/(me|me\/profile)$/.test(path)) return null;
  if (/^\/media-admin\/h5-accounts(?:\/|$)/.test(path)) return ['h5_accounts'];
  if (/^\/media-admin(?:\/|$)/.test(path)) return ['materials'];
  if (/^\/(products|product-series)(?:\/|$)/.test(path)) return method === 'GET' ? ['products', 'home'] : ['products'];
  if (/^\/tasks(?:\/|$)/.test(path)) return ['tasks'];
  if (/^\/orders(?:\/|$)/.test(path)) return ['orders'];
  if (/^\/b2b-orders(?:\/|$)/.test(path)) return ['b2b_orders'];
  if (path === '/shop-stats' && method === 'GET') return ['shop_stats'];
  if (/^\/douyin(?:\/|$)/.test(path)) return ['shop_stats', 'logistics'];
  if (/^\/upload(?:\/|$)/.test(path)) return ['products'];
  if (path === '/export/products') return ['products'];
  if (/^\/export(?:\/|$)/.test(path)) return ['permissions'];
  if (/^\/access(?:\/|$)/.test(path)) return ['permissions'];
  if (/^\/roles(?:\/|$)/.test(path)) return method === 'GET' ? ['permissions', 'departments'] : ['permissions'];
  if (/^\/(users|departments)(?:\/|$)/.test(path)) return ['permissions', 'departments'];
  return [];
}
module.exports = { MODULES, DEFAULTS, ensureAccess, getModules, moduleForRequest };
