const { setTimeout: wait } = require('node:timers/promises');
const { createHash } = require('node:crypto');
const { api, appClient } = require('./feishu-client');
const { targets, mkDepartment, mkTeams } = require('./sales-teams.service');

class DirectoryError extends Error {}

async function list(call, path, params) {
  const url = new URL(`${api}/contact/v3/${path}`);
  url.search = new URLSearchParams({ department_id_type: 'open_department_id', page_size: '50', ...params });
  const seen = new Set(), items = [];
  for (;;) {
    const result = await call(url.href);
    if (!result.ok) throw new DirectoryError(`飞书读取失败（${result.reason}），请检查应用凭证及通讯录读取权限。`);
    const data = result.data?.data;
    if (!Array.isArray(data?.items) || typeof data.has_more !== 'boolean') throw new DirectoryError('飞书未返回完整的通讯录列表。');
    items.push(...data.items);
    if (!data.has_more) return items;
    if (!data.page_token || seen.has(data.page_token)) throw new DirectoryError('飞书分页不完整，请稍后重试。');
    seen.add(data.page_token);
    url.searchParams.set('page_token', data.page_token);
  }
}

// Only the internal stable reference is retained for confirmed ERP bindings.
// Keep private message recipients out of the directory snapshot.
async function fetchDirectory(call) {
  const rows = await list(call, 'departments/0/children', { fetch_child: 'true' });
  if (!rows.length) throw new DirectoryError('未读到部门，请检查飞书通讯录的可访问数据范围。');
  const byId = new Map();
  for (const row of rows) {
    const { open_department_id: id, parent_department_id: parent, name } = row;
    if (typeof name !== 'string' || !name.trim()) throw new DirectoryError('看不到部门名称，请开通飞书「获取部门基础信息」并发布。');
    if (!id || !parent || byId.has(id)) throw new DirectoryError('飞书部门信息不完整，请重试。');
    byId.set(id, { name: name.trim(), parent });
  }
  const ids = [...byId.keys()];
  const departments = [];
  for (const [id, dept] of byId) {
    const path = [], seen = new Set();
    for (let cursor = id; cursor !== '0'; cursor = byId.get(cursor).parent) {
      if (seen.has(cursor) || !byId.has(cursor)) throw new DirectoryError('飞书部门层级不完整，请检查全部成员范围。');
      seen.add(cursor);
      path.unshift(byId.get(cursor).name);
    }
    departments.push({ name: dept.name, path: path.join(' / '), parent: ids.indexOf(dept.parent) });
  }
  const people = new Map();
  // -1 表示直属根部门；同一个人可以同时属于多个部门。
  for (let index = -1; index < ids.length; index++) {
    const users = await list(call, 'users/find_by_department', { department_id: ids[index] ?? '0', user_id_type: 'open_id' });
    for (const user of users) {
      const { status, open_id: id } = user;
      if (status?.is_resigned || status?.is_exited) continue;
      if (!id || typeof user.name !== 'string' || !user.name.trim()) throw new DirectoryError('看不到员工姓名，请开通飞书「获取用户基本信息」并发布。');
      const name = user.name.trim();
      const employeeNo = String(user.employee_no ?? '').trim();
      if (!people.has(id)) people.set(id, {
        name, employeeNo, departments: [], inactive: false, memberKey: createHash('sha256').update('feishu-product-member:' + id).digest('hex')
      });
      const person = people.get(id);
      Object.defineProperty(person, 'recipient', { value: id });
      if (person.name !== name || person.employeeNo !== employeeNo) throw new DirectoryError('飞书成员资料发生变化，请重新同步。');
      if (status?.is_frozen || status?.is_activated === false) person.inactive = true;
      if (!person.departments.includes(index)) person.departments.push(index);
    }
  }
  if (!people.size) throw new DirectoryError('飞书未返回成员，请检查通讯录范围。');
  return { departments, people: [...people.values()] };
}

// 统计使用独立小名单。即使某个销售部门改名或重名，也能查看全员，不覆盖旧的销售分组。
function salesMembers({ departments, people }) {
  const marked = new Set(mkTeams.flatMap(team => team.names));
  const members = {};
  for (const name of targets) {
    const indices = departments.flatMap((dept, i) => dept.name === name ? [i] : []);
    if (indices.length !== 1) return null;
    // MK 人员可能直属销售事业部，也可能位于其「MK销售」子部门，不纳入同级 GR 分支。
    if (name === mkDepartment) {
      const children = departments.flatMap((dept, i) => dept.parent === indices[0] && dept.name === 'MK销售' ? [i] : []);
      if (children.length > 1) return null;
      indices.push(...children);
    }
    members[name] = people.filter(p => !p.inactive && p.departments.some(i => indices.includes(i)))
      .map(p => p.name.replace(/^(?:MK销售|GR销售|GR国内代理销售|GR海外代理销售)\s*[-－]\s*/, ''))
      .filter(person => person && (name !== mkDepartment || marked.has(person)));
    if (!members[name].length) return null;
  }
  return members;
}

const running = new WeakMap();
async function syncDirectory(db, env = process.env, post = fetch, sleep = wait, { companyOnly = false } = {}) {
  const current = running.get(db);
  if (current) {
    if (companyOnly || !current.companyOnly) return current.promise;
    await current.promise.catch(() => {});
    return syncDirectory(db, env, post, sleep, { companyOnly });
  }
  const { FEISHU_SKU_APP_ID: id, FEISHU_SKU_APP_SECRET: secret } = env;
  if (!id || !secret) throw new DirectoryError('尚未配置飞书应用。');
  const promise = saveDirectory(db, appClient(post, id, secret, sleep), companyOnly);
  running.set(db, { companyOnly, promise });
  try { return await promise; } finally { running.delete(db); }
}

async function saveDirectory(db, call, companyOnly) {
  const directory = await fetchDirectory(call);
  if (!companyOnly && directory.people.some(p => p.employeeNo)) {
    await require('./employee-accounts').provision(db, directory.people);
  }
  const members = salesMembers(directory);
  directory.salesUpdated = !!members;
  await db.query(`CREATE TABLE IF NOT EXISTS feishu_directory (
    scope_key VARCHAR(16) PRIMARY KEY, members_json MEDIUMTEXT NOT NULL, synced_at TIMESTAMP NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  const snapshots = [['company', JSON.stringify(directory)]];
  if (members && !companyOnly) snapshots.push(['sales', JSON.stringify(members)]);
  // 公司与销售快照用一条语句写入；读报表不必加载全公司人员。
  await db.query(`INSERT INTO feishu_directory (scope_key, members_json, synced_at)
    VALUES ${snapshots.map(() => '(?, ?, CURRENT_TIMESTAMP)').join(', ')}
    ON DUPLICATE KEY UPDATE members_json=VALUES(members_json), synced_at=CURRENT_TIMESTAMP`, snapshots.flat());
}

module.exports = { DirectoryError, syncDirectory, fetchDirectory, salesMembers };
