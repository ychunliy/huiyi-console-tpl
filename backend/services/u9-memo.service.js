const assert = require('node:assert/strict');
const { filtersFor } = require('./u9-snapshot.service');

async function downloadMemos(client, window) {
  const filters = filtersFor(client.organization, window).map(filter => ({ ...filter, Field: 'SO.' + filter.Field }));
  const query = {
    entity: 'UFIDA.U9.SM.SO.SOMemo', filters,
    fields: ['ID', 'SO.ID', 'SO.DocNo', 'SO.Org.Code', 'Description', 'LineNo', 'ModifiedOn'],
  };
  const inventory = await client.query({ ...query, pageSize: -1 });
  assert.ok(inventory.length, 'U9未返回任何备注，需复核');
  const rows = [];
  for (let page = 1; ; page++) {
    const batch = await client.query({ ...query, page, pageSize: 200 });
    if (!batch.length) break;
    rows.push(...batch);
    assert.ok(rows.length <= inventory.length, '备注分页重复或下载期间发生变化');
  }
  assert.deepEqual(rows, inventory, 'U9备注分页与完整清单不一致');
  const ids = new Set();
  const byOrder = new Map();
  for (const row of rows) {
    assert.ok(row.ID && !ids.has(row.ID), '备注ID缺失或重复');
    ids.add(row.ID);
    assert.equal(row.SO?.Org?.Code, client.organization);
    assert.ok(row.SO.ID && row.SO.DocNo && typeof row.Description === 'string', '订单备注不完整');
    assert.ok(!byOrder.has(row.SO.ID), '出现多条备注，需要确认报表连接规则');
    byOrder.set(row.SO.ID, { orderNo: row.SO.DocNo, text: row.Description.replace(/\r?\n/g, ' ') });
  }
  return byOrder;
}

function attachMemos(orders, memos) {
  const pending = new Map(memos);
  for (const order of orders) {
    const memo = pending.get(order.ID);
    if (memo) assert.equal(memo.orderNo, order.DocNo, '备注关联订单不一致');
    order.reportRemark = memo?.text ?? '';
    pending.delete(order.ID);
  }
  assert.equal(pending.size, 0, '存在未匹配的销售订单备注');
}

module.exports = { downloadMemos, attachMemos };
