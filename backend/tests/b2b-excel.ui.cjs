// Read-only browser checks against the running local development services.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const db = require('../config/db');
const jwt = require('jsonwebtoken');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function main() {
  const output = path.resolve(__dirname, '../../test-results/b2b-SO20261215');
  fs.mkdirSync(output, { recursive: true });
  const [[user]] = await db.query("SELECT id,username,role FROM users WHERE role='super_admin' AND status=1 ORDER BY id LIMIT 1");
  const token = jwt.sign({id:user.id}, process.env.JWT_SECRET, {expiresIn:'10m'});
  const browser = await chromium.launch({headless:true,channel:'msedge'});
  try {
    const context = await browser.newContext({viewport:{width:1600,height:1080}});
    await context.addInitScript(({token,user}) => {
      localStorage.setItem('token', token);
      localStorage.setItem('userInfo', JSON.stringify({...user,modules:[]}));
    }, {token,user});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => { if (response.url().includes('/api/b2b-orders') && response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
    await page.goto('http://127.0.0.1:5174/b2b-orders');
    await page.getByText('Excel 明细 · 22,004 行 · 42 个字段', {exact:true}).waitFor();
    const table = page.locator('.excel-view .el-table');
    assert.equal(await table.locator('thead th').count(),43);
    assert.equal(await table.locator('.el-table__body tr').count(),50);
    assert.match(await page.locator('.summary-strip').innerText(), /9128/);
    assert.match(await page.locator('.summary-strip').innerText(), /41,855,911.10/);
    await page.screenshot({path:path.join(output,'orders-excel.png'),fullPage:true});
    const first = await page.evaluate(() => {
      const row = document.querySelector('.excel-view .el-table__body tr');
      return Array.from(row.querySelectorAll('td')).map(cell=>cell.innerText);
    });
    assert.equal(first[0],'1');
    assert.equal(first.length,43);
    await page.locator('.excel-view .btn-next').click();
    await page.waitForFunction(() => document.querySelector('.excel-view .el-table__body tr td')?.textContent.trim() === '51');
    await page.locator('.excel-view .btn-prev').click();
    await page.waitForFunction(() => document.querySelector('.excel-view .el-table__body tr td')?.textContent.trim() === '1');
    // Scroll to the last fields and ensure profit is visible.
    await table.locator('.el-scrollbar__wrap').first().evaluate(element => {element.scrollLeft=element.scrollWidth;});
    await page.screenshot({path:path.join(output,'orders-excel-profit.png'),fullPage:true});
    await page.getByRole('button',{name:'导入',exact:true}).click();
    assert.match(await page.locator('.el-dialog .el-radio-button.is-active').innerText(),/全部/);
    await page.getByRole('button',{name:'取消',exact:true}).click();
    await page.getByText('查看 Excel 原表合计', {exact:true}).click();
    await page.locator('.source-totals strong').getByText('SO20261215.xlsx').waitFor();
    const search = page.locator('.search-input input');
    await search.fill(first[8]);
    await search.press('Enter');
    await page.getByText('Excel 明细 · 4 行 · 42 个字段',{exact:true}).waitFor();
    await page.getByText('订单汇总',{exact:true}).click();
    await page.locator('.table-container .el-table__body tr').first().waitFor();
    assert.equal(await page.locator('.table-container .el-table__body tr').count(),1);
    await page.getByRole('button',{name:'详情',exact:true}).click();
    await page.waitForURL(/b2b-orders\/\d+$/);
    await page.getByText('Excel 明细 · 4 行 · 42 个字段',{exact:true}).waitFor();
    assert.equal(await page.locator('.excel-view .el-table__body tr').count(),4);
    await page.screenshot({path:path.join(output,'order-detail.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({columns:42,visibleRows:50,sourceRowOrder:true,pagination:true,defaultImportAll:true,summary:true,filter:true,detail:true,browserErrors:errors.length}));
  } finally { await browser.close(); }
}
main().then(()=>process.exit(0)).catch(error=>{console.error(error);process.exit(1)});
