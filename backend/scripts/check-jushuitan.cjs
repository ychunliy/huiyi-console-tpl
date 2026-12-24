const { loadConfig, listShops, shopIdOf } = require('../services/jushuitan-client.service.cjs');

const targets = [
  ['天猫', '淘宝天猫', 'gr旗舰店'],
  ['京东', '京东商城', 'GR官方旗舰店'],
  ['抖音', '头条放心购', 'GR摩托车装备旗舰店'],
];

function idCounts(shops) {
  const counts = new Map();
  for (const shop of shops) {
    const id = shopIdOf(shop);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

function summarizeIds(shops) {
  const counts = idCounts(shops);
  const missing = shops.filter((shop) => shop?.shop_id == null || shop.shop_id === '').length;
  return {
    missing,
    invalid: shops.length - [...counts.values()].reduce((sum, n) => sum + n, 0) - missing,
    duplicate: [...counts.values()].filter((n) => n > 1).length,
  };
}

function matchTargets(shops) {
  const counts = idCounts(shops);
  return targets.map(([channel, site, title]) => {
    const matches = shops.filter((shop) => shop?.shop_site === site
      && [shop.shop_name, shop.platform_shop_name, shop.nick, shop.short_name].some(
        (name) => typeof name === 'string' && name.trim().toLowerCase() === title.toLowerCase(),
      ));
    const id = matches.length === 1 ? shopIdOf(matches[0]) : null;
    const reason = matches.length !== 1 ? `未唯一匹配（${matches.length} 家）`
      : !id ? '名称已匹配，但店铺 ID 缺失或无效'
        : counts.get(id) !== 1 ? '名称已匹配，但店铺 ID 重复' : null;
    return { channel, title, count: matches.length, id: reason ? null : id, reason };
  });
}

async function main() {
  const shops = await listShops(loadConfig(), { inspectInvalidIds: true });
  console.log('聚水潭店铺接口已连通（只读，未查订单、未写数据库）。');
  const { missing, invalid, duplicate } = summarizeIds(shops);
  console.log(`返回 ${shops.length} 条店铺记录：缺少 ID ${missing} 条，ID 格式无效 ${invalid} 条，重复 ID ${duplicate} 个。`);
  for (const { channel, title, id, reason } of matchTargets(shops)) {
    if (id) {
      console.log(`${channel} · ${title}：已匹配（店铺 ID ${id}）`);
    } else {
      console.log(`${channel} · ${title}：${reason}`);
      process.exitCode = 2;
    }
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { matchTargets, summarizeIds };
