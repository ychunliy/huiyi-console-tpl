# 聚水潭首次连接检查（只读）

沿用领星/U9 的做法：先在实际跑同步的机器上运行独立检查脚本，再接数据同步。
如果阿里云 ECS 的出口 IP 已经在应用白名单里，不重复添加，也不在个人电脑重试。

1. 按 ERP 平时的上线方式，把 `backend/scripts/check-jushuitan.cjs` 和
   `backend/services/jushuitan-client.service.cjs` 放到线上后端的对应目录。
   不用替换整站、不用重启服务，也不用新增定时任务。
2. 参照 `backend/.env.jushuitan.example`，在服务器上仅管理员和运行账号可读的非公开位置
   （建议权限 `600`）创建独立的 `.env.jushuitan.local`，填写 App Key、App Secret 和
   当前有效的 Access Token。不需要复制包含 refresh token 的整个本地文件。
   如果密钥曾出现在截图里，先通过聚水潭官方管理页面更换，再用有效凭证配置。
   不把真实配置放进部署包、Git、聊天或命令行参数，也不要覆盖 ERP 原有环境文件。
3. 用服务器上 ERP 现有的 Node，在后端目录执行（比如从宝塔终端运行）：

   ```sh
   node --env-file=/path/to/.env.jushuitan.local scripts/check-jushuitan.cjs
   ```

   把示例路径换成实际配置路径。脚本只调用店铺查询，不读取订单/售后，不写数据库，不打印凭证。
   只回传店铺匹配结果或错误码即可。

连接通过后还要验证京东、抖音的订单和售后权限；天猫需单独确认奇门授权。
这一步没有开始近 90 天同步，也没有安排线上定时任务。

## 线上京东、抖音单日订单检查

1. 把 `huiyi-jushuitan-orders-check.zip` 上传并解压到
   `/www/wwwroot/console-tpl/jushuitan-check`（检查目录，不是正式 ERP 目录）。
2. 在宝塔终端运行：

   ```sh
   cd /www/wwwroot/console-tpl/jushuitan-check && bash backend/scripts/run-jushuitan-order-check.sh 2026-12-23
   ```

3. 按提示逐项粘贴 App Key、App Secret、Access Token，每项粘贴后回车。
   输入时不显示字符，这是正常的。只发送最终汇总或错误码，不发送凭证。

脚本按北京时间下单日期查两个已验证的店铺。接口未返回的币种或支付金额不视为零，
币种分开列出，结果用于验证接口，不代替与渠道对账。不查退款/天猫，不写数据库，不启动定时任务。

## 线上京东、抖音近 90 天试拉

将 `huiyi-jushuitan-orders-90d.zip` 上传并解压到同一个独立检查目录，
覆盖该目录里的旧检查脚本即可。不要解压到正式 ERP 后端；不需要重启服务。

```sh
cd /www/wwwroot/console-tpl/jushuitan-check && bash backend/scripts/run-jushuitan-order-check.sh --last-90-days
```

凭证仍按终端提示粘贴，不显示也不落盘。以启动时的北京时间为准，查截至昨天的
90 个完整自然日。每家店分 13 段分页，完整通过才输出该店的全期单量和可汇总金额；
失败会标出日期段，不当作 0 条。收尾显示完成的店数。金额按 API 币种分开，
缺失或冲突的支付不计入，也不视为 0；诊断仅显示数量。
这是只读试拉，没有写库、启动定时任务或核对后台账面。
