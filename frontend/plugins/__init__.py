"""Small built-in plugin boundary for the local CSU launcher.

Plugins are optional, independently owned feature packages under
``frontend/plugins/<name>/``.  The launcher only knows the generic contract:

* a plugin name (used as the first path segment below ``/api/<token>/``);
* ``handle(action, body, method) -> dict`` for JSON actions;
* ``close()`` on server shutdown;
* :class:`PluginError` for expected, user-readable failures.

The WeChat local-history plugin is the first built-in implementation.  Its
public contract is documented in ``docs/31-微信插件接口与CSU对齐说明.md``.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any


class PluginError(Exception):
    """Expected plugin failure that the launcher may show to the local user."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        http_status: int = 400,
        hint: str = "",
    ) -> None:
        super().__init__(message)
        self.code = str(code)
        self.message = str(message)
        self.http_status = int(http_status)
        self.hint = str(hint)


def load_builtin_plugins(server: Any) -> dict[str, Any]:
    """Load optional built-in plugins without making the launcher depend on them.

    A broken optional dependency must not prevent the desktop app (QQ, tasks,
    calendar) from starting.  The failure is logged once for local diagnosis.
    """

    plugins: dict[str, Any] = {}
    try:
        from .wechat import WeChatPlugin

        plugins["wechat"] = WeChatPlugin(server)
    except Exception:  # noqa: BLE001 - plugin is optional at launcher boot
        logging.getLogger("csu.wechat_plugin").exception("微信插件加载失败，启动器继续运行")
    return plugins


__all__ = ["PluginError", "load_builtin_plugins"]
