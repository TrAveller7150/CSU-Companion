"""Built-in WeChat local-history plugin for CSU Companion."""

from .engine import EngineError, LocalWeChatEngine
from .service import PLUGIN_NAME, PLUGIN_VERSION, WeChatPlugin

__all__ = [
    "EngineError",
    "LocalWeChatEngine",
    "PLUGIN_NAME",
    "PLUGIN_VERSION",
    "WeChatPlugin",
]
