# PhyDB 1.0

PhyDB Studio 是 Windows 和 Linux 的 PhyDB 桌面客户端。可执行 SQL、编辑物理模型、发布 Format-83 证据、浏览历史版本，并调用 PhyDB 核验数学证书和保留历史。

## 选择发行包

- **PhyDB Community 1.0** 包含桌面客户端和本地服务端。首次使用推荐此版。
- **PhyDB Server 1.0** 包含独立本地服务端和控制脚本，不依赖 Studio。
- **PhyDB Studio 1.0** 是独立客户端，可连接已有实例，支持离线模型练习。

## 在本机创建数据库

服务包适用于 Ubuntu 22.04 x86-64 普通用户，需 Bash、tar、flock、libicu70、libssl3、zlib1g、libstdc++6、libreadline8。Windows x64 版客户端原生运行，**本地服务要求 WSL 2，默认发行版为 Ubuntu 22.04，默认用户不能为 root，需启用本机端口转发**。仅使用 Studio 连接已有服务时无需 WSL。无需另外安装 PostgreSQL。当前版本不自动安装 WSL、修改系统服务或开放远程访问。若 WSL 默认进入 root，可在 server.sh 同一目录新建纯文本文件 wsl-user，写入已有普通用户名，程序将降权后运行。该文件只供本机使用。

Community 解压到固定目录，Windows 打开 PhyDB Community.exe，Linux 启动 ./phydb-community。按 F1，输入两遍至少 12 个字符的密码，点「创建并连接」。这是本机业务账户的密码，请妥善保存。之后在同一位置使用「启动并连接」或「连接」。在这里启动的服务在关闭窗口后可继续运行。先断开当前会话再停止服务，其他会话的未提交事务也会回滚。

Server 解压后，Windows 双击 PhyDB Server.cmd，Linux 执行 bash server.sh。按 1 创建或启动，按 2 查看状态，按 3 停止。首次使用在交互式终端中设置密码。也可在脚本名后指定 start、status、stop 或 version。Server 和 Community 共享同一系统用户的本地实例，不要同时初始化。用 Studio 连接 127.0.0.1，端口 55483，数据库和用户名均为 phydb。实例拒绝远程连接，仅面向个人本地使用。不要在此实例创建彼此不信任的账户。

## 数据与恢复

Linux 或 WSL 用户目录下的 ~/.local/share/phydb/server-1/main/ 存放数据、运行时、service.log 和 server.log。请保持发行版、运行用户和目录不变。卸载应用不会自动移除数据。启动失败请检查端口占用和日志。若初始化中断，不要覆盖 data，先停止服务并备份整个实例目录，核实日志并恢复已知完整的备份。仅在确认是未使用的新实例时才可将原目录改名保留，再重新创建。业务逻辑备份不包含认证历史。

## 版本和来源

三个发行包的产品版本为 1.0，构建版本 1.0.0。PhyDB Server 基于 PostgreSQL 18.7，保留冻结的 phydb 1.1 与 phydb_evidence 1.15 接口。SQL 返回的真实内核、扩展版本和诊断原样保留。第三方许可随包提供。

## 第一次打开

按 **F1** 进入快速入门。没有服务器也可点 **开始离线练习**，修改矩阵中的代价再点 **本地试算**。按 **Ctrl+K** 搜索命令。文件、表、单元格和物理模型的操作都可以从右键菜单打开。

- [五分钟练习和快捷键](doc/快速上手.md)
- 开发和验证见源码包的 CONTRIBUTING.md

## 安装

- **Windows x64**：运行 NSIS 安装程序，也可以直接启动便携 EXE。当前发行文件未做 Authenticode 签名。
- **Debian / Ubuntu x86-64**：运行 `sudo apt install ./PhyDB-Studio-1.0.0-linux-amd64.deb`，再从应用菜单启动 **PhyDB Studio**。
- **其他 x86-64 Linux 桌面**：赋予 AppImage 执行权限后启动。需要相应的 Electron 桌面运行库与 FUSE。没有 FUSE 时可用 `--appimage-extract-and-run` 启动。

首次启动优先使用系统的简体中文、日语或英语。工具栏右端可切换 **简体中文 / 日本語 / English**，月亮和太阳按钮切换夜间或浅色模式。设置随工作区保存。英文字母和数字优先使用系统 Times New Roman，Linux 可回退到 Liberation Serif。若 Linux 上缺少中日文字形，安装 Noto Serif CJK 字体。

## 连接与示例

点击 **连接 PhyDB**，填入实例地址、端口、数据库名、角色和密码。Studio 会检查目标库同时安装了 `phydb` 和 `phydb_evidence` 1.15，验证通过后才建立工作区会话。左侧只展示已验证的 PhyDB 连接及其当前数据库。旧版未验证的配置保留在本地，重新填写原地址、数据库名和角色并连接即可恢复。Linux 仅在可用系统密钥环时提供密码保存。 [Electron 凭据保护说明](https://www.electronjs.org/docs/latest/api/safe-storage)

首次启动打开「快速入门」，可连接数据库、打开练习查询或载入 `beam_indoor` 示例。连接后可求解、认证、发布、修改代价、再次发布并比较历史。**物理计算 → 打开 Format-83 回归示例** 可载入冻结工程回归样例。

## 数据库管理

从资源树打开表和视图。表工作台提供分页、筛选、排序、行编辑、字段与索引检查、CSV 导入预览及结果导出。右键数据库可新建模式，右键模式可新建表。模型和 SQL 可通过右键菜单保存文件。表数据右键支持复制、编辑和导出。字段页可添加列、重命名表，索引页可新建普通或唯一索引。

从左侧或「工具」打开「备份与还原」。支持全部业务模式、单模式、单表，内容可选结构和数据、仅结构或仅数据。可输出压缩归档或 SQL 脚本。压缩归档支持预览、可读性校验与单事务还原。本机桌面部署附带备份工具。独立安装包如未检测到工具，请在备份与还原中指定包含 pg_dump 和 pg_restore 的目录。业务备份不包括物理证据存储，详细范围见用户手册。

## 构建

使用本机平台的 Node.js 22.13 或更高版本运行 `npm ci`、`npm run build` 与 `npm start`。Windows 执行 `scripts/release.ps1`。Linux 执行 `scripts/release-linux.sh`。两个脚本都支持传入同版本的预解包 Electron 运行时目录。

- [用户手册](doc/用户手册.md)
- 架构与测试记录见源码包的 doc 目录。
