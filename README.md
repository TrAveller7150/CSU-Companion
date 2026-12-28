# CSU Companion · 中南大学学业助手

把教务课表、群里的临时通知和自己的补充放在一张周课表上。Windows 负责首次导入和集中整理，Android 可以离线查课、管理待办，并在收到新通知后独立分析。

## 下载安装

| 平台 | 安装包 | 要求与说明 |
| --- | --- | --- |
| Windows | **[下载 Windows v1.6.2（EXE，160 MiB）](https://github.com/TrAveller7150/CSU-Companion/releases/download/v1.6.2/CSU-Companion-Windows-v1.6.2-Setup.exe)** | Windows 10/11 x64。安装程序未做 Windows 代码签名。 |
| Android | **[下载 Android v1.6.1（APK，4 MiB）](https://github.com/TrAveller7150/CSU-Companion/releases/download/v1.6.2/CSU-Companion-v1.6.1.apk)** | Android 6.0 及以上。已签名的调试版，已在 Android 15 模拟器上验证。 |

**第一次使用请先安装 Windows 版。** 电脑上完成教务登录和群聊同步后，在「课表与待办」选择「导出到手机」，手机点「扫码导入」即可。安装无需克隆仓库或运行脚本。

从 v1.6.3 起，两端从 `frontend/package.json` 读取同一版本号。上表指向已发布的安装包。新版后台 Agent 会参考同群同日一小时内最多前 3 条和后 2 条消息，每条最多 140 字，仅当前批次的消息可作为提取来源。手机只能参考分析开始时已收到的通知。

[发布说明](https://github.com/TrAveller7150/CSU-Companion/releases/tag/v1.6.2) · [SHA-256 校验文件](https://github.com/TrAveller7150/CSU-Companion/releases/download/v1.6.2/SHA256SUMS.txt) · [首次使用](#首次使用) · [Android 使用方法](#android-使用方法) · [从源码运行](#从源码运行)

## 可以做什么

例如，一门课原本连续四周在周五上两节，老师通知改成两个周四下午集中做实验。助手会逐周查找原课，核对新旧课时和其他安排。证据充分时，课表显示两次实验，原课的调整记录和通知原文仍可查看。若老师只说“分两天下午做完”，助手会保留原课，追问具体时间。

| 入口 | 用途 |
| --- | --- |
| 课表与待办 | 在周课表上查看上课、实验和考试，按截止时间查看作业。点开安排核对来源，或撤销调整。 |
| 学业助手 | 用自然语言查询、补充或调整日程。遇到一门课有多场实验，可以接着回答“下午那场”。 |
| 分析结果 | 查看从所选群聊提取的事务，回答有歧义的问题，维护当前学期的专业、班级和课程别名。 |
| 截图与口头通知 | 识别图片里的文字，核对后再分析，也可以直接输入临时通知。 |
| 学业进度 | 分开查看已获学分、在修课程和培养方案要求，核对各类学分的认定依据。 |
| 学业首页 | 查看近期考试和任务建议。24 小时内到期的优先，其余按截止时间和剩余工作量推算建议开始日。均衡、保研、毕业三种策略调整准备时间和补救提醒。学分和考核占比仅供参考。 |

## Windows 安装

适用于 Windows 10/11 x64。准备好 Windows 版 QQ 和 Edge 或 Chrome。下载并双击 [Windows 安装包](https://github.com/TrAveller7150/CSU-Companion/releases/download/v1.6.2/CSU-Companion-Windows-v1.6.2-Setup.exe)，完成安装后从桌面打开 **CSU Companion**。安装包已经包含 Python、编译好的网页、OCR 和 QQ 接入组件，无需安装开发工具或运行脚本。首次登录与远程模型分析需要联网。

安装包面向个人非商业使用，按当前 Windows 用户安装。升级前请先从托盘退出旧版。卸载助手会保留本机学业数据、单独安装的 NapCat 和它的配置。

## 首次使用

首次使用需要中南大学教务账号、至少一个有可读消息的 QQ 群和支持工具调用的模型 API Key。微信步骤可跳过。

### 一键接入 QQ

助手会先检测本机 QQ 接口。若未配置，在第一步点「安装 NapCat 并登录 QQ」。助手会校验并安装随附的第三方组件 NapCat，自动生成随机令牌，接口只监听本机。检测和刷新页面不会自行安装。若提示账号已在线，请先在电脑 QQ 退出该账号，手机保持登录，再扫码确认。无需向群里添加机器人。

已有可用的 NapCat 配置会继续使用。若默认安装目录不完整，程序会保留目录并提示检查。

<details>
<summary>已单独安装 NapCat 或想手动配置</summary>


1. 单独安装 [NapCatQQ](https://github.com/NapNeko/NapCatQQ)，登录自己的 QQ。普通电脑 QQ 占用同一账号时，先处理重复登录提示。无需在课程群内添加机器人。
2. 在 NapCat 中启用 OneBot 11 **HTTP 服务端**，只监听 `127.0.0.1`，端口填 `13001`，设置非空访问令牌。
3. 助手默认读取 `%LOCALAPPDATA%\CSUCompanion\NapCat\config\onebot11.json`。若使用其他安装目录，请先启动 NapCat，退出已运行的助手，再从仓库根目录运行下面的命令。这里输入的是 OneBot 令牌，模型密钥稍后在应用内配置。

```powershell
$env:CSU_ONEBOT_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host 'OneBot token' -AsSecureString)).Password
try { & '.\CSU Companion.exe' } finally { Remove-Item Env:CSU_ONEBOT_TOKEN }
```

</details>

### 按引导完成五步

1. **登录 QQ**。按前面的步骤确认登录，连接成功后会自动进入下一步。
2. **同步教务**。在学校认证窗口登录。助手尝试导入课表并读取成绩、选课和培养方案。若停在融合门户，手动点「本科生教务」。教学周起点会参考[学校校历](https://www.csu.edu.cn/cyxx.htm)，无法核实时请填写第一周的周一。
3. **个人信息**。核对专业、入学年份和班号，补充群里常用的简称。以后可在「分析结果」修正。
4. **配置模型**。填写并验证个人 API Key，建议使用支持工具调用的 DeepSeek 模型。远程调用费用由使用者承担。
5. **同步群聊**。先选一个有历史通知的 QQ 群，微信步骤可跳过。查看分析进度和待核实项。取消勾选只影响本次同步，不会删除之前导入的消息。

第一次使用建议找一条已知的实验通知，在「课表与待办」核对日期、节次和原文。培养方案页面会随专业和年级变化，目前主要验证了软件工程专业。学分认定、考试与毕业资格请以学校正式记录为准。

## Android 使用方法

用手机打开 [Android 安装包](https://github.com/TrAveller7150/CSU-Companion/releases/download/v1.6.2/CSU-Companion-v1.6.1.apk)，下载后点击 APK 安装。若提示签名不一致，先保留旧版和手机上的日程，再核对安装包来源。卸载旧版会清除应用内数据。只想自行编译时请看 [Android 构建与排错](frontend/mobile/README.md)。

1. 在电脑「课表与待办」选「导出到手机」，按需携带个人记忆。手机点「扫码导入」，对准轮播二维码，预览后确认。也可传输 JSON 文件。扫码不需要热点或同一局域网。
2. 导入后可离线查看周课表和完成待办。要使用手机端 AI，请在「学业助手」单独配置密钥。
3. 如需分析新群消息，在「群通知」授予通知使用权、选群并开始监听，再在「学业助手」开启自动分析。群免打扰、聊天窗口正在打开或系统隐藏正文时可能漏收。可手动补充，或从电脑再次导入。

**同步方向为电脑 → 手机**。手机上的修改不会自动回传。重新导入时，原课已变化或出现冲突的调整需要重新核对。

## 开发与自检

### 从源码运行

建议使用 Windows 10/11 x64、PowerShell 和 Edge 或 Chrome。先安装 [Git](https://git-scm.com/downloads/win)、[Node.js 24（含 npm）](https://nodejs.org/) 和 [uv](https://docs.astral.sh/uv/getting-started/installation/)，再打开新终端。

```powershell
git clone https://github.com/TrAveller7150/CSU-Companion.git
cd CSU-Companion
.\setup.cmd
```

初次安装需要联网。脚本会创建 Python 3.13 虚拟环境，安装依赖，检出指定版本的 Notice Hub，构建网页并编译 Windows 启动器。看到 `Ready. Run CSU Companion.exe.` 后，双击根目录的 **CSU Companion.exe**，或在 PowerShell 中运行以下命令。

```powershell
& '.\CSU Companion.exe'
```

日常只需打开这个 EXE。它依赖同目录的代码和运行环境，建议创建快捷方式。关闭浏览器后提醒服务仍在运行，双击托盘图标可重新打开。更新代码时先在托盘选择「退出并停止提醒」，再运行 `git pull --ff-only` 和 `.\setup.cmd`。

### 构建 Windows 安装包

完成源码安装后，安装 [Inno Setup 7](https://jrsoftware.org/isdl.php)，将其编译器加入 PATH 或将编译器完整路径作为脚本的第一个参数。请在仓库根目录执行。

```powershell
$python = uv python find --managed-python 3.13
& $python backend/windows/package.py
```

输出位于 `dist/`。打包脚本使用固定提交中的 Notice Hub 模块和原版 NapCat 压缩包。安装目录下的 `licenses/NOTICE.txt` 和 `.deps/notice-hub/` 保留来源、版权及许可文本。

### 项目结构和自检

| 路径 | 内容 |
| --- | --- |
| [backend/](backend/README.md) | Python 服务、SQLite、教务同步、学业进度、Agent、课表校验与 Windows 启动器 |
| [sources/](sources/) | 消息来源适配器、QQ 数据格式校验和相关测试 |
| [frontend/](frontend/README.md) | React 与 TypeScript 界面、桌面 HTTP 路由及插件 |
| [frontend/android/](frontend/android/) | Capacitor 工程、原生通知监听和手机模型调用 |
| [shared/](shared/) | 两端共用的工具定义、信息提取提示和集中调课规则 |

模型按需查询课程、个人记忆、日程、任务和相关消息，提出结构化建议。本地程序负责限定查询范围、核对原文与课表、检查冲突和保存变更。后台分析只开放查询工具。手机与电脑各自保留本机数据。

```powershell
.\一键自检.cmd --no-pause
```

自检无需真实账号或密钥。该命令运行消息协议、桌面后端、集成与前端测试，并构建桌面网页。看到 `Self-check PASSED.` 表示通过。测试不覆盖真实账号登录、手机厂商的后台策略或模型服务可用性。

| 遇到的问题 | 先检查 |
| --- | --- |
| 安装中断 | 检查 Git、uv、Node.js 和 npm 能否在新终端运行，以及 GitHub 和依赖源是否可访问。编译 EXE 需要 .NET Framework 4.x 的 C# 编译器。 |
| 网页能打开但功能不可用 | 从托盘退出后重新打开 EXE，使用自动打开的页面。单独运行 Vite 或打开 HTML 不会启动本地服务。 |
| QQ 连接失败 | 确认 NapCat 账号在线、HTTP 服务端和令牌匹配。可用 `Test-NetConnection 127.0.0.1 -Port 13001` 检查端口。 |
| 模型没有响应 | 检查是否暂停分析，核对服务地址、模型名称、工具调用支持、密钥及额度。 |

## 数据与依赖

- Windows 数据保存在 `%LOCALAPPDATA%\CSUCompanion`。同一 Windows 用户的不同克隆默认共用这些数据。手机数据存于应用内。
- 启用远程分析后，相关消息、识别文字、个人记忆和查询结果可能发送给所配置的模型。只处理有权使用的内容。导出的二维码和 JSON 可能包含群名与日程，请勿公开展示。
- `清空演示数据.cmd` 需要输入 `RESET`，会删除本机助手中的课表、消息、成绩、个人记忆、模型配置等并重新开始引导。它会保留原始文件、既有导出和登录环境。正常安装、升级和测试均无需运行。
- 安装脚本会单独检出 [Notice Hub 固定版本](https://github.com/ExpertKT/notice-hub/tree/011bd9c8347327e5d98d2f4d4d2636cb445abf9a)，无需启动其界面。上游标注 PolyForm Noncommercial 1.0.0，组件范围见 [NOTICE](https://github.com/ExpertKT/notice-hub/blob/011bd9c8347327e5d98d2f4d4d2636cb445abf9a/NOTICE)。其他依赖见 [Python 清单](frontend/requirements.txt) 和 [npm 锁文件](frontend/package-lock.json)。
