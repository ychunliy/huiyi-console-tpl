const express = require('express');
const db = require('../config/db');
const { verifyToken, requireRole } = require('../middleware/auth');
const { MODULES, ensureAccess, getModules } = require('../services/access.service');
const users = require('../controllers/users.controller');
const { salesTeams, readSnapshot } = require('../services/sales-teams.service');
const { syncDirectory, DirectoryError } = require('../services/feishu-directory.service');
const { listProfiles, saveProfile } = require('../services/product-field-access');
const { importDirectoryDepartments } = require('../services/erp-directory-import');
const { linkAccount, saveGroupScope } = require('../services/product-permission-groups');
const router = express.Router();
router.use(verifyToken, requireRole('super_admin'));

router.get('/product-fields', async (_req, res, next) => {
  try {
    res.set('Cache-Control', 'private, no-store').json({ code: 200, data: await listProfiles(db) });
  } catch (error) { next(error); }
});
router.post('/product-fields/sync-directory', async (_req, res, next) => {
  try {
    await syncDirectory(db, process.env, undefined, undefined, { companyOnly: true });
    res.set('Cache-Control', 'private, no-store').json({ code: 200, data: await listProfiles(db) });
  } catch (error) {
    if (error instanceof DirectoryError) return res.status(422).json({ code: 422, message: error.message });
    next(error);
  }
});
router.put('/product-fields/bindings/:id', async (req, res, next) => {
  try {
    await linkAccount(db, req.params.id, req.body?.memberKey, req.user.id);
    res.json({ code: 200 });
  } catch (error) {
    if ([400, 404, 409].includes(error.status)) return res.status(error.status).json({ code: error.status, message: error.message });
    next(error);
  }
});
router.post('/product-fields/import-departments', async (_req, res, next) => {
  try {
    res.json({ code: 200, data: await importDirectoryDepartments(db) });
  } catch (error) {
    if (error.status === 422) return res.status(422).json({ code: 422, message: error.message });
    next(error);
  }
});
router.put('/product-fields/group-scope/:id', async (req, res, next) => {
  try {
    await saveGroupScope(db, req.params.id, req.body?.scope, req.user.id);
    res.set('Cache-Control', 'private, no-store').json({ code: 200, data: await listProfiles(db) });
  } catch (error) {
    if ([400, 404, 409].includes(error.status)) return res.status(error.status).json({ code: error.status, message: error.message });
    next(error);
  }
});
router.put('/product-fields/:type/:id', async (req, res, next) => {
  try {
    const rules = await saveProfile(db, req.params.type, req.params.id, req.user.id, req.body?.rules);
    res.json({ code: 200, data: { rules } });
  } catch (error) {
    if ([400, 404].includes(error.status)) return res.status(error.status).json({ code: error.status, message: error.message });
    next(error);
  }
});

async function getDirectory(_req, res, next) {
  try {
    const { groups, syncedAt } = salesTeams(await readSnapshot(db));
    const company = await readSnapshot(db, 'company');
    const people = company?.members.people || [];
    await require('../services/employee-accounts').describeAccounts(db, people);
    const members = [...people, ...groups.flatMap(group => group.members)];
    const names = new Set(), duplicates = new Set();
    for (const person of people) {
      if (names.has(person.name)) duplicates.add(person.name);
      names.add(person.name);
    }
    const [existing] = await db.query('SELECT DISTINCT real_name FROM users WHERE real_name IN (?)', [members.flatMap(m => [m.name, ...(m.orderAliases || [])])]);
    const accounts = new Set(existing.map(row => row.real_name));
    for (const member of members) {
      member.sameNameAccount = accounts.has(member.name) || !!member.orderAliases?.some(alias => accounts.has(alias));
      if (duplicates.has(member.name)) member.ambiguous = true;
    }
    res.set('Cache-Control', 'no-store').json({ code: 200, data: {
      groups, syncedAt, company: company ? {
        ...company.members,
        people: people.map(({ memberKey: _key, ...person }) => person),
        syncedAt: company.syncedAt
      } : null
    } });
  } catch (error) { next(error); }
}
router.get('/directory', getDirectory);
router.post('/directory/sync', async (req, res, next) => {
  try {
    await syncDirectory(db);
    return getDirectory(req, res, next);
  } catch (error) {
    if (error instanceof DirectoryError) return res.status(422).json({ code: 422, message: error.message });
    next(error);
  }
});

router.get('/modules', (_req, res) => res.json({ code: 200, data: MODULES }));
router.get('/roles', async (_req, res, next) => {
  try {
    await ensureAccess();
    const [rows] = await db.query(`SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role=r.name) AS user_count FROM roles r ORDER BY r.id`);
    const data = await Promise.all(rows.map(async role => ({ ...role, modules: await getModules(role.name) })));
    res.json({ code: 200, data });
  } catch (error) { next(error); }
});
function validateRole(body) {
  return typeof body.display_name === 'string' && body.display_name.trim().length > 0 &&
    body.display_name.trim().length <= 100 && typeof (body.description || '') === 'string' &&
    (body.description || '').length <= 255 && Array.isArray(body.modules) &&
    body.modules.every(key => MODULES.some(m => m.key === key) && key !== 'permissions');
}
router.post('/roles', async (req, res, next) => {
  if (!validateRole(req.body) || !/^[a-z][a-z0-9_]{2,19}$/.test(req.body.name || ''))
    return res.status(400).json({ code: 400, message: '请填写角色名称、3到20位英文标识，并选择有效模块' });
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const { name, display_name, description, modules } = req.body;
    await connection.query('INSERT INTO roles (name, display_name, description, is_system) VALUES (?, ?, ?, 0)',
      [name, display_name.trim(), description || '',]);
    await connection.query('INSERT INTO role_access_profiles (role_name, modules_json) VALUES (?, ?)',
      [name, JSON.stringify([...new Set(modules)])]);
    await connection.commit();
    res.status(201).json({ code: 200, message: '角色创建成功' });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ code: 409, message: '角色标识已存在' });
    next(error);
  } finally { if (connection) connection.release(); }
});
router.put('/roles/:id', async (req, res, next) => {
  if (!validateRole(req.body)) return res.status(400).json({ code: 400, message: '角色名称或模块选择无效' });
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [roles] = await connection.query('SELECT name FROM roles WHERE id=? FOR UPDATE', [req.params.id]);
    if (!roles.length || roles[0].name === 'super_admin') {
      await connection.rollback();
      return res.status(400).json({ code: 400, message: '角色不存在或超级管理员权限不可修改' });
    }
    await connection.query('UPDATE roles SET display_name=?, description=? WHERE id=?',
      [req.body.display_name.trim(), req.body.description || '', req.params.id]);
    await connection.query(`INSERT INTO role_access_profiles (role_name, modules_json) VALUES (?, ?)
      ON DUPLICATE KEY UPDATE modules_json=VALUES(modules_json)`,
      [roles[0].name, JSON.stringify([...new Set(req.body.modules)])]);
    await connection.commit();
    res.json({ code: 200, message: '角色权限已保存，对下一次请求立即生效' });
  } catch (error) { if (connection) await connection.rollback(); next(error); }
  finally { if (connection) connection.release(); }
});
router.delete('/roles/:id', async (req, res, next) => {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT name, is_system FROM roles WHERE id=? FOR UPDATE', [req.params.id]);
    if (!rows.length || rows[0].is_system) {
      await connection.rollback();
      return res.status(400).json({ code: 400, message: '系统角色不可删除' });
    }
    const [accounts] = await connection.query('SELECT id FROM users WHERE role=? LIMIT 1', [rows[0].name]);
    if (accounts.length) {
      await connection.rollback();
      return res.status(409).json({ code: 409, message: '该角色下还有账号，请先调整账号角色' });
    }
    await connection.query('DELETE FROM role_access_profiles WHERE role_name=?', [rows[0].name]);
    // Legacy role tables may not have cascading foreign keys.
    await connection.query('DELETE FROM role_permissions WHERE role_id=?', [req.params.id]);
    await connection.query('DELETE FROM roles WHERE id=?', [req.params.id]);
    await connection.commit();
    res.json({ code: 200, message: '角色已删除' });
  } catch (error) { if (connection) await connection.rollback(); next(error); }
  finally { if (connection) connection.release(); }
});
router.get('/users', users.getUsers);
router.post('/users', users.createUser);
router.put('/users/:id', users.updateUser);
router.put('/users/:id/status', users.toggleUserStatus);
module.exports = router;
