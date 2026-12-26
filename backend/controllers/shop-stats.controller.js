const db = require('../config/db');
const { readShopStats, parseOptions } = require('../services/shop-stats.service');

exports.getShopStats = async (req, res) => {
  try {
    const options = parseOptions(req.query);
    const modules = req.user.modules || [];
    const sources = req.user.role === 'super_admin'
      ? ['orders', 'b2b_orders'] : ['orders', 'b2b_orders'].filter(key => modules.includes(key));
    if (!sources.length || (options.shipping === 'paid' && !sources.includes('orders')) ||
        (options.platform === 'b2b' && !sources.includes('b2b_orders')) ||
        (options.platform !== 'all' && options.platform !== 'b2b' && !sources.includes('orders'))) {
      return res.status(403).json({ code: 403, message: '没有对应订单的数据访问权限' });
    }
    const data = await readShopStats(db, options, sources);
    res.set('Cache-Control', 'no-store');
    return res.json({ code: 200, data });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ code: 400, message: error.message });
    console.error('店铺数据统计失败:', error.code || error.message);
    return res.status(500).json({ code: 500, message: '店铺数据加载失败，请重试' });
  }
};
