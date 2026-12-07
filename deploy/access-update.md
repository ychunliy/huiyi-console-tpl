# ERP 权限管理正式发布

本次更新包：huiyi-console-production-access-update.zip。仅用于已经运行的正式 ERP：项目目录 /www/wwwroot/console-tpl，PM2 进程 console-backend。H5 邮箱功能需另行更新 H5，不包含在本包中。

包含权限管理页面、角色模块访问控制、账号管理与 Material 创建脚本。正式前端接口地址为 https://www.geeksdom.com.cn。使用线上已有依赖，不需要安装新依赖。包中不包含真实配置、密钥、数据库或上传文件。

## 操作

1. 在宝塔“文件”打开 /www/wwwroot/console-tpl，上传本次更新 ZIP。不要手工覆盖解压。
2. 打开宝塔终端，整段复制运行：

```bash
cd /www/wwwroot/console-tpl && (
  set -e
  RELEASE_DIR=$(mktemp -d /tmp/erp-access-20261207.XXXXXX)
  unzip -q huiyi-console-production-access-update.zip -d "$RELEASE_DIR"
  export PATH="/www/server/nvm/versions/node/v20.19.6/bin:$PATH"
  MATERIAL_INITIAL_PASSWORD='Mat123456' node "$RELEASE_DIR/deploy/release-access.cjs"
)
```

看到 RELEASE_OK 才代表完成。正式 ERP 使用超级管理员账号重新登录后，可看到“权限管理”。新建的 Material 初始密码为 Mat123456，只能使用素材管理和登录信息。若已有同名素材账号，保留其原密码；若同名账号属于其他角色，发布会停止。

## 发布脚本行为

- 核对 PM2 工作目录、启动文件、正式环境配置，以及在线服务状态；不输出进程密钥。
- 检查正式库现有账号、部门、角色结构和管理员，以及所需依赖。
- 更新前将涉及的代码、原 frontend/dist 和角色配置快照保存到项目内 deploy-backups/access-时间 目录。
- 初始化缺失的权限配置和素材账号；保留已有角色权限、业务数据、生产配置和上传文件。不执行建库或清库脚本。
- 重启原 console-backend，检查权限与素材接口成功后再切换前端入口；保留旧版本资源，降低已打开页面受影响的概率。
- 发布途中失败会尝试恢复备份代码并重启原进程。新增的权限表和 Material 账号保留，避免数据库回滚覆盖业务数据。自动恢复失败时输出备份位置。

发布结果记录：/www/wwwroot/console-tpl/deploy-backups/access-latest.json。

如果在核对阶段停止，先保留完整错误信息，不重复解压覆盖正式目录。
