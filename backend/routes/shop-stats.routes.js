const express = require('express');
const router = express.Router();
const controller = require('../controllers/shop-stats.controller');
const { verifyToken } = require('../middleware/auth');
router.get('/', verifyToken, controller.getShopStats);
module.exports = router;
