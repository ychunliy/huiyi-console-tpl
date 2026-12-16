// Explicit local reset: delete the complete B2B dataset, then insert the workbook.
// Keeps deletion and insertion in one transaction so failures restore old data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const XLSX = require('xlsx');
const db = require('../config/db');
const jwt = require('jsonwebtoken');
const { COLUMNS, ORDER_FIELDS, ITEM_FIELDS, numericFields, parseB2bWorkbook, ensureB2bSchema, decimalSum } = require('../services/b2b-excel.service');
const { compareSnapshots, reconcileStoredData } = require('../services/b2b-reconciliation.service');

async function main() {
  assert.ok(['127.0.0.1', 'localhost'].includes(process.env.DB_HOST), 'This script is for the local database only');
  assert.equal(process.env.DB_NAME, 'huiyi_test');
  assert.ok(process.argv[2], 'Specify the replacement workbook');
  const buffer = fs.readFileSync(process.argv[2]), fileName = path.basename(process.argv[2]);
  const hash = createHash('sha256').update(buffer).digest('hex');
  const orders = parseB2bWorkbook(buffer, fileName), expectedItems = orders.flatMap(order => order.items);
  // Compare independently read source cells before deleting anything.
  const workbook = XLSX.read(buffer, {type:'buffer'});
  let checkedCells = 0;
  for (const sheet of orders.source.sheets) {
    const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[sheet.name], {header:1,raw:true,defval:null,blankrows:true});
    const headerIndex = matrix.findIndex(row=>row.includes('单据编号行'));
    const header = matrix[headerIndex];
    assert.deepEqual(sheet.headers, COLUMNS.map(column=>column.label));
    const byRow = new Map(expectedItems.filter(item=>JSON.parse(item.raw_data).sheet===sheet.name).map(item=>[item.source_row,item]));
    let sourceCount = 0;
    for (let i=headerIndex+1;i<matrix.length;i++) {
      const row = matrix[i];
      if (!(row[header.indexOf('单据编号行')] || row[header.indexOf('单据编号')])) continue;
      const item = byRow.get(i+1);
      assert.ok(item, `Missing source row ${i+1}`);
      assert.deepEqual(JSON.parse(item.raw_data).values, sheet.headers.map(label=>row[header.indexOf(label)]??null));
      checkedCells += sheet.headers.length;
      sourceCount++;
    }
    assert.equal(sourceCount, sheet.rows);
  }
  await ensureB2bSchema(db);
  const [[user]] = await db.query("SELECT id FROM users WHERE role='super_admin' AND status=1 ORDER BY id LIMIT 1");
  assert.ok(user);
  const headers = {Authorization:`Bearer ${jwt.sign({id:user.id},process.env.JWT_SECRET,{expiresIn:'10m'})}`};
  async function api(endpoint) {
    const response = await fetch('http://127.0.0.1:3000/api/b2b-orders'+endpoint, {headers,signal:AbortSignal.timeout(30000)});
    const json = await response.json();
    assert.equal(response.status,200,JSON.stringify(json));
    return json.data;
  }
  const beforeApi = await api('?page=1&pageSize=1');
  const conn = await db.getConnection();
  const output = path.resolve(__dirname,'../../test-results',`b2b-reset-${path.parse(fileName).name}-${new Date().toISOString().replace(/[:.]/g,'-')}`);
  fs.mkdirSync(output,{recursive:true});
  let report;
  try {
    await conn.beginTransaction();
    const before = {}, oldIds = new Set();
    let previousItems = [];
    for (const table of ['b2b_orders','b2b_order_items','b2b_import_files']) {
      const [rows] = await conn.query(`SELECT * FROM ${table} FOR UPDATE`);
      before[table] = rows.length;
      if (table==='b2b_orders') for (const row of rows) oldIds.add(row.id);
      if (table==='b2b_order_items') previousItems = rows;
      const backupFile = path.join(output,table+'.jsonl');
      const fd = fs.openSync(backupFile,'wx');
      try { for (const row of rows) fs.writeSync(fd,JSON.stringify(row)+'\n'); }
      finally { fs.closeSync(fd); }
    }
    assert.equal(beforeApi.total,before.b2b_orders,'Running API must point to the same database');
    const changes = compareSnapshots(previousItems, expectedItems, { organization: '110' });
    fs.writeFileSync(path.join(output,'changes.json'),JSON.stringify(changes,null,2));
    fs.writeFileSync(path.join(output,'backup-manifest.json'),JSON.stringify({database:process.env.DB_NAME,time:new Date().toISOString(),source:fileName,hash,before},null,2));
    console.log(JSON.stringify({stage:'backed-up',before,backup:output}));
    const deleted = {};
    for (const table of ['b2b_order_items','b2b_orders','b2b_import_files']) {
      const [result] = await conn.query(`DELETE FROM ${table}`);
      deleted[table] = result.affectedRows;
      assert.equal(deleted[table],before[table]);
      const [[empty]] = await conn.query(`SELECT COUNT(*) AS n FROM ${table}`);
      assert.equal(empty.n,0);
    }
    // Plain INSERT only. There is no overwrite/upsert path in this operation.
    for (let offset=0;offset<orders.length;offset+=100) {
      const values = orders.slice(offset,offset+100).map(order=>ORDER_FIELDS.map(field=>order[field]??null));
      await conn.query(`INSERT INTO b2b_orders (${ORDER_FIELDS.map(field=>'`'+field+'`').join(',')}) VALUES ?`,[values]);
    }
    const [savedOrders] = await conn.query('SELECT * FROM b2b_orders');
    const byOrder = new Map(savedOrders.map(order=>[order.order_no,order]));
    assert.equal(savedOrders.length,orders.length);
    for (const order of savedOrders) assert.ok(!oldIds.has(order.id),'New orders must not reuse old order records');
    for (let offset=0;offset<expectedItems.length;offset+=100) {
      const values=expectedItems.slice(offset,offset+100).map(item=>[byOrder.get(item.order_no).id,...ITEM_FIELDS.map(field=>item[field]??null)]);
      await conn.query(`INSERT INTO b2b_order_items (order_id,${ITEM_FIELDS.map(field=>'`'+field+'`').join(',')}) VALUES ?`,[values]);
    }
    await conn.query('INSERT INTO b2b_import_files (file_hash,file_name,source_data) VALUES (?,?,?)',[hash,fileName,JSON.stringify(orders.source)]);
    const [savedItems] = await conn.query('SELECT * FROM b2b_order_items');
    // This must pass before COMMIT. Any duplicate, missing line, field mismatch or
    // wrong parent causes the existing transaction to roll back in full.
    const reconciliation = reconcileStoredData(orders, savedOrders, savedItems, { organization: '110' });
    assert.equal(savedItems.length,expectedItems.length);
    const byItem = new Map(savedItems.map(item=>[item.order_no+'|'+item.line_no,item]));
    for (const item of expectedItems) {
      const actual = byItem.get(item.order_no+'|'+item.line_no);
      assert.ok(actual);
      assert.equal(actual.raw_data,item.raw_data);
      assert.equal(actual.source_row,item.source_row);
      for (const field of numericFields) assert.equal(actual[field]===null?null:Number(actual[field]),item[field]);
      assert.equal(actual.remark,item.remark);
    }
    for (const order of orders) {
      const actual = byOrder.get(order.order_no);
      for (const field of ['item_count','total_amount','untaxed_amount','purchase_amount','refund_amount','gross_profit','order_profit'])
        assert.equal(actual[field]===null?null:Number(actual[field]),order[field]===null?null:Number(order[field]));
      assert.equal(actual.source_file,fileName);
    }
    report = {database:process.env.DB_NAME,file:fileName,hash,mode:'delete-all-then-insert',deleted,
      orders:orders.length,items:expectedItems.length,fields:COLUMNS.length,checkedCells,
      quantity:decimalSum(orders.map(order=>order.item_count)),amount:decimalSum(orders.map(order=>order.total_amount)),
      allSourceCellsMatch:true,allStoredNumbersMatch:true,oldOrderIdsRemoved:true,backup:output,
      reconciliation,changes:{added:changes.added.length,removed:changes.removed.length,changed:changes.changed.length}};
    fs.writeFileSync(path.join(output,'precommit-reconciliation.json'),JSON.stringify(report,null,2));
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({stage:'replacement-transaction',rolledBack:true,
      message:String(error.message).slice(0,1500),time:new Date().toISOString()},null,2));
    throw error;
  }
  finally { conn.release(); }
  // Verify the live page endpoints see only the replacement data.
  const list = await api('?page=1&pageSize=1'), excel = await api('/excel-rows?page=1&pageSize=1');
  assert.equal(list.total,report.orders);
  assert.equal(list.summary.lines,report.items);
  assert.equal(excel.total,report.items);
  assert.equal(excel.files.length,1);
  assert.equal(excel.files[0].name,fileName);
  assert.equal(excel.list[0].source.file,fileName);
  report.liveApiVerified = true;
  fs.writeFileSync(path.join(output,'reconciliation.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
}
main().then(()=>process.exit(0)).catch(error=>{console.error(error);process.exit(1)});
