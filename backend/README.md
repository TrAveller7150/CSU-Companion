# CSU Companion 桌面后端

在仓库根目录运行 `desktop.cmd`。脚本会检查 `frontend/dist`，再启动 `backend/desktop.py`。桌面网页仍在 `frontend` 内构建。

| 目录或文件 | 职责 |
| --- | --- |
| `academic.py`、`inbox.py`、`questions.py`、`memory.py` | 事务存储、消息处理、追问与个人记忆 |
| `academic_rules/` | 调课、实验时间、通知解释与优先级计算 |
| `planner.py`、`study.py`、`review.py`、`reminders.py` | 学业计划、复习和提醒 |
| `timetable.py`、`school_browser.py` | 课表与教务浏览器 |
| `qq_sync.py`、`qq_images.py`、`screenshots.py` | QQ 同步、图片与截图识别 |
| `llama_wrapper.py` | 本地模型进程管理 |
| `tests/` | 后端单元测试与桌面启动测试 |

## 兼容边界

桌面 HTTP 适配器 `launcher.py`、`batch.py`、`adjustments.py`、`school.py` 仍与微信接入代码（`wechat_import.py`、`plugins/wechat/`）一起留在 `frontend/`。旧入口通过 `frontend/academic.py` 引用后端实现。新业务逻辑放在这里，避免在两侧重复维护。微信真实读取/统一保存的当前流程见 `docs/35-微信真实读取接入说明.md`。

## 测试

在 `backend` 目录使用项目 Python 环境运行以下命令。`-t .` 使测试按包加载，能够找到桌面接入层。

```powershell
python -B -m unittest discover -s tests -t .
```

仓库根目录的 `一键自检.cmd` 同时覆盖后端、桌面接入层与前端。
