const { test } = require('node:test');
const assert = require('node:assert/strict');
const { dateWindow, filtersFor, downloadSnapshot } = require('../services/u9-snapshot.service');

const now = new Date('2026-12-16T00:00:00Z');
function row(id = '1') { return { ID: id, DocNo: 'SO' + id, BusinessDate: '2026-12-16 00:00:00',
  Org: { Code: '110' }, Status: { Value: '3', Name: '已核准' }, ModifiedOn: '2026-12-16 01:00:00',
  SOLines: [{ ID: 'line-' + id, DocLineNo: '10' }] }; }
function fake(transform = x => x) {
  const calls = [];
  return { organization: '110', calls, query: async options => {
    calls.push(options);
    let rows = options.pageSize === -1 ? [row()] : options.page === 1 ? [row()] : [];
    return transform(rows, options, calls);
  } };
}

test('使用北京时间计算90个自然日并保留半开上边界', () => {
  assert.deepEqual(dateWindow(now), { start: '2026-09-18', end: '2026-12-16', endExclusive: '2026-12-17' });
  assert.equal(dateWindow(new Date('2026-12-15T16:01:00Z')).end, '2026-12-16');
  assert.deepEqual(filtersFor('110', dateWindow(now)).map(f => [f.Field, f.Operator, f.Value]), [
    ['Org.Code', 'eq', '110'], ['Status', 'eq', '3'],
    ['BusinessDate', 'le', '2026-09-18 00:00:00'], ['BusinessDate', 'gt', '2026-12-17 00:00:00'],
  ]);
});
test('两遍分页与前后源端清单一致才通过，并继续查询至空页', async () => {
  const client = fake();
  const result = await downloadSnapshot(client, { now, pageSize: 1 });
  assert.equal(result.report.sourceOrders, 1);
  assert.equal(result.report.sourceLines, 1);
  assert.equal(result.report.full42FieldMappingVerified, false);
  assert.equal(client.calls.filter(c => c.page === 2).length, 2);
  assert.equal(client.calls.filter(c => c.pageSize === -1).length, 2);
});
test('空数据、错误状态、跨组织和日期异常都拒绝', async () => {
  for (const mutate of [
    rows => [], rows => rows.map(r => ({ ...r, Org: { Code: '100' } })),
    rows => rows.map(r => ({ ...r, Status: { Value: '1', Name: '开立' } })),
    rows => rows.map(r => ({ ...r, BusinessDate: '2026-09-17' })),
    rows => rows.map(r => ({ ...r, SOLines: [] })),
  ]) await assert.rejects(downloadSnapshot(fake(mutate), { now }));
});
test('遗漏分页、分页重复以及下载过程中的字段变化都拒绝', async () => {
  await assert.rejects(downloadSnapshot(fake((rows, opts) => opts.pageSize === -1 ? [row(), row('2')] : rows), { now }));
  await assert.rejects(downloadSnapshot(fake((rows, opts) => opts.pageSize === -1 ? rows : [row()]), { now, pageSize: 1 }));
  await assert.rejects(downloadSnapshot(fake((rows, opts, calls) => {
    const pass = calls.filter(c => c.page === 1 && c.pageSize !== -1).length;
    return rows.map(r => ({ ...r, Memo: pass >= 2 ? 'changed' : 'initial' }));
  }), { now }));
});
