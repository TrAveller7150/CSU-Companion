# 架构、复用与自主实现

[返回首页](../README.md) · [验证记录](evaluation.md) · [汇报提纲](presentation.md)

## 从一条通知到一项安排

教务提供常规课表。群通知包含临时调整、分组、地点与截止时间。学生还知道自己负责哪一项。三类来源的权威范围不同，程序需要分别记录原计划、变更证据和个人选择。

```mermaid
flowchart TD
  Portal[教务网页与 XLS] --> Base[学期课表与成绩]
  Portal --> Degree[选课结果、执行计划、培养方案、学业进度]
  Degree --> Credits[学分核对与毕业要求]
  Base --> Credits
  QQ[QQ OneBot] --> Inbox[同群消息与时间]
  Other[授权导入、截图与口头补充] --> Inbox
  Base --> Context[学期、群类型、学生信息和别名]
  Credits --> Ranking[课程考核与任务排序]
  Inbox --> Context
  Context --> Model[模型提取与工具请求]
  Model -->|需要补证| Tools[桌面共用只读工具]
  Tools -->|按范围返回摘要| Model
  DB --> Tools
  Inbox -->|限定同群前文| Tools
  Model --> Check[日期与节次校验、去重、冲突检查]
  Check -->|缺条件| Ask[向本人追问]
  Ask --> Context
  Check -->|确认后| DB[(本机 SQLite)]
  Base --> DB
  Credits --> DB
  DB --> Progress[桌面学业进度]
  DB --> UI[周课表、待办、优先级与提醒]
  UI -->|分帧二维码或 JSON| Phone[Android 本地日程]
  Notice[所选群的系统通知或手动输入] --> MobileAI[手机独立分析与核实]
  MobileAI --> Phone
```

桌面运行本机 HTTP 服务。前端通过临时访问令牌调用该服务，Python 模块在同一进程中协作。图中的节点表示职责，实际部署不要求为每个节点启动一台服务器。

## 复用和增量

| 环节 | 复用基础 | 项目自行实现 | 代码入口 |
| --- | --- | --- | --- |
| 教务 | 学校已有网页、Playwright、xlrd | 复用登录会话，识别学期和表头，映射教学周与节次，保留调整 | [school_browser.py](../backend/school_browser.py)、[timetable.py](../backend/timetable.py) |
| 学业进度 | 本科生教务的选课、培养和成绩查询页 | 按学期与课程编号核对选课，区分课程总学分和本期计分。保留教务已修总数，单独按有效成绩性质归类，展示培养条款与未核实项 | [degree_progress.py](../backend/degree_progress.py)、[DegreeProgress.tsx](../frontend/src/components/DegreeProgress.tsx) |
| QQ | OneBot HTTP、Notice Hub 历史采集 | 指定群和范围、历史分页、展开合并转发、重复导入校验 | [qq_sync.py](../backend/qq_sync.py)、[notice_export.py](../poc/notice_export.py) |
| 图片和文本 | RapidOCR、模型 API | 同群相邻问答、教师与课程匹配、个人分工、原文依据 | [screenshots.py](../backend/screenshots.py)、[memory.py](../backend/memory.py) |
| 日程 | 模型工具调用 | 先查后改、限定单次、时段冲突检查、确认和撤销 | [工具约定](../shared/agent-tools.json)、[桌面](../backend/agent.py)、[手机](../frontend/src/mobile/mobileAgent.ts) |
| 决策 | 课表、考核信息、用户偏好 | 条件适用性、单项成绩影响、三种权重及理由 | [ranking.py](../backend/academic_rules/ranking.py) |
| 双端传输 | QR 编解码、浏览器压缩接口、Capacitor | 学期快照、分帧去重、预览确认、保留手机调整与完成状态 | [传输](../frontend/src/lib/qrTransfer.ts)、[合并](../frontend/src/mobile/store.ts) |

## 为什么需要程序校验

以“第 15–18 周每周两课时，集中在第 15 和 17 周周四第 5–8 节上课”为例。八课时的总量一致，程序还需要确认同一课程、每周原课唯一、两次新安排均已排入。证据充分才替换原课。跨课程撞课或分组不清时应提示核实。原始课表仍保留。

**桌面后台**按群和消息块分析。使用 DeepSeek、已有课表且启用后台 Agent 时，首轮提供消息、发送时间、群类型、所属课程、学期、学生专业与班级、已确认别名及已有的核实结果。课表全文、整份待办、课程分工和相邻消息不随首轮打包。用户可在「学业助手 → 课程记忆与后台分析」关闭后台 Agent。

**桌面对话与后台查询共用一套工具**，由模型决定是否查询以及查询顺序。程序检查工具名称、参数、数据范围和返回量。实现见 [查询与校验](../backend/agent.py) 和 [后台调用循环](../backend/agent_context.py)。

| 工具 | 可核实的内容 |
| --- | --- |
| `get_course` | 本学期课名、指定课程的教师或某教师所授课程 |
| `get_schedule` | 指定日期的普通课、实验和考试，考虑已经生效的调课 |
| `get_tasks` | 未完成待办，后台必须指定课程或日期 |
| `get_memory` | 指定课程的本学期分工、偏好与实验报告提交方式 |
| `search_messages` | 同账号同群、本学期近 90 天内的前文，命中后最多返回四条。对话须先授权选定群 |

后台每个消息块最多两轮查询、实际执行三次，超额时让模型根据已有证据回答。常规提取最多三次模型请求，漏掉全员提交要求时原有校验还可能单独复查一次。群通知不能直接调用新增、改期、取消或写记忆工具。模型输出须引用当前消息，经过本地校验后才能入库或向用户追问。

**本人对话**可查课程和待办，操作用户核对过的单次安排。手机使用临时查询编号，最多三次请求处理一轮输入。对话间隔超过 15 分钟或课表快照已更新时需重新查询。修改只保存在手机，重新导入时检验目标是否仍匹配。

## 为什么同一个截止日会有不同推荐

| 策略 | 时间 | 工作量 | 成绩影响 | 未完成风险 | 学分 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 均衡 | 30 | 15 | 25 | 20 | 10 |
| 保研 | 25 | 15 | 30 | 20 | 10 |
| 毕业 | 30 | 10 | 10 | 45 | 5 |

各列为百分比，属于项目设计。工作量使用五档估计。分类总占比只有在明确单项权重或已知等权次数时才折算。完成、取消、个人不适用的情况先处理，再给出当前建议。对未来 48 小时截止的必过项，代码另有最低分保护。已知存在补救途径和本人接受补救是两条不同的信息。

桌面端以实际选课为范围，按课程编号排除已获学分和本期不计分的课程。进度条分别展示已获和待获，预测总量以全部通过为前提。排序只使用课表学期一致且完整同步的选课学分，按唯一课程名或学期别名匹配。正学分在 5 分以内按原有整数档位插值，无法确定的课程使用中性分。课程必修属性不会自动转为单项任务必须通过。

## 第三方依赖

[Notice Hub 固定版本](https://github.com/ExpertKT/notice-hub/tree/011bd9c8347327e5d98d2f4d4d2636cb445abf9a) 由初始化脚本另行检出。上游根目录标注 PolyForm Noncommercial 1.0.0，组件范围见其 [NOTICE](https://github.com/ExpertKT/notice-hub/blob/011bd9c8347327e5d98d2f4d4d2636cb445abf9a/NOTICE)。[NapCatQQ](https://github.com/NapNeko/NapCatQQ) 由使用者独立配置。其他依赖见 [Python 清单](../frontend/requirements.txt) 和 [npm 锁文件](../frontend/package-lock.json)。学校网页和第三方客户端行为可能随版本变化。
