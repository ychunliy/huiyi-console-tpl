const { readSnapshot } = require('./sales-teams.service');

const unavailable = message => Object.assign(new Error(message), { status: 422 });

// Add department records only. A matching name under a different parent is
// not the same department and must not inherit its accounts or permissions.
async function importDirectoryDepartments(db) {
  const snapshot = await readSnapshot(db, 'company');
  const source = snapshot?.members?.departments;
  if (!Array.isArray(source) || !source.length) {
    throw unavailable('尚无飞书组织架构，请先在部门管理同步飞书通讯录。');
  }
  const byPath = new Set();
  const visiting = new Set(), ordered = new Map(), counts = new Map();
  for (const dept of source) {
    if (typeof dept?.name !== 'string' || !dept.name.trim() || dept.name.length > 100 ||
        !Number.isInteger(dept.parent) || dept.parent < -1 || dept.parent >= source.length) {
      throw unavailable('飞书部门信息不完整，请重新同步通讯录。');
    }
    counts.set(dept.name, (counts.get(dept.name) || 0) + 1);
  }
  function visit(index) {
    if (ordered.has(index)) return ordered.get(index);
    if (visiting.has(index)) throw unavailable('飞书部门层级异常，请重新同步通讯录。');
    visiting.add(index);
    const dept = source[index];
    const path = dept.parent === -1 ? dept.name : visit(dept.parent) + ' / ' + dept.name;
    if (byPath.has(path)) throw unavailable('飞书中存在相同部门路径，无法安全加入。');
    byPath.add(path);
    visiting.delete(index);
    ordered.set(index, path);
    return path;
  }
  source.forEach((_, index) => visit(index));

  const connection = await db.getConnection();
  let locked = false;
  let transacting = false;
  try {
    const [[lock]] = await connection.query("SELECT GET_LOCK(SHA2(CONCAT(DATABASE(), ':import-departments'), 256), 5) AS locked");
    locked = lock.locked === 1;
    if (!locked) throw unavailable('正在加入飞书部门，请稍后重试。');
    await connection.beginTransaction();
    transacting = true;
    const [existing] = await connection.query('SELECT id, name, parent_id FROM departments');
    const ids = new Map();
    let added = 0;
    for (const [index, path] of ordered) {
      const { name, parent } = source[index];
      const parentId = ids.get(parent) ?? null;
      const parentName = source[parent]?.name;
      const decorated = parentName ? (name + '（' + parentName + '）').slice(0, 100) : name;
      const original = existing.filter(row => row.name === name && row.parent_id === parentId);
      const alternate = decorated === name ? [] : existing.filter(row => row.name === decorated && row.parent_id === parentId);
      if (original.length + alternate.length > 1) throw unavailable('ERP 中存在多个可匹配的部门：' + path);
      let record = original[0] || alternate[0];
      if (!record) {
        const needsSuffix = parentId != null && (counts.get(name) > 1 || existing.some(row => row.name === name));
        const displayName = needsSuffix ? decorated : name;
        if (existing.some(row => row.name === displayName)) {
          throw unavailable('ERP 中存在同名但不同归属的部门：' + path);
        }
        const [result] = await connection.query(
          'INSERT INTO departments (name, parent_id, description, status) VALUES (?, ?, ?, 1)',
          [displayName, parentId, ('飞书组织架构：' + path).slice(0, 255)]
        );
        record = { id: result.insertId, name: displayName, parent_id: parentId };
        existing.push(record);
        added++;
      }
      ids.set(index, record.id);
    }
    await connection.commit();
    transacting = false;
    return { added, total: source.length };
  } catch (error) {
    if (transacting) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') throw unavailable('ERP 中有同名部门，请检查归属后重试。');
    throw error;
  } finally {
    try {
      if (locked) await connection.query("SELECT RELEASE_LOCK(SHA2(CONCAT(DATABASE(), ':import-departments'), 256))");
    } finally {
      connection.release();
    }
  }
}

module.exports = { importDirectoryDepartments };
