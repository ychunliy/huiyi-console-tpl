const { test } = require('node:test');
const assert = require('node:assert/strict');
const { importDirectoryDepartments } = require('../services/erp-directory-import');

function fixture(source, initial = []) {
  let saved = initial.map(row => ({ ...row }));
  let pending;
  const allowed = [];
  const connection = {
    async beginTransaction() { pending = saved.map(row => ({ ...row })); },
    async commit() { saved = pending; pending = undefined; },
    async rollback() { pending = undefined; },
    release() { allowed.push('release'); },
    async query(sql, args) {
      if (sql.startsWith('SELECT GET_LOCK')) return [[{ locked: 1 }]];
      if (sql.startsWith('SELECT RELEASE_LOCK')) return [[{}]];
      if (sql.startsWith('SELECT id, name, parent_id')) return [pending.map(row => ({ ...row }))];
      assert.match(sql, /^INSERT INTO departments /);
      const [name, parent_id] = args;
      assert.ok(!pending.some(row => row.name === name));
      const id = pending.reduce((max, row) => Math.max(max, row.id), 0) + 1;
      pending.push({ id, name, parent_id });
      return [{ insertId: id }];
    }
  };
  const db = {
    async getConnection() { allowed.push('open'); return connection; },
    async query(sql, args) {
      assert.match(sql, /^SELECT members_json, synced_at FROM feishu_directory /);
      assert.deepEqual(args, ['company']);
      return [source ? [{ members_json: JSON.stringify({ departments: source }) }] : []];
    }
  };
  return { db, allowed, rows: () => saved };
}

test('adds the Feishu hierarchy once; preserves existing records and separates same-name departments', async () => {
  const source = [
    { name: '数据管理', parent: 2 }, { name: '数据管理', parent: 3 },
    { name: '制造中心', parent: -1 }, { name: '研发中心', parent: -1 },
    { name: 'GR海外代理销售', parent: -1 }
  ];
  const data = fixture(source, [
    { id: 2, name: '制造中心', parent_id: null },
    { id: 3, name: 'GR海外销售', parent_id: null }
  ]);
  assert.deepEqual(await importDirectoryDepartments(data.db), { added: 4, total: 5 });
  assert.deepEqual(await importDirectoryDepartments(data.db), { added: 0, total: 5 });
  assert.deepEqual(data.rows(), [
    { id: 2, name: '制造中心', parent_id: null },
    { id: 3, name: 'GR海外销售', parent_id: null },
    { id: 4, name: '数据管理（制造中心）', parent_id: 2 },
    { id: 5, name: '研发中心', parent_id: null },
    { id: 6, name: '数据管理（研发中心）', parent_id: 5 },
    { id: 7, name: 'GR海外代理销售', parent_id: null }
  ]);
});

test('does not modify the ERP when the snapshot is missing, incomplete or cyclic', async () => {
  for (const source of [null, [], [{ name: '缺失上级', parent: 3 }], [{ name: '循环部门', parent: 0 }]]) {
    const data = fixture(source);
    await assert.rejects(importDirectoryDepartments(data.db), { status: 422 });
    assert.deepEqual(data.allowed, []);
  }
});

test('rolls back when an existing root name belongs elsewhere', async () => {
  const initial = [{ id: 4, name: '设计组', parent_id: 3 }];
  const data = fixture([{ name: '上级部门', parent: -1 }, { name: '设计组', parent: -1 }], initial);
  await assert.rejects(importDirectoryDepartments(data.db), { status: 422 });
  assert.deepEqual(data.rows(), initial);
  assert.deepEqual(data.allowed, ['open', 'release']);
});
