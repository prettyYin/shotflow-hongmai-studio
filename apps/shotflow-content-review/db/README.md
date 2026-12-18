# 数据库交接说明

`schema.sql` 只包含表结构，不含任何账号、视频、规则、日志或业务记录。它用于描述当前 MySQL 表结构；初始化账号由 Spring `AdminBootstrap` 根据受控 `.env` 的账号配置创建，账号密码使用 PasswordEncoder 哈希存储。不要把开发机 `.local` 下的 MySQL 数据目录复制进交接包。`DB_INIT_MODE=always` 仅适用于空白演示数据库；真实环境迁移由数据库负责人按版本化 DDL 审核执行。
