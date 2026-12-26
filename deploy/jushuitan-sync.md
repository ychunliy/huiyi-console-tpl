# 聚水潭京东 / 抖音每日同步

- 每天北京时间 **08:30**，阿里云先拉取；本机任务同一时段触发，等待约 3 分钟后拉取，以减少同一应用并发。
- 以北京时间的下单日期查询最近 90 个自然日，含当天截至实际拉取开始。只入库京东、抖音指定店铺的 `Sent`（已发货）和 `WaitConfirm`（已付款待审核），不改聚水潭订单状态。
- 同步核对店铺、日期、分页、订单号、状态、数量以及接口实际提供的金额和币种。两个店铺都拉完并通过校验后才提交。只清理这两家店的聚水潭来源中过期、或已证实不再符合状态的订单；发现范围内旧单异常缺失、冲突或写后核对不一致时保留旧数据。
- 接口没给出的币种和实付金额不补零、不猜测。已同步订单不作为已对账的销售业绩，不同步退款；退款对账限制见 [对账记录](jushuitan-reconciliation.md)。

## 查看运行结果

- 本机：Windows 任务计划 `Huiyi-Jushuitan-Sync`。管理员用户已登录、机器和数据库可用时运行。日志在后端 `logs/jushuitan-日期.log`。
- 阿里云：`systemctl list-timers huiyi-jushuitan.timer`；用 `journalctl -u huiyi-jushuitan.service -n 30` 查看运行结果。
- 日志末尾 `JST_SYNC_VERIFIED` 表示提交前核验通过，`JST_SYNC_FAILED` 表示本次失败。未核实的金额单数单独记录，不是错误或零元。

## 凭证维护

只需已有应用对这两家店铺的订单查询权限。这项任务不会要求订单修改、发货或退款权限。当前不会自动续签；
应在 Token 到期前通过聚水潭官方流程续期，并同步替换两端私有配置。不必把 Refresh Token 放到阿里云。
本机更新 `%LOCALAPPDATA%/HuiyiERP/jushuitan-token.local` 后，从本机 PowerShell 用现有加密连接更新线上：

```powershell
./deploy/stage-jushuitan-sync.ps1 -Node "$env:USERPROFILE/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe" -UpdateTokenOnly
```

凭证不放进代码仓库、部署包或聊天中。线上运行文件位于 `/opt/huiyi-jushuitan`，私有配置位于
`/etc/huiyi-jushuitan`，任务复用 ERP 的数据库配置和运行账号，不需要重启 ERP。
