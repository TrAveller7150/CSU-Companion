# 桌面前端与本地 HTTP 服务

完整安装和首次引导见[根目录说明](../README.md)。桌面界面使用 React、TypeScript 和 Vite。正式启动器在本机随机端口提供静态文件与 API。仅启动 Vite 不会启动教务、模型、群同步及数据库服务。

在仓库根目录完成 `setup.cmd` 后，修改前端可执行以下命令。

```powershell
npm.cmd --prefix frontend test
npm.cmd --prefix frontend run build
& '.\CSU Companion.exe'
```

修改 Python 后需先退出旧服务。启动器入口位于 [backend/desktop.py](../backend/desktop.py)，HTTP 路由见 [launcher.py](launcher.py)，消息批处理见 [batch.py](batch.py)。手机代码在 [src/mobile](src/mobile)，原生插件在 [android](android)。两端的工具名称、字段及必填参数见 [agent-tools.json](../shared/agent-tools.json)。

历史 Tauri 外壳与根目录的 Tkinter 原型不属于本次验收入口。Android 构建见[手机说明](mobile/README.md)。
