const db = require('../config/db');
const { ensureB2bSchema } = require('../services/b2b-excel.service');
ensureB2bSchema(db).then(() => { console.log('B端订单完整 Excel 字段迁移完成'); process.exit(0); })
  .catch(error => { console.error(error.message); process.exit(1); });
