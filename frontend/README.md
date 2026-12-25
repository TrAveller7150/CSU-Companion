# CSU Companion · QQ 消息中心（阶段 5）

React 19 + TypeScript + Vite 7 + Tailwind CSS 4 + lucide-react + Tauri 2 的本地 QQ 消息整理前端。浅色三栏紧凑界面：来源群筛选、原文搜索、按时间倒序消息列表、原文详情、确定性规则候选、手工标为候选/取消、统计、时间范围与「覆盖未核实」提示；消息详情原文下方支持事务提取、人工字段仲裁、保存与历史证据查看；移动端逐级返回（消息 → 来源、详情 → 消息）。

候选标记仅保留在当前页面会话，不写入 localStorage 或 IndexedDB。学业任务由本机启动器写入 `%LOCALAPPDATA%\CSUCompanion\academic.sqlite3`（测试可注入临时库）。浏览器启动器从本机读取已导出的真实 QQ 快照，Tauri 桌面版由用户选取文件。覆盖状态始终显示为 `unverified`。

微信本地读取（2026-12-25）：首次引导第 5 步与侧栏「同步微信消息」通过 `frontend/plugins/wechat` 只读本机已登录微信 4.x 的本地库，列出真实群（按最近发言降序）并就所选群读取文字/群公告、本机解码图片并 OCR；真实读取结果与明文快照统一写入 `academic.sqlite3` 的 `analysis_state['wechat_import']`，后续分析、微信记录检索、任务来源和手机导出群名共用。正式启动器运行期间默认每 60 秒按本地库变化签名自动轮询已保存群（默认不修改当前选择；失败/忙时下轮重试）。微信读取不写入 QQ v1 workspace 消息列表，也不伪装成 QQ。详见 [微信真实读取接入说明](../../docs/35-微信真实读取接入说明.md)。

## 安装与运行

```powershell
cd frontend
npm install
npm run build        # 生成 dist/
npm test             # Vitest：协议校验、规则、补导/冲突、快照接口
py -3 -m unittest discover -s tests -v   # 桌面接入层测试
npm run dev          # 浏览器开发模式 http://127.0.0.1:5173
npm run tauri -- dev # Tauri 2 桌面开发（使用纯前端 <input type="file"> 选择本机文件）
npm run tauri -- build
```

也可在仓库根目录双击 `打开消息中心.cmd`（ASCII、任意目录可用；优先使用 `..\tools\nh-venv\Scripts\python.exe`，不存在时改用 `py -3`；缺少 `dist` 时会提示先构建）。

## 一键启动器（../backend/desktop.py）

- 仅使用 Python 标准库；绑定 `127.0.0.1` 随机端口，提供 `dist/` 静态资源、只读快照接口、QQ 同步接口与同源鉴权学业接口。
- 校验 `Host`（必须为 `127.0.0.1:<端口>`）与 `Origin`；静态路径拒绝目录穿越、反斜杠、NUL、隐藏路径、目录与符号链接逃逸；不记录请求、路径或令牌，不输出任何 CORS 响应头，附严格 CSP。
- 启动后自动打开默认浏览器，并将快照令牌放在 URL 片段中（不发送给静态服务器）；前端读取后立即从地址栏移除。
- 自动读取 `%LOCALAPPDATA%\CSUCompanion\exports\CSU-class-7d.json`；主文件**缺失**时回退到同目录 `Suki-24h-history.json`，并在界面明确显示实际来源与回退提示；两者都不存在则显示空态；文件读取/校验失败不会静默回退。
- 关闭启动器窗口或按 `Ctrl+C` 即停止服务。可加 `--no-browser` 仅启动服务。界面内仍可通过文件选择器手动补导多个本机 JSON。

## 学业接口与本地模型

- 学业接口为同源鉴权 JSON POST：`/api/{token}/academic/{extract,save,list,history}`，直接转发给 `academic.handle` 并原样返回结果对象（含 `{"error":"code"}`）；只接受 POST + `application/json`，拒绝查询参数、重复字段、非对象顶层与超长请求体（64 KiB）。
- 默认数据库为 `%LOCALAPPDATA%\CSUCompanion\academic.sqlite3`；`create_server(..., academic_db_path=...)` 可注入临时库用于测试，首次调用自动建表。
- 模型预设：本地为 `http://127.0.0.1:18081/v1` + `qwen`；DeepSeek 预设为官方 `https://api.deepseek.com` + `deepseek-flash`；也可选择自定义兼容 API。远程提取前会确认目标域名，API Key 仅保留在当前页面内存。
- 当 `打开消息中心.cmd` 所在的仓库 `..\tools\llama` 下同时存在 `llama-server.exe` 与 `qwen.gguf` 时，`launcher.py` 在首次本地提取需要时隐藏启动轻量包装脚本 `llama_wrapper.py`，再隐藏启动 llama-server（`-m qwen.gguf -a qwen --host 127.0.0.1 --port 18081 -c 4096 -t 6 --no-webui --log-disable`），不打开额外窗口；对自己启动的进程会等待 HTTP `/health` 就绪后再返回。退出时仅清理自己启动的进程，若 18081 已被占用则视为已有服务，不启动也不结束它。未安装时返回 `local_model_unavailable`，界面提示在模型设置中配置自带 API。
- 安全约定：模型 API Key 仅取当次请求的 `config.apiKey`，不回退环境变量；凭证不落盘、不回显。前端切换模型来源或手动修改 API 地址时立即清空内存中的 Key；远程地址必须为 https，本地 http 仅限回环地址；模型请求禁止重定向且不使用系统代理，仅发送当前消息正文与北京时间参考。
- 前后端字段与错误码保持一致：任务 ID 由后端返回整数、前端按字符串展示并兼容回传；历史记录按字段记录 `oldValue/newValue/evidence`；更新已有任务时必须勾选至少一个冲突字段并携带匹配的 `version`。

## QQ v1 数据约定

校验逻辑对照 `csu_companion/domain.py` 与 `poc/notice-demo-qq.json` 独立实现在 `src/domain/`：

- 严格 JSON：拒绝重复字段、`NaN`/`Infinity`、非有限数值、尾逗号与多余内容；BOM 兼容 UTF-8-SIG。
- 顶层字段必须恰好为 `version`、`platform`、`accountAlias`、`groupAlias`、`start`、`endExclusive`、`exportedAt`、`coverage`、`messages`；仅接受 `version=1`、`platform=qq`、`coverage=unverified`，整数时间戳与消息字段需为整数（`1.0`、`1e0` 被拒绝）。
- 别名为非空且无首尾空白；消息 `id` 为 64 位小写十六进制 SHA-256 且在包内唯一；`sentAt ∈ [start, endExclusive)`；`text` 非空且不含 NUL。
- 会话内多文件导入：逐文件校验与冲突检测全部通过才提交（原子错误）；同来源群同标识且时间/原文一致则去重并合并补导文件记录；同标识内容不同则整批回滚。
- 规则与截止时间提示：作业/考试/延期关键词、中文日期/相对日期/星期/时段解析，尽量对齐 Python 规则；建议截止时间仅作提示，需人工确认。
- 手工候选为独立「人工候选」，按消息切换「标为候选 / 取消候选」，不覆盖规则候选；规则候选与人工候选都只在会话内计数。

## 结构

```text
src/domain/json.ts, qq.ts        严格 JSON 与 QQ v1 校验
src/domain/rules.ts             关键词规则与截止时间提示
src/domain/workspace.ts         补导去重、原子错误、统计、筛选、候选状态
src/data/snapshotSource.ts      可迁移数据入口：启动器快照 + 本机文件选择
src/domain/calendar.ts          课表与事务校验、日期与教学周、截止时间
src/domain/weekGrid.ts          周视图排课、冲突检测与布局计算
src/components/                 页面入口与通用组件
src/components/calendar/        周课表、实验索引、扫码传输
src/components/dashboard/       任务、课程、考核与复习计划编辑
src/lib/                        通用工具、移动端导出与二维码分帧
src/mobile/                     移动端界面与本地存储
android/                        Capacitor Android 工程
src/App.tsx                     会话状态、响应式逐级导航
launcher.py                     标准库本地启动器
wechat_import.py                微信明文快照 + 真实读取统一保存/合并/检索/预览
plugins/wechat/                 真实读取引擎与 wechat/* 插件服务（status/overview/groups/sync/analyze）
academic.py                     旧启动入口兼容层，业务实现位于 ../backend/academic.py
../backend/                     桌面服务入口、学业业务、课表规则及后端测试
src/components/WeChatSetupStep.tsx  首次引导第 5 步（真实读取 + 明文快照回退）
src/components/WeChatSyncPanel.tsx  侧栏微信同步/分析面板
src/components/WeChatHistory.tsx、SavedWeChat.tsx  微信保存记录检索与离线群摘要
src/data/wechatSync.ts          微信插件 HTTP 客户端与 overview 解析
src-tauri/                      Tauri 2 最小可构建配置（图标已随项目提供于 src-tauri/icons/）
tests/                          Vitest 与桌面接入层测试
```

项目内不包含任何真实消息或用户数据；测试仅使用合成示例与临时文件。
