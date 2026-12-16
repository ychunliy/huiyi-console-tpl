# B 端订单 Excel 完整导入

页面 `/b2b-orders` 默认打开「Excel 全部字段」，按文件原始行序展示全部 42 个字段，空白不补值，数值不按两位小数截断。横向滚动查看其余列，悬停查看完整文本，双击明细打开订单。可切换「订单汇总」，按订单筛选或查看详情。

原始行包含每行的供应商、业务员、采购单号等值，独立保存于明细 `raw_data`，不会用订单头覆盖。原始合计行单独保存、展示。原表未提供币种，导入时不推测币种。

「导入」默认选择全部日期。同单号覆盖更新，文件未包含的订单保留；相同来源内容重复导入保留订单及明细 ID。编辑订单会更新业务字段，原始 Excel 快照保留；再次导入可恢复文件数据。

## 数据库与接口

- `b2b_orders`：订单汇总，增加订单总利润、来源文件及内容校验值。
- `b2b_order_items`：行级金额、原始行号和完整源单元格。
- `b2b_import_files`：文件校验值、工作表字段和原始合计。
- `GET /api/b2b-orders/excel-rows`：原始明细分页及筛选，单页最多 200 行。
- 原有列表、详情、编辑、导入接口继续使用；接口均要求登录及相应模块权限。

金额字段使用 `DECIMAL(32,14)`，备注使用 `LONGTEXT`。订单未税总额取原表订单值，避免把每行重复的订单总额重复累计。原始数值同时保存在源 JSON 中。

## 迁移与导入

在 backend 目录执行，使用该环境正常配置的 Node.js 和数据库设置：

```powershell
node scripts/migrate-b2b-excel.js
node scripts/import-b2b-orders.js "D:/下载/SO20261215.xlsx" --no-sql
```

也可直接从页面导入；接口会检查并补齐 B 端表结构。部署后需重启后端并更新前端构建。

原有 SQL 导出命令也支持新增字段、原始行和合计，可用 `--sql-out` 指定导出位置。导出脚本会先写入其所配置的数据库，请确认运行环境。

## 本次本地核对

`SO20261215.xlsx`：销售订单表，9,128 笔订单、22,004 行明细、42 字段，业务日期 2025-03-01 至 2026-12-17。销售数量 2,233,436，价税合计 41,855,911.10。

核对报告位于 `test-results/b2b-SO20261215/reconciliation.json`，包含 924,168 个源单元格、352,064 个入库数值的逐项比较、API 调用与重复导入检查。导入前 B 端表为空，备份位于同目录 `before-import.json`。

相关验证：

```powershell
node --test backend/tests/b2b-excel.test.js backend/tests/lingxing-excel.test.js frontend/tests/session.test.mjs
node backend/tests/b2b-excel.integration.cjs "D:/下载/SO20261215.xlsx"
node backend/tests/b2b-excel.ui.cjs
```

集成验证会向本地 `huiyi_test` 实际导入该文件。浏览器验证需本地前端 5174、后端 3000、Playwright 及 Edge；必要时通过 `PLAYWRIGHT_MODULE` 指定 Playwright 包路径。验证使用独立浏览器会话，不修改用户当前登录。
