const db = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { JWT_SECRET, isGlobalAdmin, isDeptAdmin } = require('../middleware/auth');

const SALT_ROUNDS = 10;

async function saveUserFields(updateFields, updateParams, password) {
  if (password) {
    // Keep the initial-password indicator and session revocation atomic with the password change.
    const fields = updateFields.map(field => 'u.' + field).join(', ');
    await db.query(`UPDATE users u LEFT JOIN erp_employee_accounts a ON a.user_id=u.id
      SET ${fields}, a.initial_password=?, a.session_version=a.session_version+1, a.code_hash=NULL WHERE u.id=?`,
      [...updateParams.slice(0, -1), Number(password === '123456'), updateParams.at(-1)]);
  } else {
    await db.query(`UPDATE users SET ${updateFields.join(', ')} WHERE id = ?`, updateParams);
  }
}

function generateToken(user) {
  return jwt.sign(
    {
      id: user.id,
      sessionVersion: user.session_version ?? 0,
      employeeVerified: !!user.initial_password,
      username: user.username,
      role: user.role,
      department_id: user.department_id ?? null
    },
    JWT_SECRET,
    { expiresIn: '3d' }
  );
}

exports.login = async (req, res) => {
  try {
    const { username, password } = req.body;

    if (typeof username !== 'string' || !username || typeof password !== 'string' || !password) {
      return res.status(400).json({ code: 400, message: '用户名/邮箱和密码不能为空' });
    }

    await require('../services/employee-accounts').ensureAccounts(db);
    const [rows] = await db.query(
      `SELECT u.*, a.active AS employee_active, a.initial_password, a.session_version, d.name AS department_name
       FROM users u
       LEFT JOIN departments d ON u.department_id = d.id
       LEFT JOIN erp_employee_accounts a ON a.user_id=u.id
       WHERE u.username = ? OR (a.user_id IS NULL AND u.email = ?) ORDER BY (u.username = ?) DESC`,
      [username, username, username]
    );
    if (rows.length === 0) {
      return res.status(401).json({ code: 401, message: '用户名/邮箱或密码错误' });
    }

    let user = null;
    for (const row of rows) {
      if (await bcrypt.compare(password, row.password)) {
        user = row;
        break;
      }
    }
    if (!user) {
      return res.status(401).json({ code: 401, message: '用户名/邮箱或密码错误' });
    }

    if (user.status === 0 || user.employee_active === 0) {
      return res.status(403).json({ code: 403, message: '该账号已被禁用' });
    }

    if (user.initial_password || (user.employee_active && password === '123456')) {
      if (!req.body.code) return res.json({ code: 200, data: { requiresVerification: true, username: user.username } });
      const { verifyLogin } = require('../services/employee-accounts').resetHandlers(db, JWT_SECRET);
      if (!await verifyLogin(user, req.body.code)) {
        return res.status(400).json({ code: 400, message: '登录验证码错误或已失效，请重新获取' });
      }
    }
    const token = generateToken(user);

    await db.query('UPDATE users SET last_login = NOW() WHERE id = ?', [user.id]);
    const modules = await require('../services/access.service').getModules(user.role);

    res.status(200).json({
      code: 200,
      message: '登录成功',
      data: {
        token,
        user: {
          id: user.id,
          username: user.username,
          email: user.email,
          real_name: user.real_name,
          role: user.role,
          modules,
          department_id: user.department_id,
          department_name: user.department_name || null
        }
      }
    });
  } catch (error) {
    console.error('登录发生错误：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

exports.getCurrentUser = async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT id, username, email, phone, real_name, role, status, last_login, created_at, updated_at FROM users WHERE id = ?',
      [req.user.id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }
    res.status(200).json({ code: 200, message: '获取成功', data: { ...rows[0], modules: req.user.modules } });
  } catch (error) {
    console.error('获取当前用户失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

exports.getUsers = async (req, res) => {
  try {
    // 普通员工无用户管理权限
    if (!isGlobalAdmin(req.user) && !isDeptAdmin(req.user)) {
      return res.status(403).json({ code: 403, message: '权限不足' });
    }

    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const pageSize = Math.max(parseInt(req.query.pageSize) || 10, 1);
    const offset = (page - 1) * pageSize;
    const searchType = req.query.searchType || '';
    const keyword = req.query.keyword || '';
    const status = req.query.status || '';

    const conditions = [];
    const params = [];

    // 部门管理员只能看到本部门用户
    if (isDeptAdmin(req.user)) {
      if (!req.user.department_id) {
        return res.status(200).json({
          code: 200,
          message: '获取用户列表成功',
          data: { list: [], total: 0, page, pageSize }
        });
      }
      conditions.push('u.department_id = ?');
      params.push(req.user.department_id);
    }

    // 部门筛选：支持包含下级部门
    const departmentId = req.query.departmentId ? Number(req.query.departmentId) : null;
    if (departmentId) {
      const ids = [departmentId];
      if (req.query.withChildren === '1') {
        const [allDepts] = await db.query('SELECT id, parent_id FROM departments');
        const collect = (parentId) => {
          for (const dept of allDepts) {
            if (dept.parent_id === parentId) {
              ids.push(dept.id);
              collect(dept.id);
            }
          }
        };
        collect(departmentId);
      }
      conditions.push(`u.department_id IN (${ids.map(() => '?').join(', ')})`);
      params.push(...ids);
    }

    if (keyword) {
      if (searchType === 'username') {
        conditions.push('u.username LIKE ?');
        params.push(`%${keyword}%`);
      } else if (searchType === 'email') {
        conditions.push('u.email LIKE ?');
        params.push(`%${keyword}%`);
      } else if (searchType === 'phone') {
        conditions.push('u.phone LIKE ?');
        params.push(`%${keyword}%`);
      } else {
        conditions.push('(u.username LIKE ? OR u.email LIKE ? OR u.phone LIKE ? OR u.real_name LIKE ?)');
        params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
      }
    }
    if (status) {
      conditions.push('u.status = ?');
      params.push(status);
    }

    const whereSql = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

    const [[{ total }]] = await db.query(
      `SELECT COUNT(*) AS total FROM users u ${whereSql}`,
      params
    );
    const [rows] = await db.query(
      `SELECT u.id, u.username, u.email, u.phone, u.real_name, u.department_id, d.name AS department_name,
              u.role, u.status, u.last_login, u.created_at, u.updated_at
       FROM users u
       LEFT JOIN departments d ON u.department_id = d.id
       ${whereSql} ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );
    if (req.user.role === 'super_admin') {
      res.set('Cache-Control', 'private, no-store');
      await require('../services/employee-accounts').accountDetails(db, rows);
    }

    res.status(200).json({
      code: 200,
      message: '获取用户列表成功',
      data: {
        list: rows,
        total,
        page,
        pageSize
      }
    });
  } catch (error) {
    console.error('获取用户列表失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

exports.getUserById = async (req, res) => {
  try {
    if (!isGlobalAdmin(req.user) && !isDeptAdmin(req.user)) {
      return res.status(403).json({ code: 403, message: '权限不足' });
    }

    const { id } = req.params;
    const [rows] = await db.query(
      `SELECT u.id, u.username, u.email, u.phone, u.real_name, u.department_id,
              d.name AS department_name, u.role, u.status, u.last_login, u.created_at, u.updated_at
       FROM users u
       LEFT JOIN departments d ON u.department_id = d.id
       WHERE u.id = ?`,
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }
    if (isDeptAdmin(req.user) && rows[0].department_id !== req.user.department_id) {
      return res.status(403).json({ code: 403, message: '只能查看本部门用户' });
    }
    res.status(200).json({ code: 200, message: '获取用户成功', data: rows[0] });
  } catch (error) {
    console.error('获取用户失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

exports.createUser = async (req, res) => {
  try {
    if (!isGlobalAdmin(req.user) && !isDeptAdmin(req.user)) {
      return res.status(403).json({ code: 403, message: '权限不足' });
    }

    const { username, password, email, phone, real_name, department_id, role } = req.body;

    if (!username || !password) {
      return res.status(400).json({ code: 400, message: '用户名和密码为必填项' });
    }

    // 部门管理员强制归属本部门、且只能创建普通员工
    let targetDeptId = department_id;
    const userRole = role || 'user';

    if (isDeptAdmin(req.user)) {
      if (!req.user.department_id) {
        return res.status(400).json({ code: 400, message: '当前账号未分配部门，无法创建用户' });
      }
      if (userRole !== 'user') {
        return res.status(403).json({ code: 403, message: '部门管理员只能创建普通员工账号' });
      }
      targetDeptId = req.user.department_id;
    }

    if (!targetDeptId) {
      return res.status(400).json({ code: 400, message: '部门为必选项' });
    }

    const [existing] = await db.query('SELECT id FROM users WHERE username = ?', [username]);
    if (existing.length > 0) {
      return res.status(409).json({ code: 409, message: '用户名已存在' });
    }

    // 只有超级管理员才能创建超级管理员
    if (userRole === 'super_admin' && req.user.role !== 'super_admin') {
      return res.status(403).json({ code: 403, message: '无权创建超级管理员角色' });
    }

    // 验证角色是否存在
    const [roleRows] = await db.query('SELECT id FROM roles WHERE name = ?', [userRole]);
    if (roleRows.length === 0) {
      return res.status(400).json({ code: 400, message: '无效的角色' });
    }

    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

    const [result] = await db.query(
      'INSERT INTO users (username, password, email, phone, real_name, department_id, role, status) VALUES (?, ?, ?, ?, ?, ?, ?, 1)',
      [username, hashedPassword, email || null, phone || null, real_name || null, targetDeptId, userRole]
    );

    res.status(201).json({
      code: 200,
      message: '用户创建成功',
      data: { id: result.insertId, username, email: email || null, phone: phone || null, real_name: real_name || null, department_id: targetDeptId, role: userRole }
    });
  } catch (error) {
    console.error('创建用户失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

exports.updateProfile = async (req, res) => {
  try {
    const userId = req.user.id;
    const { username, password, email, phone, real_name } = req.body;

    const [existing] = await db.query('SELECT * FROM users WHERE id = ?', [userId]);
    if (existing.length === 0) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }

    const updateFields = [];
    const updateParams = [];

    if (username !== undefined) {
      const [managed] = await db.query('SELECT 1 FROM erp_employee_accounts a JOIN users u ON u.id=a.user_id WHERE u.id=? AND BINARY u.username<>?', [req.params.id ?? req.user.id, username]);
      if (managed.length) return res.status(409).json({ code: 409, message: '飞书工号请在飞书中修改后同步' });
      const [dup] = await db.query('SELECT id FROM users WHERE username = ? AND id != ?', [username, userId]);
      if (dup.length > 0) {
        return res.status(409).json({ code: 409, message: '用户名已被占用' });
      }
      updateFields.push('username = ?');
      updateParams.push(username);
    }
    if (password !== undefined && password !== '') {
      const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
      updateFields.push('password = ?');
      updateParams.push(hashedPassword);
    }
    if (email !== undefined) {
      updateFields.push('email = ?');
      updateParams.push(email || null);
    }
    if (phone !== undefined) {
      updateFields.push('phone = ?');
      updateParams.push(phone || null);
    }
    if (real_name !== undefined) {
      updateFields.push('real_name = ?');
      updateParams.push(real_name || null);
    }

    if (updateFields.length === 0) {
      return res.status(400).json({ code: 400, message: '没有需要更新的字段' });
    }

    updateFields.push('updated_at = NOW()');
    updateParams.push(userId);

    await saveUserFields(updateFields, updateParams, password);

    const [updated] = await db.query(
      'SELECT id, username, email, phone, real_name, role, status FROM users WHERE id = ?',
      [userId]
    );

    res.status(200).json({
      code: 200,
      message: '个人资料更新成功',
      data: updated[0]
    });
  } catch (error) {
    console.error('更新个人资料失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

exports.updateUser = async (req, res) => {
  try {
    if (!isGlobalAdmin(req.user) && !isDeptAdmin(req.user)) {
      return res.status(403).json({ code: 403, message: '权限不足' });
    }

    const { id } = req.params;
    const { username, password, email, phone, real_name, department_id, role, status } = req.body;

    const [existing] = await db.query('SELECT * FROM users WHERE id = ?', [id]);
    if (existing.length === 0) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }

    const targetUser = existing[0];
    if (targetUser.role === 'super_admin' &&
        (Number(req.user.id) !== Number(id) ||
         (role !== undefined && role !== 'super_admin') ||
         (status !== undefined && status !== 1))) {
      return res.status(403).json({ code: 403, message: '不能修改其他超级管理员，或取消超级管理员自身的权限' });
    }

    // 部门管理员只能管理本部门的普通员工，且不能调整部门与角色
    if (isDeptAdmin(req.user)) {
      if (!req.user.department_id || targetUser.department_id !== req.user.department_id) {
        return res.status(403).json({ code: 403, message: '只能管理本部门用户' });
      }
      if (targetUser.role !== 'user') {
        return res.status(403).json({ code: 403, message: '只能管理本部门的普通员工' });
      }
      if (department_id !== undefined && department_id !== req.user.department_id) {
        return res.status(403).json({ code: 403, message: '不能将用户调整到其他部门' });
      }
      if (role !== undefined && role !== 'user') {
        return res.status(403).json({ code: 403, message: '无权修改用户角色' });
      }
    }

    const updateFields = [];
    const updateParams = [];

    if (username !== undefined) {
      const [managed] = await db.query('SELECT 1 FROM erp_employee_accounts a JOIN users u ON u.id=a.user_id WHERE u.id=? AND BINARY u.username<>?', [req.params.id ?? req.user.id, username]);
      if (managed.length) return res.status(409).json({ code: 409, message: '飞书工号请在飞书中修改后同步' });
      const [dup] = await db.query('SELECT id FROM users WHERE username = ? AND id != ?', [username, id]);
      if (dup.length > 0) {
        return res.status(409).json({ code: 409, message: '用户名已被占用' });
      }
      updateFields.push('username = ?');
      updateParams.push(username);
    }
    if (password !== undefined && password !== '') {
      const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
      updateFields.push('password = ?');
      updateParams.push(hashedPassword);
    }
    if (email !== undefined) {
      updateFields.push('email = ?');
      updateParams.push(email);
    }
    if (phone !== undefined) {
      updateFields.push('phone = ?');
      updateParams.push(phone);
    }
    if (real_name !== undefined) {
      updateFields.push('real_name = ?');
      updateParams.push(real_name);
    }
    if (department_id !== undefined) {
      updateFields.push('department_id = ?');
      updateParams.push(department_id || null);
    }
    if (role !== undefined) {
      const currentUser = existing[0];
      if (currentUser.role === 'super_admin' && req.user.id !== Number(id)) {
        return res.status(403).json({ code: 403, message: '不能修改其他超级管理员的角色' });
      }
      // 只有超级管理员才能将用户设为超级管理员
      if (role === 'super_admin' && req.user.role !== 'super_admin') {
        return res.status(403).json({ code: 403, message: '无权设置超级管理员角色' });
      }
      // 验证角色是否存在
      const [roleCheck] = await db.query('SELECT id FROM roles WHERE name = ?', [role]);
      if (roleCheck.length === 0) {
        return res.status(400).json({ code: 400, message: '无效的角色' });
      }
      updateFields.push('role = ?');
      updateParams.push(role);
    }
    if (status !== undefined) {
      const currentUser = existing[0];
      if (currentUser.role === 'super_admin' && req.user.id !== Number(id)) {
        return res.status(403).json({ code: 403, message: '不能禁用其他超级管理员' });
      }
      updateFields.push('status = ?');
      updateParams.push(status);
    }

    if (updateFields.length === 0) {
      return res.status(400).json({ code: 400, message: '没有需要更新的字段' });
    }

    updateFields.push('updated_at = NOW()');
    updateParams.push(id);

    await saveUserFields(updateFields, updateParams, password);

    res.status(200).json({ code: 200, message: '用户更新成功' });
  } catch (error) {
    console.error('更新用户失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

exports.toggleUserStatus = async (req, res) => {
  try {
    if (!isGlobalAdmin(req.user) && !isDeptAdmin(req.user)) {
      return res.status(403).json({ code: 403, message: '权限不足' });
    }

    const { id } = req.params;
    const { status } = req.body;

    if (status !== 0 && status !== 1) {
      return res.status(400).json({ code: 400, message: '状态值无效，必须为 0 或 1' });
    }

    const [existing] = await db.query('SELECT id, role, status, department_id FROM users WHERE id = ?', [id]);
    if (existing.length === 0) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }

    const targetUser = existing[0];

    // 部门管理员只能启停本部门普通员工
    if (isDeptAdmin(req.user)) {
      if (!req.user.department_id || targetUser.department_id !== req.user.department_id) {
        return res.status(403).json({ code: 403, message: '只能管理本部门用户' });
      }
      if (targetUser.role !== 'user') {
        return res.status(403).json({ code: 403, message: '只能管理本部门的普通员工' });
      }
    }

    if (targetUser.role === 'super_admin') {
      return res.status(403).json({ code: 403, message: '不能停用/启用超级管理员' });
    }

    if (targetUser.status === status) {
      return res.status(200).json({
        code: 200,
        message: status === 1 ? '用户已处于启用状态' : '用户已处于停用状态',
        data: { id: Number(id), status }
      });
    }

    await db.query('UPDATE users SET status = ?, updated_at = NOW() WHERE id = ?', [status, id]);

    res.status(200).json({
      code: 200,
      message: status === 1 ? '用户已启用' : '用户已停用',
      data: { id: Number(id), status }
    });
  } catch (error) {
    console.error('切换用户状态失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

exports.deleteUser = async (req, res) => {
  try {
    const { id } = req.params;

    const [existing] = await db.query('SELECT role FROM users WHERE id = ?', [id]);
    if (existing.length === 0) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }

    if (existing[0].role === 'super_admin') {
      return res.status(403).json({ code: 403, message: '不能删除超级管理员' });
    }

    await db.query('DELETE FROM users WHERE id = ?', [id]);
    res.status(200).json({ code: 200, message: '用户删除成功' });
  } catch (error) {
    console.error('删除用户失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};
