const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { imageMaxMB } = require('../config/product-fields.json');

const uploadDir = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
    cb(null, name);
  }
});

const fileFilter = (req, file, cb) => {
  const allowed = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
  const ext = path.extname(file.originalname).toLowerCase();
  if (allowed.includes(ext)) {
    cb(null, true);
  } else {
    cb(new Error('不支持的文件格式，仅支持 jpg/jpeg/png/gif/webp'));
  }
};

const upload = multer({
  storage,
  fileFilter,
  // Busboy emits the limit event at equality; allow exactly the advertised size.
  limits: { fileSize: imageMaxMB * 1024 * 1024 + 1 }
});

module.exports = upload;
