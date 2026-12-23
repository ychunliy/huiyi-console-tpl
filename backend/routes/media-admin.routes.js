// Management bridge: ERP JWT -> private media API. No service secret reaches the browser.
const express = require('express');
const http = require('node:http');
const https = require('node:https');
const { pipeline } = require('node:stream');
const { verifyToken } = require('../middleware/auth');
const db = require('../config/db');
const { accessFor } = require('../services/product-field-access');
const router = express.Router();
router.use(verifyToken);
router.use((req, res, next) => {
  const permission = /^\/h5-accounts(?:\/|$)/.test(req.path) ? 'h5_accounts' : 'materials';
  if (req.user.role !== 'super_admin' && !req.user.modules.includes(permission))
    return res.status(403).json({ code: 403, message: '没有此模块的访问权限' });
  next();
});
// Only expose the product fields needed for material model selectors.
router.get('/product-options', async (req, res, next) => {
  try {
    const access = await accessFor(db, req.user);
    res.set('Cache-Control', 'private, no-store');
    if (!access.visible.includes('model')) return res.json({ items: [] });
    const series = access.visible.includes('series') ? 'series' : "'' AS series";
    const scope = req.user.role === 'super_admin' ? '' : ' AND department_id = ?';
    const [rows] = await db.query(`SELECT DISTINCT model, ${series} FROM products
      WHERE model IS NOT NULL AND model <> ''${scope} ORDER BY model`, scope ? [req.user.department_id ?? null] : []);
    res.json({ items: rows });
  } catch (error) { next(error); }
});
router.use((req, res) => {
  const key = process.env.MEDIA_SERVICE_KEY;
  const base = process.env.MEDIA_SERVICE_URL || 'http://127.0.0.1:3001';
  if (!key || key.length < 32) return res.status(503).json({ message: '素材服务尚未配置，请设置 MEDIA_SERVICE_KEY' });
  const pathname = req.path;
  const allowed = /^\/(assets(?:\/[a-zA-Z0-9-]+)?|h5-accounts(?:\/[a-zA-Z0-9-]+(?:\/password)?)?|stats|metadata-options|oss-import)$/.test(pathname);
  const media = /^\/(file|demo)\/[a-zA-Z0-9_.-]+$/.test(pathname);
  if (!allowed && !media) return res.status(404).json({ message: '素材管理接口不存在' });
  if (pathname.endsWith('/password') && req.method !== 'POST') return res.sendStatus(405);
  if (media && req.method !== 'GET') return res.sendStatus(405);
  const targetPath = media ? pathname.replace(/^\/file\//, '/media/').replace(/^\/demo\//, '/demo/') : `/api/admin${pathname}`;
  const target = new URL(targetPath + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''), base);
  if (!['http:', 'https:'].includes(target.protocol)) return res.status(503).json({ message: '素材服务地址不正确' });
  const headers = { 'X-ERP-Service-Key': key, 'X-Requested-With': 'GRXMedia' };
  // Forward the verified JWT user; never trust a browser-supplied operator header.
  headers['X-ERP-Operator'] = encodeURIComponent(String(req.user.username || req.user.name || req.user.id || 'ERP 管理员').slice(0, 100));
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  if (req.headers.range) headers.Range = req.headers.range;
  let json;
  if (req.is('application/json') && !['GET', 'HEAD'].includes(req.method)) {
    json = Buffer.from(JSON.stringify(req.body)); headers['Content-Length'] = String(json.length);
  } else if (req.headers['content-length']) headers['Content-Length'] = req.headers['content-length'];
  const upstream = (target.protocol === 'https:' ? https : http).request(target, { method: req.method, headers, timeout: 10 * 60_000 }, response => {
    res.status(response.statusCode || 502);
    for (const name of ['content-type', 'content-length', 'content-disposition', 'content-range', 'accept-ranges']) if (response.headers[name]) res.setHeader(name, response.headers[name]);
    res.setHeader('Cache-Control', 'private, no-store');
    pipeline(response, res, () => {});
  });
  upstream.on('timeout', () => upstream.destroy(new Error('Media service timeout')));
  upstream.on('error', () => { if (!res.headersSent && !res.destroyed) res.status(502).json({ message: '素材服务连接失败，请检查服务是否启动' }); else res.destroy(); });
  req.on('aborted', () => upstream.destroy());
  res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
  if (json) upstream.end(json);
  else if (['GET', 'HEAD'].includes(req.method)) upstream.end();
  else req.pipe(upstream);
});
module.exports = router;
