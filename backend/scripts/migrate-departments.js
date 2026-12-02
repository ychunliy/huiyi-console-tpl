/** 补齐部门字段，保留现有部门、用户及权限；可重复执行。 */
async function migrateDepartments(db) {
  const [columns] = await db.query('SHOW COLUMNS FROM departments');
  const existing = new Set(columns.map(column => column.Field));
  const additions = [
    ['manager_id', "INT DEFAULT NULL COMMENT '部门管理员用户ID'"],
    ['description', "VARCHAR(255) DEFAULT NULL COMMENT '部门描述'"],
    ['status', "TINYINT NOT NULL DEFAULT 1 COMMENT '状态: 1=启用, 0=停用'"]
  ];
  const added = [];
  for (const [name, definition] of additions) {
    if (existing.has(name)) continue;
    await db.query(`ALTER TABLE departments ADD COLUMN \`${name}\` ${definition}`);
    added.push(name);
  }
  return added;
}

if (require.main === module) {
  const db = require('../config/db');
  migrateDepartments(db)
    .then(added => {
      console.log(added.length ? `已补齐部门字段：${added.join(', ')}` : '部门字段已齐全，无需修改');
      process.exit(0);
    })
    .catch(error => {
      console.error('部门字段升级失败：', error.message);
      process.exit(1);
    });
}

module.exports = migrateDepartments;
