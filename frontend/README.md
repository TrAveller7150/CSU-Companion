# CSU Companion · QQ 消息中心（阶段 3）

React 19 + TypeScript + Vite 7 + Tailwind CSS 4 + lucide-react + Tauri 2 的本地 QQ 消息整理前端。浅色三栏紧凑界面：来源群筛选、原文搜索、按时间倒序消息列表、原文详情、确定性规则候选、手工标为候选/取消、统计、时间范围与「覆盖未核实」提示；移动端逐级返回（消息 → 来源、详情 → 消息）。

新界面的标记仅保留在当前页面会话，不写入 localStorage、IndexedDB 或 SQLite。浏览器启动器从本机读取已导出的真实 QQ 快照，Tauri 桌面版由用户选取文件。两者均不直接同步 QQ，不上传消息。覆盖状态始终显示为 `unverified`。

## 安装与运行

```powershell
cd frontend
npm install
npm run build        # 生成 dist/
npm test             # Vitest：协议校验、规则、补导/冲突、快照接口
py -3 -m unittest discover -s tests -v   # 启动器纯函数测试，不启动服务
npm run dev          # 浏览器开发模式 http://127.0.0.1:5173
npm run tauri -- dev # Tauri 2 桌面开发（使用纯前端 <input type="file"> 选择本机文件）
npm run tauri -- build
```

也可在仓库根目录双击 `打开消息中心.cmd`（ASCII、任意目录可用、使用 `py -3`；缺少 `dist` 时会提示先构建）。

## 一键启动器（frontend/launcher.py）

- 仅使用 Python 标准库；绑定 `127.0.0.1` 随机端口，只提供 `dist/` 静态资源与一个带随机临时路径的只读快照接口。
- 校验 `Host`（必须为 `127.0.0.1:<端口>`）与 `Origin`；静态路径拒绝目录穿越、反斜杠、NUL、隐藏路径、目录与符号链接逃逸；不记录请求、路径或令牌，不输出任何 CORS 响应头，附严格 CSP。
- 启动后自动打开默认浏览器，并将快照令牌放在 URL 片段中（不发送给静态服务器）；前端读取后立即从地址栏移除。
- 自动读取 `%LOCALAPPDATA%\CSUCompanion\exports\CSU-class-7d.json`；主文件**缺失**时回退到同目录 `Suki-24h-history.json`，并在界面明确显示实际来源与回退提示；两者都不存在则显示空态；文件读取/校验失败不会静默回退。
- 关闭启动器窗口或按 `Ctrl+C` 即停止服务。可加 `--no-browser` 仅启动服务。界面内仍可通过文件选择器手动补导多个本机 JSON。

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
src/components/                 Sidebar / MessageList / DetailPanel / NoticeBanner
src/App.tsx                     会话状态、响应式逐级导航
launcher.py                     标准库本地启动器
src-tauri/                      Tauri 2 最小可构建配置（图标已随项目提供于 src-tauri/icons/）
tests/                          Vitest 与 Python unittest（仅合成数据与临时目录）
```

项目内不包含任何真实消息或用户数据；测试仅使用合成示例与临时文件。
