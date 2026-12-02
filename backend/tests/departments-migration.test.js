const { test } = require('node:test');
const assert = require('node:assert/strict');
const migrateDepartments = require('../scripts/migrate-departments');

function database(fields) {
  const columns = new Set(fields);
  const queries = [];
  return {
    queries,
    async query(sql) {
      queries.push(sql);
      if (sql === 'SHOW COLUMNS FROM departments') {
        return [[...columns].map(Field => ({ Field }))];
      }
      const match = sql.match(/^ALTER TABLE departments ADD COLUMN `([^`]+)` /);
      assert.ok(match, `Unexpected mutation: ${sql}`);
      assert.ok(!columns.has(match[1]), 'Existing columns must be preserved');
      columns.add(match[1]);
      return [{ affectedRows: 0 }];
    }
  };
}

test('旧部门表补齐三个字段，重复执行不再修改结构', async () => {
  const db = database(['id', 'name', 'parent_id', 'sort_order', 'created_at']);
  assert.deepEqual(await migrateDepartments(db), ['manager_id', 'description', 'status']);
  assert.deepEqual(await migrateDepartments(db), []);
  assert.equal(db.queries.filter(sql => sql.startsWith('ALTER TABLE')).length, 3);
  assert.match(db.queries[3], /status.*NOT NULL DEFAULT 1/);
});

test('部分升级的数据库保留已有字段，只添加缺少的字段', async () => {
  const db = database(['id', 'manager_id', 'status']);
  assert.deepEqual(await migrateDepartments(db), ['description']);
  assert.equal(db.queries.length, 2);
});

test('数据库升级失败时报告错误，不伪装成功', async () => {
  const db = { async query() { throw new Error('permission denied'); } };
  await assert.rejects(migrateDepartments(db), /permission denied/);
});
