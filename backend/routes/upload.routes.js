const express = require('express');
const router = express.Router();
const upload = require('../middleware/upload');
const uploadController = require('../controllers/upload.controller');
const { imageMaxMB } = require('../config/product-fields.json');

router.post('/image', upload.single('file'), uploadController.uploadImage, (err, req, res, next) => {
  if (err.code !== 'LIMIT_FILE_SIZE') return next(err);
  return res.status(413).json({ code: 413, message: `图片大小不能超过 ${imageMaxMB}MB` });
});

module.exports = router;
