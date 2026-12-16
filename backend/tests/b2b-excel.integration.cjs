// Explicit local import and reconciliation of the user-supplied workbook.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const XLSX = require('xlsx');
require('../config/load-env');
const db = require('../config/db');
const jwt = require('jsonwebtoken');
const { COLUMNS, parseB2bWorkbook, numericFields, ensureB2bSchema, decimalSum, buildB2bSchemaSql } = require('../services/b2b-excel.service');

async function main() {
  assert.ok(['127.0.0.1','localhost'].includes(process.env.DB_HOST));
  assert.equal(process.env.DB_NAME, 'huiyi_test');
  const sourceFile = process.argv[2];
  assert.ok(sourceFile, 'Specify the workbook path');
  const buffer = fs.readFileSync(sourceFile), fileName = path.basename(sourceFile);
  const parsed = parseB2bWorkbook(buffer, fileName);
  const expected = parsed.flatMap(order => order.items);
  // Independent source reader checks the parser has not skipped any source cell.
  const wb = XLSX.read(buffer, { type:'buffer' });
  const matrix = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {header:1,raw:true,defval:null});
  const independentRows = matrix.slice(2).filter(row => row[7] || row[6]);
  assert.equal(expected.length,independentRows.length);
  const sourceByRow = new Map(expected.map(item => [item.source_row, JSON.parse(item.raw_data)]));
  independentRows.forEach((row,index) => assert.deepEqual(sourceByRow.get(index+3).values, row.slice(0,42)));
  assert.equal(parsed.length,9128);
  assert.equal(expected.length,22004);

  const backupDir = path.resolve(__dirname,'../../test-results/b2b-SO20261215');
  fs.mkdirSync(backupDir,{recursive:true});
  const [beforeOrders] = await db.query('SELECT * FROM b2b_orders');
  const [beforeItems] = await db.query('SELECT * FROM b2b_order_items');
  const backup = path.join(backupDir,'before-import.json');
  if (!fs.existsSync(backup)) fs.writeFileSync(backup,JSON.stringify({time:new Date().toISOString(),database:process.env.DB_NAME,orders:beforeOrders,items:beforeItems}));
  await ensureB2bSchema(db);
  // Verify the standalone SQL upgrade is executable and can be applied again.
  for (const statement of buildB2bSchemaSql().split(';').map(s=>s.trim()).filter(Boolean)) await db.query(statement);

  // Exercise real multipart upload, authentication, list and details APIs.
  const port = '3106';
  const server = spawn(process.execPath,['app.js'], {cwd:path.join(__dirname,'..'),env:{...process.env,PORT:port,HOST:'127.0.0.1'},windowsHide:true,stdio:['ignore','pipe','pipe']});
  const logs = fs.createWriteStream(path.join(backupDir,'api.log'));
  server.stdout.pipe(logs); server.stderr.pipe(logs);
  const base=`http://127.0.0.1:${port}/api`;
  try {
    let ready=false;
    for(let i=0;i<80;i++) {
      if(server.exitCode!==null) throw new Error('Backend exited, inspect api.log');
      try { ready=(await fetch(base+'/health',{signal:AbortSignal.timeout(500)})).ok; } catch {}
      if(ready) break;
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    assert.ok(ready,'Backend started');
    const [[user]]=await db.query("SELECT id FROM users WHERE role='super_admin' AND status=1 ORDER BY id LIMIT 1");
    assert.ok(user);
    const headers={Authorization:`Bearer ${jwt.sign({id:user.id},process.env.JWT_SECRET,{expiresIn:'10m'})}`};
    const call=async endpoint=>{
      const response=await fetch(base+endpoint,{headers,signal:AbortSignal.timeout(30000)});
      const json=await response.json(); assert.equal(response.status,200,JSON.stringify(json));return json.data;
    };
    async function upload() {
      const form=new FormData();form.set('range','all');form.append('files',new Blob([buffer]),fileName);
      const response=await fetch(base+'/b2b-orders/import',{method:'POST',headers,body:form,signal:AbortSignal.timeout(600000)});
      const json=await response.json();assert.equal(response.status,200,JSON.stringify(json));
      assert.equal(json.data.orders,parsed.length);assert.equal(json.data.items,expected.length);
      assert.equal(json.data.files[0].error,null);assert.equal(json.data.files[0].skipped,0);
      return json.data;
    }
    const result=await upload();
    const [savedOrders]=await db.query('SELECT * FROM b2b_orders');
    const [savedItems]=await db.query('SELECT * FROM b2b_order_items');
    const ordersByNo=new Map(savedOrders.map(order=>[order.order_no,order]));
    const itemsByKey=new Map(savedItems.map(item=>[item.order_no+'|'+item.line_no,item]));
    let checkedCells=0,checkedNumbers=0;
    for(const expectedItem of expected) {
      const item=itemsByKey.get(expectedItem.order_no+'|'+expectedItem.line_no);
      assert.ok(item);
      assert.equal(item.raw_data,expectedItem.raw_data);
      assert.deepEqual(JSON.parse(item.raw_data),JSON.parse(expectedItem.raw_data));
      for(const field of numericFields) {
        if(expectedItem[field]===null) assert.equal(item[field],null);
        else assert.equal(Number(item[field]),expectedItem[field],`${item.order_no}/${item.line_no}: ${field}`);
        checkedNumbers++;
      }
      assert.equal(item.remark,expectedItem.remark);
      checkedCells+=COLUMNS.length;
    }
    for(const order of parsed) {
      const saved=ordersByNo.get(order.order_no);
      for(const field of ['item_count','total_amount','untaxed_amount','purchase_amount','refund_amount','gross_profit','order_profit'])
        assert.equal(Number(saved[field]),Number(order[field]),`${order.order_no}: ${field}`);
      assert.equal(saved.line_count,order.items.length);
    }
    const list=await call('/b2b-orders?page=1&pageSize=10');
    assert.equal(list.total,savedOrders.length);assert.equal(list.summary.lines,savedItems.length);
    const excel=await call('/b2b-orders/excel-rows?page=1&pageSize=50');
    assert.equal(excel.total,savedItems.length);assert.equal(excel.columns.length,42);
    assert.equal(excel.list[0].source.row,3);
    assert.equal(excel.files[0].sheets[0].totals.length,1);
    const detail=await call('/b2b-orders/'+ordersByNo.get(parsed[0].order_no).id);
    assert.equal(detail.items.length,parsed[0].items.length);
    const filtered=await call('/b2b-orders/excel-rows?keyword='+encodeURIComponent(parsed[0].order_no));
    assert.equal(filtered.total,parsed[0].items.length);
    const unauthenticated=await fetch(base+'/b2b-orders/excel-rows');assert.equal(unauthenticated.status,401);
    const idsBefore=savedItems.map(item=>item.id).sort((a,b)=>a-b);
    await upload();
    const [idsAfter]=await db.query('SELECT id FROM b2b_order_items ORDER BY id');
    assert.deepEqual(idsAfter.map(item=>item.id),idsBefore,'Identical reimport keeps row IDs and row count');
    const report={file:fileName,database:process.env.DB_NAME,orders:parsed.length,items:expected.length,fields:COLUMNS.length,
      checkedCells,checkedNumbers,quantity:decimalSum(parsed.map(o=>o.item_count)),amount:decimalSum(parsed.map(o=>o.total_amount)),
      grossProfit:decimalSum(parsed.map(o=>o.gross_profit)),orderProfit:decimalSum(parsed.map(o=>o.order_profit)),
      allSourceCellsMatch:true,allStoredNumbersMatch:true,footerPreserved:true,apiVerified:true,reimportStable:true,importResult:result};
    fs.writeFileSync(path.join(backupDir,'reconciliation.json'),JSON.stringify(report,null,2));
    console.log(JSON.stringify({...report,importResult:undefined},null,2));
  } finally { server.kill(); logs.end(); }
}
main().then(()=>process.exit(0)).catch(error=>{console.error(error);process.exit(1)});
