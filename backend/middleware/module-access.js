const { verifyToken } = require('./auth');
const { moduleForRequest } = require('../services/access.service');

module.exports = (req, res, next) => {
  const path = req.path.replace(/\/+$/, '');
  if ((req.method === 'POST' && ['/login', '/users/login', '/users/reset-code', '/users/reset-account'].includes(path)) ||
      (req.method === 'GET' && ['/health', '/douyin/oauth/callback'].includes(path))) return next();
  verifyToken(req, res, () => {
    const required = moduleForRequest(req.path, req.method);
    if (req.user.role === 'super_admin' || required === null ||
        (required.length && required.some(key => req.user.modules.includes(key)))) return next();
    res.status(403).json({ code: 403, message: '没有此模块的访问权限' });
  });
};
