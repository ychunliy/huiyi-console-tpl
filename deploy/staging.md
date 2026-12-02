# ERP 测试站

与 H5 测试站一起验收，使用 dev 分支。正式 ERP 继续使用已有目录和服务。

| 项目 | 测试值 |
| --- | --- |
| 域名 | `erp-test.geeksdom.com.cn` |
| 项目目录 | `/www/wwwroot/huiyi-console-test` |
| 后端目录 | `/www/wwwroot/huiyi-console-test/backend` |
| 后端端口 | `127.0.0.1:3003` |
| 数据库及用户 | `console_backend_test` |
| H5 测试服务 | `http://127.0.0.1:3002` |

1. 宝塔创建 `console_backend_test` 测试库及同名专用用户，权限限于此库。从现有 ERP 导出表结构，导入这个空测试库，并准备测试管理员和必要样例数据。复制现有用户测试时，只向测试库导入需要的数据。不要在正式库执行初始化或种子脚本。
2. 将 `huiyi-console-test-deploy.zip` 上传并解压到测试目录。包内已包含测试前端 `frontend/dist` 和测试后端，无需在服务器构建。源码修改后，在本地 `frontend` 目录运行 `npm ci`、`npm run build:staging`，再更新测试包。前端 `.env.staging` 使用同源 API，不请求正式 ERP。不要使用正式 frontend/dist 覆盖此构建。
3. 在服务器后端目录运行下面的命令：

```bash
cd /www/wwwroot/huiyi-console-test/backend
export PATH=/www/server/nodejs/v24.23.0/bin:$PATH
npm install --omit=dev
npm run setup:staging
```

4. 编辑服务器 `backend/.env.staging`，填写测试库的 `DB_PASSWORD`。将 H5 测试服务 `.env.staging` 中的 `ERP_SERVICE_KEY` 复制到 ERP 测试的 `MEDIA_SERVICE_KEY`。JWT 密钥自动独立生成，原值保留。配置文件只授予运行用户读取权限。
5. 宝塔新增独立 Node 项目 `huiyi-backend-test`，运行目录为测试 backend，Node 选择 24，启动命令 `npm run start:staging`，端口 3003。也可在测试 backend 执行 `pm2 start ecosystem.staging.config.js`。只选择一种启动方式，避免端口冲突。不要使用正式 `ecosystem.config.js` 启动测试实例。
   首次导入旧 ERP 表结构后，在测试 backend 执行 `node --env-file=.env.staging scripts/migrate-departments.js`，补齐部门负责人、描述和状态字段。此脚本可重复运行，保留现有数据。ERP 新登录凭证有效期为 3 天；升级前已签发的凭证保持原到期时间，重新登录后生效。
6. 运行 `curl http://127.0.0.1:3003/api/health` 检查后端。测试启动会校验数据库、账号、端口和素材服务地址；缺少配置就停止，不会使用正式库默认值。
7. 在阿里云 `geeksdom.com.cn` 的解析设置中添加主机记录 `erp-test` 的 A 记录指向此服务器。保留现有 ERP 的 `www` 解析记录。宝塔新增 `erp-test.geeksdom.com.cn` 网站，根目录使用测试 `frontend/dist`，启用 HTTPS，将 `deploy/nginx.staging.conf.example` 合并到此测试网站的 HTTPS 配置块。H5 测试服务 `.env.staging` 中的 `ERP_ORIGIN` 需为 `https://erp-test.geeksdom.com.cn`；修改后重启 H5 测试服务。
8. 登录测试 ERP，检查素材管理、H5 登录信息、上传发布以及 H5 测试站展示。全部测试数据保留在测试库和测试文件目录中。

验收通过后再合并 dev 到 master 并安排正式发布。此配置不自动复制测试数据到正式库。
