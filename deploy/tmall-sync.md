# 天猫 GR 旗舰店每日订单同步

## 授权和试拉

在淘宝开放平台用自研商家身份接入。应用需要能够读取 GR 旗舰店的卖家信息和交易订单。确认应用获准调用 `taobao.user.seller.get` 和 `taobao.trades.simple.sold.get`，并取得该店铺授权的 Session。

按淘宝开放平台的商家后台系统要求，将接口程序部署在聚石塔。现有写库脚本只适用于获准直接访问的塔内 ERP 数据库。若目标 ERP 在塔外，先确认允许传出的字段和奇门对接方式，完成对接后再上线。

按 `backend/.env.tmall.example` 在运行机器的私有目录配置应用密钥、Session 和淘宝卖家账号。卖家账号填写接口返回的完整昵称。配置文件仅对运行账号和管理员开放。

从 `backend` 运行只读检查。可选的 `--compare` 参数接受同一时间段、同一订单状态的千牛订单报表。

```sh
node --env-file=/path/to/.env.tmall.local scripts/check-tmall-orders.cjs
node --env-file=/path/to/.env.tmall.local scripts/check-tmall-orders.cjs --compare '/path/to/ExportOrderList.xlsx'
```

单独核对已付款或已发货报表时，可在命令末尾加 `--status paid` 或 `--status shipped`。只有表头的空报表需指定状态。对账按所选状态核对完整时间范围，`apiOnly` 表示只有接口返回的订单数。

检查输出北京时间范围及两个状态的单量。核对按订单号比较创建时间、状态和实付金额，输出汇总。订单可能在报表生成后改变状态，验收时用同一时段新导出的报表。

## 写入与每日执行

试拉核对通过后，在获准的塔内运行环境执行以下命令。首次入库复核通过后，将同一命令加入正式同步机的计划任务，设为每天北京时间 08:25（`Asia/Shanghai`，UTC+8）。若调度器只能用 UTC，设为每天 00:25。按实际应用要求配置 Session 续期，生产环境使用 `APP_ENV=production`。

```sh
APP_ENV=production node --env-file=/path/to/.env.tmall.local scripts/sync-tmall-orders.cjs --apply
```

每次按北京时间下单日期拉取含当天的 90 个自然日，并查询运行开始时已创建的订单。两种状态都完成分页并通过核对后才写库。成功返回 0 单是有效结果。订单按天猫平台和订单号更新。此前由接口同步、现已超出时间或状态范围的记录退出这两档列表，原记录可随之后的同步重新进入。未匹配的手动导入记录保留。
