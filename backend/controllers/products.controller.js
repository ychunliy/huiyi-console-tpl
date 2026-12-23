const db = require('../config/db');
const { notifySkuUpdated } = require('../services/sku-notification.service');
const { productValues, productChanges, productFilter } = require('../services/product-fields');
const { accessFor, selectFields, safeRow } = require('../services/product-field-access');
const forbidden = res => res.status(403).json({ code: 403, message: '没有相应的产品字段权限' });
const listMetadata = ['id', 'created_at', 'updated_at'];
const noStore = res => res.set('Cache-Control', 'private, no-store');

exports.getProductAccess = async (req, res, next) => {
  try {
    noStore(res).json({ code: 200, data: await accessFor(db, req.user) });
  } catch (error) { next(error); }
};

exports.getProducts = async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const pageSize = Math.max(parseInt(req.query.pageSize) || 10, 1);
    const offset = (page - 1) * pageSize;
    const access = await accessFor(db, req.user);
    const { whereSql, params, error, status = 400 } = productFilter(req, access.visible);
    if (error) return res.status(status).json({ code: status, message: error });

    let total = 0, rows = [];
    if (access.visible.length) {
      [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM products p ${whereSql}`, params);
      const selection = [...listMetadata.map(key => 'p.' + key), ...selectFields(access.visible)];
      [rows] = await db.query(`SELECT ${selection.join(', ')} FROM products p ${whereSql} ORDER BY p.created_at DESC LIMIT ? OFFSET ?`, [...params, pageSize, offset]);
    }

    noStore(res).status(200).json({
      code: 200,
      message: '获取产品列表成功',
      data: {
        list: rows.map(row => safeRow(row, access.visible, listMetadata)),
        access,
        total,
        page,
        pageSize
      }
    });
  } catch (error) {
    console.error('获取产品列表失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

exports.getProductById = async (req, res) => {
  try {
    const id = req.params.id || req.query.id;
    if (!id) {
      return res.status(400).json({ code: 400, message: '缺少产品ID' });
    }
    const access = await accessFor(db, req.user);
    if (!access.visible.length) return forbidden(res);
    const [rows] = await db.query(`SELECT p.id, p.department_id, ${selectFields(access.visible).join(', ')} FROM products p WHERE p.id = ?`, [id]);
    if (rows.length === 0) {
      return res.status(404).json({ code: 404, message: '未找到该产品' });
    }

    // 非超管需校验产品所属部门
    if (req.user.role !== 'super_admin') {
      if (req.user.department_id == null || rows[0].department_id !== req.user.department_id) {
        return res.status(403).json({ code: 403, message: '无权查看该产品' });
      }
    }

    noStore(res).status(200).json({
      code: 200,
      message: '获取产品详情成功',
      data: safeRow(rows[0], access.visible, ['id']),
      access
    });
  } catch (error) {
    console.error('获取产品详情失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

const hasText = value => typeof value === 'string' && value.trim().length > 0;

exports.addProduct = async (req, res) => {
  try {
    const { productName, sku } = req.body;

    // sku和product_name为必填项
    if (!hasText(productName) || !hasText(sku)) {
      return res.status(400).json({ code: 400, message: '产品名称和SKU是必填项' });
    }

    const access = await accessFor(db, req.user);
    const values = productValues(req.body);
    if (!access.canCreate || Object.keys(values).some(key => !access.visible.includes(key))) return forbidden(res);
    values.department_id = req.user.department_id ?? null;
    values.created_by = req.user.id;
    const [result] = await db.query('INSERT INTO products SET ?', [values]);

    void notifySkuUpdated('create');
    res.status(201).json({
      code: 200,
      message: '产品添加成功',
      data: { id: result.insertId }
    });
  } catch (error) {
    console.error('添加产品发生错误：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

exports.updateProduct = async (req, res) => {
  try {
    const id = req.params.id;
    if (!id) {
      return res.status(400).json({ code: 400, message: '缺少产品ID' });
    }

    const [[current]] = await db.query('SELECT * FROM products WHERE id = ?', [id]);
    if (!current) return res.status(404).json({ code: 404, message: '产品未找到' });
    if (req.user.role !== 'super_admin' && (req.user.department_id == null || current.department_id !== req.user.department_id)) {
      return res.status(403).json({ code: 403, message: '无权操作该产品' });
    }

    const access = await accessFor(db, req.user);
    const values = productValues(req.body);
    if (!access.canEdit || Object.keys(values).some(key => !access.visible.includes(key))) return forbidden(res);
    const { product_name: productName, sku } = values;
    // A legacy blank name may stay blank, but never erase a name already filled in.
    if ((Object.hasOwn(values, 'sku') && !hasText(sku)) ||
        (Object.hasOwn(values, 'product_name') && !hasText(productName) && hasText(current.product_name))) {
      return res.status(400).json({ code: 400, message: '产品名称和SKU是必填项' });
    }
    const changes = productChanges(req.body, current);
    if (!hasText(productName)) delete changes.product_name;
    if (!Object.keys(changes).length) {
      return res.status(200).json({ code: 200, message: '产品更新成功' });
    }

    const [result] = await db.query('UPDATE products SET ? WHERE id = ?', [changes, id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ code: 404, message: '产品未找到' });
    }
    if (result.changedRows !== 0) void notifySkuUpdated('update');
    res.status(200).json({ code: 200, message: '产品更新成功' });
  } catch (error) {
    console.error('更新产品失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};

exports.deleteProduct = async (req, res) => {
  try {
    const id = req.params.id;
    if (!id) {
      return res.status(400).json({ code: 400, message: '缺少产品 ID' });
    }

    const access = await accessFor(db, req.user);
    if (!access.canDelete) return forbidden(res);
    // 非超管需校验产品所属部门
    if (req.user.role !== 'super_admin') {
      const [check] = await db.query('SELECT department_id FROM products WHERE id = ?', [id]);
      if (check.length === 0 || req.user.department_id == null || check[0].department_id !== req.user.department_id) {
        return res.status(403).json({ code: 403, message: '无权操作该产品' });
      }
    }

    const [result] = await db.query('DELETE FROM products WHERE id = ?', [id]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ code: 404, message: '产品未找到，可能已被删除' });
    }

    void notifySkuUpdated('delete');
    res.status(200).json({ code: 200, message: '产品删除成功' });
  } catch (error) {
    console.error('删除产品失败：', error);
    res.status(500).json({ code: 500, message: '服务器内部错误', error: error.message });
  }
};
