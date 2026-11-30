# PhysicsOS 生产运维与恢复

本页记录现网观察、加固和恢复要求，不授权部署或数据恢复。正式系统与官网由 `38.76.190.166` 承载；在 `/opt/physicsos` 管理运维和依赖服务，应用切换按[原生发布流程](deployment-release.md)执行。

## 运行与观察

| 组件               | 边界                                                                                                                                                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 宿主 Nginx         | 终止 TLS，提供原生 Vite 静态包，按域名转发应用及官网 API；不开放内部回调。                                                                                                                                                                               |
| `physicsos-python` | [`python-api`、`python-api-worker`、`physics-compute`](../deploy/production/compose.python.yml) 用 Docker 运行；API 发布在 `127.0.0.1:8000`，Compute 只在内部网络提供带令牌的服务。启用的 [`pi-agent`](../deploy/production/compose.pi.yml) 无宿主端口。 |
| 数据与依赖         | PostgreSQL 17/pgvector 是原生业务数据源；附件及产物在外部应用卷 `physicsos_app_data` 下的 `python-blobs`。外部网络 `physicsos_default` 连接数据库等依赖；Redis、搜索和隔离验证器独立检查，不随 API 例行重建。                                            |

在正式主机检查 API 回环端口。`/healthz` 只检查进程存活，`/readyz` 检查数据库连接和身份服务是否已初始化。不能用 SPA 的 HTTP `200` 代替 API 就绪，也不能从它推断 Worker、Compute、Pi、模型或 Redis 正常：

```sh
curl --fail --show-error http://127.0.0.1:8000/healthz
curl --fail --show-error http://127.0.0.1:8000/readyz
```

日常检查实际容器镜像与健康状态、两个 HTTPS 域名、队列与过期租约、模型错误、延迟、磁盘与备份结果。故障期间先保全日志和数据；数据库或迁移异常时不要重试切换或打开写入。官网反馈、展示配置和贡献者数据通过有权限的「官网管理」维护，静态预览不是正式管理入口。

## 密钥与加固

- 使用 [原生 Compose](../deploy/production/compose.python.yml)和所启用 overlay 声明的文件挂载。例如宿主 `PHYSICSOS_PYTHON_DATABASE_URL_FILE` 对应容器 `PHYSICSOS_BACKEND_DATABASE_URL_FILE`；Pi 服务令牌与 Python 票据签名密钥分开挂载。DSN、模型池密钥、模型/邮件凭据和 Cookie 不进入仓库、构建产物、命令行输出或完整 `docker inspect`/Compose 日志。
- 文件必须私有且只对实际容器用户可读。以 `999:999` 运行的原生容器通常用对应属主和 `0400`；验证器按自身用户单独挂载，不依赖 Compose `uid`/`mode` 自动修改宿主 bind 文件，也不以世界可读模式排障。轮换先验证所有消费者；模型池加密主密钥要长期稳定，与密文配套保留，替换文件不能使旧密文自动解密。
- TLS vhost 只代理 API 的回环端口，保留可信 `Host`/协议信息以满足原生同源检查，不让客户端直连后端。配置变更先 `nginx -t`，再从外部验证 HTTPS、受保护路由、HSTS、`nosniff`、框架/引用来源/权限策略；只对已验收的嵌入路径保留例外。SSH 使用公钥，保留 Fail2ban、TLS 续期和日志轮转；变更 SSH 时先 `sshd -t` 并用第二个会话验证，不能从历史记录推断当前生效配置。

## 备份与恢复

- 定时 PostgreSQL 快照与发布共用 `/opt/physicsos` 的操作锁。需要手工快照时，由授权运维在正确的依赖服务项目执行 `PHYSICSOS_DIR=/opt/physicsos /opt/physicsos/scripts/deploy/backup-postgres.sh`。默认归档在 `backups/postgres/<UTC 时间戳>/`，包含 `postgres.dump`、SHA-256 和通过 `pg_restore --list` 的目录。数据库快照不等于完整恢复点。
- 发布前停写后保留成对的 PostgreSQL 和应用文件备份、对应的 Web/镜像/Compose/Nginx 配置及所需密钥恢复材料。若依赖 Redis 等独立状态，按当前服务清单纳入。不自动停止或清理其他 Compose 项目。保留至少当前与上一成功版及直到恢复点过期的镜像；加密离线/异地副本及备份解密密钥分开保管。
- 恢复演练在新机独立网络、私有回环端口和新卷进行。核对备份散列及 `pg_restore --list`，用兼容的 PostgreSQL/pgvector 真正恢复数据库及文件，确认 Alembic 版本、表数据、附件摘要、登录、会话回放、权限和必要的写后重读。避免访问真实模型上游。发布有迁移时还应验证已迁移副本上原镜像能启动；记录实测恢复时长和缺口，不把备份存在当作通过。
- 首选回退已验证的应用镜像、Web 静态包和配置，不下迁移、不覆盖已产生的写入。必须恢复数据时，另行批准恢复点、停写并保全现有卷，先在副本验证，明确新写入如何保留或处置；遇到不兼容持久数据则保持维护并修复或进行经验证的数据回迁。旧机 `107.151.246.59` 保持只读恢复用途，不接生产写入。

## 历史恢复资料

旧 Harness 的 `.pbackup`、会话格式迁移、JSON/PostgreSQL 恢复、SSH 加固基线与旧模型号池手册保存在 [c56da984 的运维手册](https://github.com/122-syf-wcy/PhysicsOS/blob/c56da984869d8a37cf7fdfcb2df392d4b0772fba/docs/13-DEPLOYMENT-OPERATIONS.md)和[完整备份与隔离还原演练](https://github.com/122-syf-wcy/PhysicsOS/blob/c56da984869d8a37cf7fdfcb2df392d4b0772fba/docs/restore-drill.md)。旧完整备份脚本控制的是旧 `app`/Redis，不会暂停原生 API/Worker，不可作为现网成对快照或还原操作。见[迁移恢复点记录](reports/2026-11-23-production-host-migration.md)和[原生发布证据](reports/pi-agent-rollout.md)。
