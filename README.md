# CSU Companion · 中南大学智能学业事务助手

老师在群里说“下周一的实验推迟两天”，教务课表却没有更新。CSU Companion 把教务课表、课程通知和个人补充放到同一张周课表上。遇到同一天有两场实验，助手会请你选择，再展示修改前后的时间。你可以核对原文、撤销调整，也可以在手机上继续管理日程。

**Windows 桌面端 + Android 应用 · v1.5.4 · SOA 课程项目**

[安装与首次使用](#windows-快速开始) · [手机使用](#android-使用方法) · [架构与复用](docs/architecture.md) · [实测与限制](docs/evaluation.md) · [七分钟汇报](docs/presentation.md)

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 查下周课表，核实实验、考试和调课 | 桌面「课表与待办」→ 点击安排，查看证据和调整记录 |
| 少翻群聊，找出还没交的报告 | 同步所选群 → 查看「分析结果」和待办备忘录 |
| 判断今天先做什么 | 学业首页 → 选择均衡、保研或毕业，核对考核占比和推荐理由 |
| 记录口头通知，补充个人分工 | 「学业助手」输入指令，或在「课程记忆与后台分析」保存分工 |
| 把结果带到手机 | 电脑「导出到手机」→ 手机扫码或导入 JSON |

## Windows 快速开始

**只有代码也能运行自检和打开首次引导。** 完成正式引导另需可登录中南大学教务的账号、已登录 QQ 的本机 NapCat 服务、至少一个有可读消息的 QQ 群及可用的模型配置。微信可跳过。仓库不包含账号、个人课表、模型密钥或可直接登录的服务。

### 1. 准备环境

使用 Windows 10/11 x64 和 PowerShell。安装 [Git](https://git-scm.com/downloads/win)、[Node.js](https://nodejs.org/)（验证版本 24，含 npm）、[uv](https://docs.astral.sh/uv/getting-started/installation/) 和 Edge 或 Chrome。安装后重新打开终端。私有仓库需先获得 GitHub 读取权限。

```powershell
git clone https://github.com/TrAveller7150/CSU-Companion.git
cd CSU-Companion
.\setup.cmd
& '.\CSU Companion.exe'
```

首次安装需联网。脚本用 uv 创建仓库内的 Python 3.13 环境 `.venv`，安装 [Python 依赖](frontend/requirements.txt)，检出指定版本的 Notice Hub 到 `.deps/notice-hub`，再运行 npm ci 和桌面构建，最后调用 Windows 自带的 .NET Framework 4.x 编译器生成启动器。看到 `Ready. Run CSU Companion.exe.` 即可启动。后续直接双击「CSU Companion.exe」。关闭网页后后台仍会提醒。双击系统托盘图标重新打开，右键选择「退出并停止提醒」关闭服务。启动器依赖同目录的项目及运行环境，不能单独复制到其他电脑。可右键创建桌面快捷方式。

如果只想验证代码，安装后在根目录运行以下命令，无需提供个人密钥。自检覆盖 Python、QQ 接口模拟、前端测试和构建，不会替你登录真实账号。

```powershell
.\一键自检.cmd --no-pause
```

### 2. 连接 QQ

1. 另行安装 [NapCatQQ](https://github.com/NapNeko/NapCatQQ)，在本机登录要同步的账号。普通 QQ 已占用同一账号时，先处理重复登录提示。无需向课程群添加机器人。
2. 在 NapCat 的网络配置中启用 OneBot 11 **HTTP 服务端**，监听地址填 `127.0.0.1`，端口填 `13001`，设置非空访问令牌。不要将服务暴露到公网。
3. 如果已有 `%LOCALAPPDATA%\CSUCompanion\NapCat\config\onebot11.json`，程序可读取相应 HTTP 服务令牌。其他安装位置可在 PowerShell 中用下列命令启动。输入的是本机 OneBot 令牌，与模型 API Key 分开。先前已经运行的助手需先关闭。

```powershell
$env:CSU_ONEBOT_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host 'OneBot token' -AsSecureString)).Password
try { & '.\CSU Companion.exe' } finally { Remove-Item Env:CSU_ONEBOT_TOKEN }
```

「登录 QQ」只会尝试启动约定目录下已有的 `NapCat\launcher-user.bat`。其他安装方式请自行启动 NapCat，再点「重新检测」。群列表、最近会话、历史消息和合并转发取决于 OneBot 实现及账号权限。

### 3. 完成引导

- **同步教务**。在单独打开的学校认证窗口登录，核对域名。助手尝试进入本科生教务、导入 XLS 并读取成绩表。若停在融合门户，手动点一次「本科生教务」。后续在「登录教务 / 查看成绩」主动更新。
- **教学周起点**。首次同步或导入新学期 XLS 时，助手按文件中的学期查找[中南大学公开校历](https://www.csu.edu.cn/cyxx.htm)，在本地核对 PDF 的学期起始日与第 1 周日期，取周一作为换算基准。不会向校历网站上传课表。同学期沿用本机日期。网站不可用或日期无法核实时，可手填周一。已有安装需在桌面 Python 环境补装 `frontend/requirements.txt` 中的 pypdf。
- **查看学业进度**。桌面左侧进入「学业进度」。旧版本用户首次使用需重新同步教务。可展开分类学分核对课程，切换到「本学期课程」查看当期计分，或到「培养要求」查阅毕业学分与课程分类条款。选课不计入已获总量，课程组、艺术类和研学子项需核实。成绩和进度保存在本机，不交给模型。当前已实测软件工程专业的一版培养方案，其他专业或年级的页面可能不同。
- **配置模型**。在应用内填写个人 API Key 并验证。建议使用经过验证的 DeepSeek 接口和支持工具调用的模型。其他兼容接口的工具调用能力可能不同。模型费用由个人账号承担。
- **同步群聊**。首次选择至少一个有消息的 QQ 群，建议先选一个课程群。确认分析范围后再导入。微信步骤可跳过。查看侧栏进度，必要时暂停。已发出的请求无法撤回。
- **核对结果**。检查实验节次、考试地点和截止日期。条件不明确时，先看原消息再回答。可在「截图与口头通知」补齐遗漏，或对助手说“周五的实验改到下周一早八”。

## Android 使用方法

从源码构建见 [Android 构建与排错](frontend/mobile/README.md)。APK 保存在本地 `dist`，未提交到 Git。

1. 在电脑「课表与待办」点「导出到手机」，按需勾选学业记忆。手机打开「扫码导入」，连续对准轮播二维码，预览后确认。也可复制 JSON 文件导入。传输不需要热点、同一 Wi-Fi 或云端中转。
2. 手机可以离线查看周课表、勾选待办。需要模型时，在「AI 助手」单独配置密钥。试试“下周有哪些实验课”，再说“第二个推迟两天”，核实后确认。指令与群通知分析分开。
3. 可选「群通知」→ 授予通知使用权 → 选择群 → 开始监听。回到「AI 助手」单独开启自动分析。系统没有产生通知时无法补读，例如群免打扰或正在浏览聊天。可手动补录或定期重新扫码。
4. 同步方向为 **电脑 → 手机**。手机修改不会写回电脑。重新导入时请检查未能匹配的调整、时间冲突及本地补录。

## 数据与边界

- Windows 数据位于 `%LOCALAPPDATA%\CSUCompanion`，包括 SQLite、导入记录及专用教务浏览器配置。Android 数据保存在应用内。卸载或清除存储可能导致本地数据丢失。
- 启用远程分析会将相关通知正文、识别文字、学业记忆或查询结果发送给所配置的模型。只处理有权使用的记录。通知使用权覆盖系统通知，应用按所选平台与群名筛选，群名重名可能误匹配。
- 二维码和 JSON 含个人日程、群名和可选记忆，压缩与校验不提供保密性。请勿将真实二维码、聊天记录、登录界面或密钥用于公开演示。
- 本项目不代表学校。考试、补考、调课以学校和教师的正式通知为准。第三方组件许可见 [依赖说明](docs/architecture.md#第三方依赖)。

## 开发导航

| 路径 | 内容 |
| --- | --- |
| [backend](backend/README.md) | 教务、课表、事务、决策和桌面 Agent |
| [frontend](frontend/README.md) | React 界面、桌面 HTTP 启动器和批处理 |
| [frontend/android](frontend/mobile/README.md) | Capacitor、原生通知服务与手机模型调用 |
| [shared](shared) | 双端共享工具定义和提取提示 |
| [poc](poc) | 历史验证代码，QQ 同步仍依赖其中的 notice_export.py |
| [docs](docs) | 脱敏后的架构、实测、答辩与验收资料 |

遇到问题先查看 [安装排错与验证清单](docs/verification.md)。更新代码后重新运行 `setup.cmd` 构建前端，完全退出旧启动器后再打开。
