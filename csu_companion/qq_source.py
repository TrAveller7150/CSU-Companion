"""本机 QQ 读取适配层：惰性复用 poc.notice_export.Batch。"""

from __future__ import annotations

from typing import Any

from . import domain


class QQFetchError(RuntimeError):
    """后台读取本机 QQ 或校验导出包失败。"""


def _clean_text(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise domain.ValidationError(f"{label}不能为空")
    return value.strip()


def _load_batch() -> Any:
    """仅在真正读取时导入，避免应用启动时加载 poc 的额外依赖。"""
    try:
        from poc.notice_export import Batch
    except Exception as exc:  # pragma: no cover - 真实依赖缺失时给出中文提示
        raise QQFetchError(f"无法加载本机 QQ 导出模块：{exc}") from exc
    return Batch


def fetch_qq_package(
    *,
    account: str,
    group: str,
    alias: str,
    start: int,
    end_exclusive: int,
    port: int,
) -> dict[str, Any]:
    """按账号、群与时间范围调用 Batch.fetch/package，返回并严格校验 v1 包。

    OneBot 令牌由 Batch.fetch 自行从环境变量 CSU_ONEBOT_TOKEN 读取；
    本模块不接收、不保存、不记录任何令牌。
    """
    account_text = _clean_text(account, "账号标识")
    group_text = _clean_text(group, "群号")
    alias_text = _clean_text(alias, "群别名")
    if type(start) is not int or type(end_exclusive) is not int:
        raise domain.ValidationError("读取时间范围必须是 Unix 秒整数")
    if not 0 < start < end_exclusive < 10_000_000_000:
        raise domain.ValidationError("读取时间范围无效：结束时间必须晚于开始时间")
    if type(port) is not int or not 1 <= port <= 65535:
        raise domain.ValidationError("本机 OneBot HTTP 端口必须在 1 到 65535 之间")

    try:
        batch_type = _load_batch()
        batch = batch_type("qq", account_text, group_text, start, end_exclusive)
        batch.fetch(port)
        package = batch.package(alias_text)
    except (domain.ValidationError, QQFetchError):
        raise
    except Exception as exc:
        raise QQFetchError(f"读取本机 QQ 失败：{exc}") from exc

    try:
        return domain.validate_package(package)
    except domain.ValidationError as exc:
        raise QQFetchError(f"QQ 导出数据校验失败：{exc}") from exc
