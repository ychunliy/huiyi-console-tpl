# H5 与 ERP 正式环境部署步骤

编写日期：2026-12-04。按当前源码整理。本次只准备本地文件与部署包，尚未操作阿里云、宝塔或正式数据库。

正式站保留测试站已整理的素材、分类、多选值、名称和发布状态。采用“复制测试素材表到独立正式库”的方式；正式 ERP 继续使用已有员工、产品、订单数据库。

| 项目 | 正式环境 | 现有测试环境 |
| --- | --- | --- |
| H5 / PC 域名 | https://h5kanban.geeksdom.com.cn | https://h5kanban-test.geeksdom.com.cn |
| H5 项目目录 | /www/wwwroot/grxplore-assets | /www/wwwroot/grxplore-assets-test |
| H5 后端端口 | 127.0.0.1:3005 | 127.0.0.1:3002 |
| 素材 MySQL 数据库 | grxplore_assets | grxplore_assets_test |
| H5 配置文件 | .env.production | .env.staging |
| ERP 域名 | https://www.geeksdom.com.cn | https://erp-test.geeksdom.com.cn |
| ERP 项目目录 | 沿用宝塔现有正式 ERP 目录，先核对 | /www/wwwroot/huiyi-console-test |
| ERP 后端端口 | 沿用当前正式后端端口，当前模板为 3000 | 3003 |
| ERP 数据库 | 沿用现有正式库，以服务器实际配置为准 | console_backend_test |
| ERP 后端配置 | backend/.env.production | backend/.env.staging |

服务器核对发现 3001 已由飞书签名服务占用；本次正式 H5 改用空闲的 3005。服务器现有 H5 .env.production 中的 PORT、宝塔项目端口、H5 网站代理目标和正式 ERP 的 MEDIA_SERVICE_URL 必须一起使用 3005。

以下步骤按“两个项目同一台宝塔服务器”编写。每个环境有自己的进程、数据库和配置。部署目录保留现有 grxplore-assets 命名，不需要为此重命名测试站。

## 1. 核对正式 ERP 的现有部署

宝塔 → 网站 → 找到 www.geeksdom.com.cn → 设置：记录网站根目录、现有 /api/ 代理端口、证书信息；宝塔 → Node 项目记录 ERP 后端运行目录、启动方式、运行用户、Node 版本。

记下“ERP 项目根目录”和“ERP 后端目录”。正式目录尚未远程确认，不能直接假设为 /www/wwwroot/huiyi-console-tpl；它也可能位于其他目录。后文 `<ERP后端实际目录>` 要替换为你刚查到的路径。

核对后端现有配置中的 DB_HOST、DB_PORT、DB_NAME、DB_USER、DB_PASSWORD 和 JWT_SECRET。如果 PM2 或宝塔的环境变量也填写了这些值，要同时核对；进程环境变量优先于环境文件。

## 2. 备份

宝塔 → 数据库：分别备份现有正式 ERP 数据库、grxplore_assets_test；若 grxplore_assets 已有数据，也先备份。宝塔 → 文件：备份正式 ERP 代码、frontend/dist、backend/uploads、现有环境文件和进程配置，以及对应网站配置。

正式 H5 若已经运行，备份其目录、uploads、配置与数据库，再按升级处理。不要把测试素材表导入已有正式素材表覆盖在线编辑。下文首次迁移要求 grxplore_assets 尚无业务数据。

## 3. 准备本地部署包

本次新包：

- H5：deploy/h5kanban-production-deploy.zip。
- ERP：ERP 项目 deploy/huiyi-console-production-deploy.zip。

两个包都包含生产构建；不包含真实环境文件、密钥、数据库、上传文件或 node_modules。ERP 包也排除了旧的 backend/ecosystem.config.js，避免把源码里的旧数据库配置覆盖到服务器。

以后改代码后要重新构建、重新生成包。不要用旧的测试更新包代替本次正式包。H5 构建执行 npm run build；ERP 在 frontend 目录执行 npm run build。ERP 正式构建读取 frontend/.env.production，API 地址为 https://www.geeksdom.com.cn。

## 4. 建立正式 H5 数据库

宝塔 → 数据库 → 添加数据库：

- 数据库名、专用用户名：grxplore_assets。
- 密码：使用宝塔生成的独立密码，保存到正式 H5 的 MYSQL_PASSWORD。
- 字符集：utf8mb4。
- 访问范围：本机。

已存在就核对配置，不重复建库。保留正式 ERP 原库及其账号。

## 5. 复制已整理的素材数据

迁移时暂时停止在测试 ERP / 本地 ERP 中上传、编辑和删除素材，等复制及核对完成再继续使用测试环境。

宝塔数据库 → phpMyAdmin → 选择 grxplore_assets_test → 勾选 assets 表 → 导出“结构和数据”。导出范围只选 assets 表；不要选整个数据库，不导出 CREATE DATABASE / USE grxplore_assets_test 或删除数据库语句。

在 phpMyAdmin 左侧切到新的 grxplore_assets → 导入此 SQL。导入前确认当前正式素材库是空库。复制后保留素材 ID、已填写字段、多选值、OSS 地址、发布状态与名称；首次服务启动会完成必要字段升级。

分别在测试库和正式库执行以下只读统计并比对：

```sql
SELECT COUNT(*) AS total,
       SUM(status='published') AS published,
       SUM(status='draft') AS unpublished
FROM assets;

SELECT COALESCE(ossBucket,'LOCAL') AS bucket, COUNT(*) AS total
FROM assets GROUP BY ossBucket;
```

此流程不复制测试 H5 登录账号。正式账号在正式 ERP 的“素材管理 → 登录信息”中创建，用户也可以在正式 H5 自主注册。如果以后还要迁移旧账号，必须同时处理密码加密密钥；不要直接整库覆盖。

## 6. 保留真实文件

数据库保存记录，图片视频原件仍在 OSS 或上传目录。

- ossBucket=grx-media-lib：仍使用原桶文件，不需要重新上传，也不要重新导入素材。
- ossBucket=h5kanban-media-test：这些是测试期间新上传的原件，需要先复制到正式桶。
- ossBucket 为空且有 filename：从测试目录的 uploads-staging 复制对应文件及封面到正式目录 uploads，文件名保持不变。

如果有测试桶素材，在阿里云官方 OSSBrowser 中打开 h5kanban-media-test，把数据库引用的对象按原路径复制到 grx-media-lib。ERP 上传对象保留 ERP/Images、ERP/Videos、ERP/Covers 路径，不能套成 ERP/ERP。由导入功能加入的测试素材则保留 Images/、Videos/ 路径；本次备份中包括 Images/0677.webp 和 Videos/261201.mp4。使用复制，保留源文件；已有同名文件先核对内容和大小，不直接覆盖。只需迁移数据库实际引用的文件。

文件复制完成后，在第 8 步填好正式配置并安装依赖，再运行：

```bash
cd /www/wwwroot/grxplore-assets
node --env-file=.env.production scripts/promote-oss-references.mjs
```

默认只检查正式桶中的原件、封面是否存在及文件大小，不修改数据库；它不会复制文件。通过后，且确认原件已按原路径复制，再执行：

```bash
node --env-file=.env.production scripts/promote-oss-references.mjs --apply
```

仅将正式 grxplore_assets 中引用 h5kanban-media-test 的记录改为 grx-media-lib，包括 ERP/ 上传对象以及带有效导入标识的 Images/、Videos/ 对象。导入记录同时更新桶名相关的唯一标识，避免再次导入重复。正式库已存在同一对象的素材时停止，先核对各自业务字段，不自动合并或删除记录。原本引用 grx-media-lib 的记录、素材 ID、业务字段和文件路径保持原值。若遇到其他桶名、来源或错误，先核对，不使用手工全表替换绕过检查。

## 7. 上传正式 H5

宝塔 → 文件 → 新建 /www/wwwroot/grxplore-assets → 上传 h5kanban-production-deploy.zip → 在本目录解压。

检查本目录直接包含 dist/index.html、dist-server/server/index.js、package.json、scripts/setup.mjs、.env.production.example，不能多套一层目录。

宝塔终端选择已安装的 Node 24，核对：

```bash
node -v
npm -v
cd /www/wwwroot/grxplore-assets
npm install --omit=dev
npm run setup:production
```

若提示找不到 node/npm，在宝塔 Node 版本管理中选择实际安装的版本，使用其命令路径；不要照抄不存在的版本目录。正式 H5 需要 Node >=22.13，当前部署按 Node 24。

setup 只生成缺失的 .env.production，并生成随机管理员密码和密钥；已存在则保留原配置。

## 8. 填正式 H5 配置

宝塔文件管理编辑服务器上的 /www/wwwroot/grxplore-assets/.env.production：

```dotenv
APP_ENV=production
NODE_ENV=production
HOST=127.0.0.1
PORT=3005
PUBLIC_ORIGIN=https://h5kanban.geeksdom.com.cn
ERP_ORIGIN=https://www.geeksdom.com.cn
DB_CLIENT=mysql
MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
MYSQL_DATABASE=grxplore_assets
MYSQL_USER=grxplore_assets
MYSQL_PASSWORD=宝塔正式素材库密码
UPLOAD_DIR=./uploads
SEED_DEMO=false
MEDIA_STORAGE=oss
OSS_BUCKET=grx-media-lib
OSS_REGION=oss-cn-guangzhou
OSS_ENDPOINT=https://oss-cn-guangzhou.aliyuncs.com
OSS_CNAME=false
OSS_ACCESS_KEY_ID=正式RAM用户AccessKey
OSS_ACCESS_KEY_SECRET=正式RAM用户Secret
OSS_IMPORT_BUCKET=
```

保留 setup 生成的 ADMIN_USERNAME、ADMIN_PASSWORD、SESSION_SECRET、PASSWORD_ENCRYPTION_KEY、ERP_SERVICE_KEY 和其余配置；首次上线使用独立正式密钥，升级已有正式站时保留线上原值。

正式 RAM 凭据需要读取原桶 Images/、Videos/，以及上传、读取和删除 grx-media-lib/ERP/ 下的新素材。视频封面也位于 ERP/Covers/。对象复制完成后程序还会对目标对象执行 HEAD 检查。不要在前端填写任何 OSS 或服务密钥。

如果测试站曾为解决 OSS 公网地址限制配置了 HTTPS 自定义域名，在正式站使用实际可用的 OSS endpoint、CNAME 和 PUBLIC_ENDPOINT 配置；H5 网站域名不能当 OSS endpoint。浏览器访问的是公网 HTTPS 地址，不能填 OSS 内网地址。防盗链允许正式 H5 来源；保留测试站仍需使用的来源规则，若现有直连策略依赖空 Referer，也保留该规则。无需把私有桶改为公共读写。

给项目运行用户授予配置读取权限、uploads 写权限；配置仅运行用户可读。之后按第 6 步核对并修正复制后的测试桶引用。

## 9. 启动 H5 正式服务

宝塔 → Node 项目 → 添加项目：

| 项目项 | 填写 |
| --- | --- |
| 项目名 | grxplore-assets |
| 运行目录 | /www/wwwroot/grxplore-assets |
| Node | 24 |
| 启动命令 | npm run start:production |
| 端口 | 3005 |

首次启动会自动创建缺失的素材表/账号表，并补齐素材字段及名称。数据库账号需有此素材库的建表、修改表权限。

```bash
curl http://127.0.0.1:3005/api/health
```

应返回 {"ok":true}。此检查只代表服务运行；数据库记录、OSS、登录还要后续验收。

已有同名正式进程时更新它，不新增占用同端口的进程。若原来使用 PM2，继续同一种管理方式；不要再创建第二个宝塔 Node 服务。PM2 对应 deploy/ecosystem.config.cjs。

## 10. 配正式 H5 域名和证书

阿里云 → 域名解析 → geeksdom.com.cn → 添加记录：

| 字段 | 值 |
| --- | --- |
| 类型 | A |
| 主机记录 | h5kanban |
| 记录值 | 实际部署的宝塔服务器公网 IP |

此前 ERP 记录为 8.166.118.182；先在当前服务器核对公网 IP，确认一致再填写。保留 ERP 的 www 记录和测试站记录。

宝塔正式 H5 Node 项目 → 域名管理 → 添加 h5kanban.geeksdom.com.cn → 开启外网映射 → 申请并部署 SSL 证书。证书签发并验证 HTTPS 正常后开启强制 HTTPS。如果网站已存在，修改现有正式站点。

所有网站请求，包括 /、/api/、/media/，均转发到 127.0.0.1:3005，保持登录验证。手动配置时参考 deploy/nginx.conf.example，仅合并到该网站的 server 块，保留宝塔生成的证书配置，避免重复 location /。

## 11. 准备正式 ERP 配置

宝塔正式 ERP 后端目录中新建 .env.production，参考新包 backend/.env.production.example：

```dotenv
APP_ENV=production
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
DB_HOST=沿用正式ERP当前值
DB_PORT=沿用正式ERP当前值
DB_NAME=沿用正式ERP当前数据库
DB_USER=沿用正式ERP当前数据库用户
DB_PASSWORD=沿用正式ERP当前密码
JWT_SECRET=沿用正式ERP当前JWT密钥
MEDIA_SERVICE_URL=http://127.0.0.1:3005
MEDIA_SERVICE_KEY=复制正式H5配置中的ERP_SERVICE_KEY
```

ERP 数据库名不从本地 backend/.env 复制；本地当前使用 huiyi_test。MEDIA_SERVICE_URL 也不使用本地当前指向的测试 H5 域名。两个项目里的服务密钥必须一字不差。

若当前正式 ERP 没有自定义 JWT_SECRET，实际代码使用默认值 huiyi_console_secret_key_2024；本次可先保持现有效果，后续轮换另行安排。不要把本地开发密钥误当线上原密钥。

ERP 配置的 PORT 要与现有 Nginx /api/ 代理端口一致，本指南按 3000。如现有端口不同，沿用实际值并同步代理；不要为了本指南重建 ERP 数据库或管理员账号。

## 12. 更新正式 ERP 后端

建议选择使用人数少的时间。先在宝塔停止现有正式 ERP 后端，备份后再解压上传包。上传 huiyi-console-production-deploy.zip 到正式 ERP 项目根目录，解压到本目录；压缩包中 backend 对应现有后端目录，frontend/dist 对应现有前端构建目录，不能套一层。若当前前后端分开存放，分别放入已核对的实际位置。

保留服务器原有 backend/.env、刚准备的 .env.production、uploads、logs 和进程配置。不要上传本地 node_modules。

宝塔终端：

```bash
cd <ERP后端实际目录>
npm ci --omit=dev
```

配置启动方式二选一，沿用当前管理工具：

- 宝塔 Node 项目：编辑现有正式 ERP 项目，运行目录为实际 backend，启动命令改为 npm run start:production，Node 24，端口沿用正式端口。
- 现有 PM2：先用 pm2 describe huiyi-backend 核对旧进程路径和启动环境。把已核对的正式数据库和密钥环境保留并同步媒体服务配置；需要替换进程定义时，安排停止旧定义，再从后端目录执行 pm2 delete huiyi-backend、pm2 start ecosystem.production.config.js、pm2 save。只操作已确认的正式 ERP 进程，禁止 pm2 delete all。旧定义删除前已完成备份。

旧的 ecosystem.config.js 中写死的 DB_* 和 PM2 缓存环境会优先于 .env 文件。切换为新配置时，核对实际进程环境，不要只改文件后继续沿用不一致的进程定义。

新版本会沿用原 ERP 业务库；此部署不运行 init-db、seed 或测试建库脚本。如果现有正式库缺少部门字段且验收显示相关报错，再备份后运行 node --env-file=.env.production scripts/migrate-departments.js；该脚本仅补缺失字段。

启动后检查：

```bash
curl http://127.0.0.1:3000/api/health
```

实际端口不是 3000 时替换。应返回 status 为 ok；数据库连接和素材桥接仍需实际登录检查。

## 13. 更新正式 ERP 前端及网站代理

前面的正式包已含 frontend/dist。确认宝塔 www.geeksdom.com.cn 的网站根目录指向当前正式前端 dist。正式包没有测试构建，接口请求应发到 https://www.geeksdom.com.cn/api/。

保留现有网站域名与证书。核对 Nginx：/api/ → 当前 ERP 后端；/uploads/ → 当前 ERP 后端；页面刷新使用 try_files $uri $uri/ /index.html。素材上传涉及 /api/media-admin，网站上传上限设为 210m，代理超时 600 秒；有站点或 location 级更严格限制时一并核对。

ERP 包内 deploy/nginx.production.conf.example 是合并参考，__ERP_ROOT__ 必须改成实际路径后才能使用。不要用它整份替换宝塔 SSL 配置，也不要创建重复的 location。服务器没有对应问题时只核对现有规则。

保存配置并让宝塔执行配置检查/重载，再强制刷新正式 ERP 页面。后端、前端分别更新；只上传前端不会生成素材管理接口。

## 14. 上线验收

1. 用原账号登录正式 ERP，检查产品、部门、订单等原有页面。
2. 展开“素材管理”，应有“素材管理”和“登录信息”两项。管理权限沿用超管/管理员。
3. 核对素材数量和随机几条已填字段，尤其多选值、生成名称与发布状态。
4. 在“登录信息”创建正式 H5 账号，用其登录正式 H5；也测试自主注册。
5. 手机和电脑预览图片、播放及拖动视频、单个和队列批量下载。
6. 在正式 ERP 上传一个素材并发布，刷新正式 H5，应能看到；编辑一个字段后名称相应变化，下架后 H5 隐藏。
7. 检查新素材写入 grxplore_assets，文件进入 grx-media-lib/ERP/；新正式操作不写入测试素材库或测试桶。
8. 测试站仍能独立登录使用。迁移完成后正式与测试数据各自变化，不自动同步。

## 15. 后续发布与回退

以后测试通过后，把通过的源码版本合并到各项目 master，重新构建正式包并发布。先备份，再更新各自代码，保留正式环境文件、数据库和 uploads。Git 推送成功不代表服务器已部署。

如果刚更新后异常：先停止有问题的正式服务，恢复此前备份的代码、构建和进程定义；本次 ERP 继续沿用原业务库。素材服务如执行了字段或名称升级，回退前确认旧代码兼容情况。正式上线后产生了新数据时，不直接整库回滚覆盖，先保存新增和编辑记录。

## 参考

- Vite 模式与环境变量：https://vite.dev/guide/env-and-mode
- Node 环境文件：https://nodejs.org/api/cli.html#--env-filefile
- 阿里云 DNS 添加解析：https://help.aliyun.com/zh/dns/add-a-dns-record
- 阿里云 OSS 拷贝文件：https://help.aliyun.com/zh/oss/developer-reference/copy-objects-7
