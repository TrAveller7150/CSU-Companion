"""Install the bundled QQ adapter only after the user requests it."""
import json
import os
import secrets
import tempfile
import threading
from pathlib import Path
from types import SimpleNamespace

import qq_sync

_lock = threading.Lock()


def install(root):
    with _lock:
        try:
            # Use the same pinned Notice Hub dependency as QQ history sync.
            qq_sync._load_batch_class()
            from noticehub.qq import napcat_admin
            return prepare(root, napcat_admin)
        except (ImportError, qq_sync.SyncError):
            return "缺少 QQ 组件，请重新安装学业助手。"
        except OSError:
            return "无法安装 QQ 组件，请检查可用空间和目录写入权限。"


def prepare(root, admin):
    if root.exists():
        if (root / "launcher-user.bat").is_file():
            return None
        return "已有 NapCat 目录不完整。为保留原配置，已停止安装。请检查本机 NapCat。"
    if not admin.find_qq_exe():
        return "请先安装 Windows 版电脑 QQ，安装完成后再试。"
    archive = admin.bundled_package()
    if not archive or not archive.is_file():
        return "未找到随附的 NapCat 安装包，请重新安装学业助手。"
    root.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root.parent, prefix="qq-install-") as temp:
        settings = SimpleNamespace(data_dir=Path(temp))
        result = admin.install(settings, archive_path=archive)
        engine = settings.data_dir / "NapCat"
        if not result.get("installed") or not (engine / "launcher-user.bat").is_file():
            return "NapCat 校验或解压失败，请检查安装包是否完整。"
        config = engine / "config"
        config.mkdir(exist_ok=True)
        # No reverse HTTP subscription. The assistant only pulls selected groups.
        server = dict(name="csu", enable=True, host="127.0.0.1", port=qq_sync.ONEBOT_PORT,
                      token=secrets.token_urlsafe(32), enableCors=False, enableWebsocket=False,
                      messagePostFormat="array", debug=False)
        network = dict(httpServers=[server], httpClients=[], httpSseServers=[],
                       websocketServers=[], websocketClients=[], plugins=[])
        ui = dict(host="127.0.0.1", port=16099, token=secrets.token_urlsafe(32), enableLocalAuth=False)
        (config / "onebot11.json").write_text(json.dumps(dict(network=network)), encoding="utf-8")
        (config / "webui.json").write_text(json.dumps(ui), encoding="utf-8")
        # On Windows rename fails if another instance created the destination.
        os.rename(engine, root)
    return None
