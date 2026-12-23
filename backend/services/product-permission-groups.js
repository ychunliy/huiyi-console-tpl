const groups = require('../config/product-permission-groups.json');
const { readSnapshot } = require('./sales-teams.service');

const validMemberKey = key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key);
const groupById = new Map(groups.map(group => [group.id, group]));
const bindingSchemas = new WeakMap();
const scopeSchemas = new WeakMap();
function ensureBindings(db) {
  if (bindingSchemas.has(db)) return bindingSchemas.get(db);
  const ready = db.query(`CREATE TABLE IF NOT EXISTS product_field_account_links (
    account_id INT UNSIGNED NOT NULL PRIMARY KEY,
    member_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    updated_by INT UNSIGNED NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(error => {
    bindingSchemas.delete(db);
    throw error;
  });
  bindingSchemas.set(db, ready);
  return ready;
}

function defaultScope(group) {
  return {
    departments: group.paths.map(path => ({ path, includeChildren: !!group.includeChildren })),
    includeMembers: [], excludeMembers: []
  };
}

function directoryGroups(snapshot, configured = groups, scopes = new Map()) {
  const directory = snapshot?.members;
  const departments = directory?.departments || [];
  const people = directory?.people || [];
  const counts = new Map();
  for (const dept of departments) counts.set(dept.path, (counts.get(dept.path) || 0) + 1);
  const resolved = configured.map(group => {
    const custom = scopes.get(group.id);
    const scope = custom ?? defaultScope(group);
    const paths = scope.departments.map(dept => dept.path);
    const pathsFound = paths.every(path => counts.get(path) === 1);
    const indices = new Set(departments.flatMap((dept, i) => scope.departments.some(({ path, includeChildren }) =>
      counts.get(path) === 1 && counts.get(dept.path) === 1 &&
      (dept.path === path || (includeChildren && dept.path?.startsWith(path + ' / ')))) ? [i] : []));
    const included = new Set(scope.includeMembers), excluded = new Set(scope.excludeMembers);
    const members = people.filter(person => !person.inactive && !excluded.has(person.memberKey) &&
      (included.has(person.memberKey) || person.departments.some(index => indices.has(index))));
    const pending = !custom && group.pending;
    return {
      ...group, paths, scope, custom: !!custom, ready: pathsFound && !pending, members,
      issue: pending ? 'pending' : !pathsFound ? 'missing' : null
    };
  });
  return { groups: resolved, people, departments };
}

function memberGroups(directory, memberKey) {
  if (!validMemberKey(memberKey)) return [];
  const matches = directory.people.filter(person => person.memberKey === memberKey && !person.inactive);
  if (matches.length !== 1) return [];
  return directory.groups.filter(group => group.ready && group.members.includes(matches[0]));
}

function scopeError(status, message) {
  return Object.assign(new Error(message), { status });
}

function normalizeScope(value) {
  if (!value || !Array.isArray(value.departments) || value.departments.length > 1000 ||
      !Array.isArray(value.includeMembers) || !Array.isArray(value.excludeMembers) ||
      value.includeMembers.length + value.excludeMembers.length > 5000 ||
      ![...value.includeMembers, ...value.excludeMembers].every(validMemberKey)) {
    throw scopeError(400, '请提交有效的飞书部门和人员范围');
  }
  const paths = new Set(), members = new Set([...value.includeMembers, ...value.excludeMembers]);
  if (members.size !== value.includeMembers.length + value.excludeMembers.length) {
    throw scopeError(400, '人员不能重复或同时加入和排除');
  }
  const departments = value.departments.map(dept => {
    if (!dept || typeof dept.path !== 'string' || !dept.path.trim() || dept.path.length > 2048 ||
        typeof dept.includeChildren !== 'boolean' || paths.has(dept.path)) {
      throw scopeError(400, '请选择有效且不重复的飞书部门');
    }
    paths.add(dept.path);
    return { path: dept.path, includeChildren: dept.includeChildren };
  });
  return { departments, includeMembers: value.includeMembers, excludeMembers: value.excludeMembers };
}

async function readScopes(db) {
  try {
    const [rows] = await db.query('SELECT group_id, scope_json FROM product_field_group_scopes');
    return new Map(rows.map(row => [row.group_id, normalizeScope(JSON.parse(row.scope_json))]));
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE') return new Map();
    throw error;
  }
}

async function saveGroupScope(db, rawId, value, actor) {
  if (!/^[1-9]\d{0,9}$/.test(rawId)) throw scopeError(400, '请选择有效的产品权限组');
  const groupId = Number(rawId);
  if (!groupById.has(groupId)) throw scopeError(404, '未找到该产品权限组');
  const scope = value === null ? null : normalizeScope(value);
  if (scope) {
    const snapshot = await readSnapshot(db, 'company');
    if (!snapshot) throw scopeError(409, '请先同步飞书通讯录');
    const deptCounts = new Map(), memberCounts = new Map();
    for (const { path } of snapshot.members.departments) deptCounts.set(path, (deptCounts.get(path) || 0) + 1);
    for (const { memberKey, inactive } of snapshot.members.people) {
      if (!inactive) memberCounts.set(memberKey, (memberCounts.get(memberKey) || 0) + 1);
    }
    if (scope.departments.some(({ path }) => deptCounts.get(path) !== 1) ||
        [...scope.includeMembers, ...scope.excludeMembers].some(key => memberCounts.get(key) !== 1)) {
      throw scopeError(409, '部门或人员已不在当前通讯录，或无法唯一识别。请刷新后重新选择');
    }
  }
  if (!scopeSchemas.has(db)) {
    scopeSchemas.set(db, db.query(`CREATE TABLE IF NOT EXISTS product_field_group_scopes (
      group_id INT UNSIGNED NOT NULL PRIMARY KEY,
      scope_json MEDIUMTEXT NOT NULL,
      updated_by INT UNSIGNED NOT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(error => {
      scopeSchemas.delete(db);
      throw error;
    }));
  }
  await scopeSchemas.get(db);
  if (scope === null) {
    await db.query('DELETE FROM product_field_group_scopes WHERE group_id=?', [groupId]);
  } else {
    await db.query(`INSERT INTO product_field_group_scopes (group_id, scope_json, updated_by)
      VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE scope_json=VALUES(scope_json), updated_by=VALUES(updated_by), updated_at=CURRENT_TIMESTAMP`,
    [groupId, JSON.stringify(scope), actor]);
  }
}

async function groupRulesFor(db, userId, binding) {
  // SELECT the link only when the table exists. First-time reads need no DDL.
  if (!binding) {
    try {
      const [[row]] = await db.query('SELECT member_key FROM product_field_account_links WHERE account_id=?', [userId]);
      binding = row;
    } catch (error) {
      if (error.code === 'ER_NO_SUCH_TABLE') return null;
      throw error;
    }
  }
  if (!binding) return null;
  const [snapshot, scopes] = await Promise.all([readSnapshot(db, 'company'), readScopes(db)]);
  const directory = directoryGroups(snapshot, groups, scopes);
  return memberGroups(directory, binding.member_key).map(group => group.id);
}

async function groupSettings(db) {
  const [snapshot, scopes] = await Promise.all([readSnapshot(db, 'company'), readScopes(db)]);
  const directory = directoryGroups(snapshot, groups, scopes);
  let rows;
  try {
    [rows] = await db.query('SELECT account_id, member_key FROM product_field_account_links');
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
    rows = [];
  }
  const linked = new Map(rows.map(row => [row.member_key, row.account_id]));
  const active = directory.people.filter(person => !person.inactive);
  const indices = new Map(active.map((person, index) => [person, index]));
  const memberCounts = new Map();
  for (const { memberKey } of active) memberCounts.set(memberKey, (memberCounts.get(memberKey) || 0) + 1);
  const people = active.map(person => ({
    memberKey: validMemberKey(person.memberKey) && memberCounts.get(person.memberKey) === 1 ? person.memberKey : null,
    name: person.name,
    paths: person.departments.map(index => directory.departments[index]?.path || '公司直属'),
    departmentPaths: person.departments.flatMap(index => directory.departments[index]?.path ?? []),
    accountId: linked.get(person.memberKey) ?? null
  }));
  return {
    syncedAt: snapshot?.syncedAt ?? null,
    linkable: people.some(person => person.memberKey),
    departments: directory.departments.map(({ path }) => ({ path })),
    bindings: rows.map(row => ({
      accountId: row.account_id, memberKey: row.member_key,
      groups: memberGroups(directory, row.member_key).map(group => group.id)
    })),
    people,
    groups: directory.groups.map(group => ({
      id: group.id, name: group.name, paths: group.paths, issue: group.issue, scope: group.scope, custom: group.custom,
      memberIndices: group.members.map(person => indices.get(person))
    }))
  };
}

async function linkAccount(db, rawId, value, actor) {
  if (!/^[1-9]\d{0,9}$/.test(rawId) || Number(rawId) > 2147483647 ||
      (value !== null && !validMemberKey(value))) {
    throw Object.assign(new Error('请指定有效的 ERP 账号和飞书成员'), { status: 400 });
  }
  const id = Number(rawId);
  const [[account]] = await db.query("SELECT id FROM users WHERE id=? AND role <> 'super_admin'", [id]);
  if (!account) throw Object.assign(new Error('未找到可绑定的 ERP 账号'), { status: 404 });
  if (value !== null) {
    const snapshot = await readSnapshot(db, 'company');
    if (snapshot?.members?.people?.filter(person => !person.inactive && person.memberKey === value).length !== 1) {
      throw Object.assign(new Error('飞书成员已变更，请刷新通讯录后重新选择'), { status: 409 });
    }
  }
  await ensureBindings(db);
  if (value === null) {
    await db.query('DELETE FROM product_field_account_links WHERE account_id=?', [id]);
  } else {
    // Do not use ON DUPLICATE KEY UPDATE: a member-key collision must not relink another account.
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query('DELETE FROM product_field_account_links WHERE account_id=?', [id]);
      await connection.query('INSERT INTO product_field_account_links (account_id, member_key, updated_by) VALUES (?, ?, ?)', [id, value, actor]);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      if (error.code === 'ER_DUP_ENTRY') {
        throw Object.assign(new Error('该飞书成员已绑定其他 ERP 账号，请先核对并解除原绑定'), { status: 409 });
      }
      throw error;
    } finally { connection.release(); }
  }
}

module.exports = { groups, groupById, directoryGroups, memberGroups, groupRulesFor, groupSettings, linkAccount, saveGroupScope };
