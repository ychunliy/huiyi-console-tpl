const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig, listShops } = require('../services/jushuitan-client.service.cjs');
const { matchTargets, summarizeIds } = require('../scripts/check-jushuitan.cjs');

const config = loadConfig({
  JUSHUITAN_APP_KEY: 'fake-key',
  JUSHUITAN_APP_SECRET: 'fake-secret',
  JUSHUITAN_ACCESS_TOKEN: 'fake-token',
});

const page = (page_index, datas, has_next = false, data_count = datas.length) => ({
  code: 0, data: { page_index, datas, has_next, data_count },
});

test('uses the same signed read-only request as the PowerShell check, with redirects disabled', async () => {
  const shops = await listShops(config, {
    now: () => 1730000000000,
    fetchImpl: async (url, request) => {
      assert.equal(url, 'https://openapi.jushuitan.com/open/shops/query');
      assert.equal(request.method, 'POST');
      assert.equal(request.redirect, 'error');
      assert.equal(request.headers['content-type'], 'application/x-www-form-urlencoded;charset=UTF-8');
      assert.equal(request.body.get('charset'), 'UTF-8');
      assert.equal(request.body.get('biz'), '{"page_index":1,"page_size":10,"shop_ids":[]}');
      assert.equal(request.body.get('sign'), '6e491b4cc6e517e7e8fccf156c351d59');
      assert.equal(request.body.has('app_secret'), false);
      return Response.json(page(1, [{ shop_id: 1 }]));
    },
  });
  assert.deepEqual(shops, [{ shop_id: 1 }]);
});

test('reports whitelist and connection failures without returning the upstream message or credentials', async () => {
  await assert.rejects(listShops(config, {
    fetchImpl: async () => Response.json({ code: 110, msg: 'sensitive' }),
  }), { message: '聚水潭 110：本次运行的公网出口 IP 未通过应用白名单验证。' });
  await assert.rejects(listShops(config, {
    fetchImpl: async () => { throw new Error('sensitive'); },
  }), { message: '聚水潭店铺接口连接失败或超时（未获得响应）。' });
  assert.throws(() => loadConfig({ JUSHUITAN_APP_KEY: '****' }), /未发出请求/);
});

test('140 reports only known field names mentioned in the response, never raw details', async () => {
  await assert.rejects(listShops(config, {
    fetchImpl: async () => Response.json({
      code: 140, msg: 'sensitive page_size', data: { biz: { shop_ids: 'private', customer: 'private' } },
    }),
  }), { message: '聚水潭 140：店铺查询参数未通过校验（第 1 页）；返回内容提及字段：page_size、biz、shop_ids。' });
  await assert.rejects(listShops(config, {
    fetchImpl: async () => Response.json({ code: 140, msg: '参数不符合规范' }),
  }), { message: '聚水潭 140：店铺查询参数未通过校验（第 1 页）；返回内容未指出具体字段。' });
});

test('paginates and refuses repeated IDs or missing pages', async () => {
  const fetchPages = (...pages) => async () => Response.json(pages.shift());
  const first = page(1, [{ shop_id: 1 }], true, 2);
  assert.deepEqual(await listShops(config, {
    fetchImpl: fetchPages(first, page(2, [{ shop_id: '20000000000000000' }], false, 2)),
  }), [{ shop_id: 1 }, { shop_id: '20000000000000000' }]);
  await assert.rejects(listShops(config, {
    fetchImpl: fetchPages(first, page(2, [{ shop_id: '1' }], false, 2)),
  }), /重复/);
  await assert.rejects(listShops(config, {
    fetchImpl: fetchPages(first, page(3, [{ shop_id: 2 }], false, 2)),
  }), /分页/);
});

test('requires a unique exact name and site match; does not guess missing shop IDs', () => {
  const jd = { shop_id: 20, shop_site: '京东商城', nick: 'gr官方旗舰店' };
  const shops = [
    { shop_id: 10, shop_site: '淘宝天猫', platform_shop_name: 'GR旗舰店' },
    { shop_id: 30, shop_site: '京东商城', shop_name: 'GR摩托车装备旗舰店' },
    jd, { ...jd, shop_id: 21 },
  ];
  assert.deepEqual(matchTargets(shops).map(({ count, id }) => [count, id]), [[1, '10'], [2, null], [0, null]]);
});

test('read-only inspection summarizes anomalous rows without trusting their IDs', async () => {
  const rows = [
    { shop_id: 0 },
    {},
    { shop_id: 10, shop_site: '淘宝天猫', shop_name: 'gr旗舰店' },
    { shop_id: 20, shop_site: '京东商城', shop_name: 'GR官方旗舰店' },
    { shop_id: '20' },
    { shop_id: -1, shop_site: '头条放心购', shop_name: 'GR摩托车装备旗舰店' },
  ];
  const fetchImpl = async () => Response.json(page(1, rows));
  await assert.rejects(listShops(config, { fetchImpl }), /无效/);
  const shops = await listShops(config, { fetchImpl, inspectInvalidIds: true });
  assert.deepEqual(summarizeIds(shops), { missing: 1, invalid: 2, duplicate: 1 });
  const [tmall, jd, douyin] = matchTargets(shops);
  assert.equal(tmall.id, '10');
  assert.equal(jd.id, null);
  assert.match(jd.reason, /重复/);
  assert.equal(douyin.id, null);
  assert.match(douyin.reason, /无效/);
});
