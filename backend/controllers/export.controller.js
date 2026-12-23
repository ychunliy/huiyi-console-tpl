const { productColumns, productFilter } = require('../services/product-fields');
const { accessFor, selectFields, safeRow } = require('../services/product-field-access');
const ExcelJS = require('exceljs');
const db = require('../config/db');

const firstImageUrl = (value) => {
  if (!value) return '';
  if (Array.isArray(value)) return value[0] || '';
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed[0] || '';
  } catch (e) {
    // 非 JSON，按单张图片路径处理
  }
  return String(value);
};

exports.exportProducts = async (req, res) => {
  try {
    const access = await accessFor(db, req.user);
    const { whereSql, params, error, status = 400 } = productFilter(req, access.visible);
    if (error) return res.status(status).json({ code: status, message: error });
    const columns = productColumns(req.query.series).filter(column => access.download.includes(column.key));
    if (!columns.length) return res.status(403).json({ code: 403, message: '当前没有可下载的产品字段' });
    const keys = columns.map(column => column.key);
    const [rows] = await db.query(`SELECT ${selectFields(keys).join(', ')} FROM products p ${whereSql} ORDER BY p.created_at DESC`, params);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('产品列表');
    sheet.columns = columns.map(({ key, header }) => ({
      key, header, width: Math.max(16, header.length * 2 + 4)
    }));

    const titleRow = sheet.getRow(1);
    titleRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF409EFF' }
    };
    titleRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
    titleRow.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    titleRow.height = 40;

    rows.forEach(row => {
      const output = safeRow(row, keys);
      for (const key of ['product_image', 'brand_package_image']) {
        if (keys.includes(key)) output[key] = firstImageUrl(output[key]);
      }
      sheet.addRow(output);
    });

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        row.alignment = { vertical: 'middle' };
      }
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename=products.xlsx');
    res.setHeader('Cache-Control', 'private, no-store');

    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('导出产品失败：', error);
    res.status(500).json({ code: 500, message: '导出失败', error: error.message });
  }
};

exports.exportUsers = async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT id, username, email, phone, real_name, role, status, last_login, created_at, updated_at FROM users ORDER BY created_at DESC'
    );

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('用户列表');

    sheet.columns = [
      { header: 'ID', key: 'id', width: 8 },
      { header: '用户名', key: 'username', width: 20 },
      { header: '邮箱', key: 'email', width: 25 },
      { header: '手机号', key: 'phone', width: 18 },
      { header: '真实姓名', key: 'real_name', width: 15 },
      { header: '角色', key: 'role', width: 15 },
      { header: '状态', key: 'status', width: 10 },
      { header: '最后登录', key: 'last_login', width: 20 },
      { header: '创建时间', key: 'created_at', width: 20 },
      { header: '更新时间', key: 'updated_at', width: 20 }
    ];

    const titleRow = sheet.getRow(1);
    titleRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
    titleRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF409EFF' }
    };
    titleRow.alignment = { horizontal: 'center', vertical: 'middle' };
    titleRow.height = 28;

    const roleMap = {
      super_admin: '超级管理员',
      admin: '管理员',
      user: '普通用户'
    };

    rows.forEach(row => {
      const data = { ...row };
      data.role = roleMap[row.role] || row.role;
      data.status = row.status === 1 ? '启用' : '停用';
      sheet.addRow(data);
    });

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        row.alignment = { vertical: 'middle' };
      }
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename=users.xlsx');

    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('导出用户失败：', error);
    res.status(500).json({ code: 500, message: '导出失败', error: error.message });
  }
};
