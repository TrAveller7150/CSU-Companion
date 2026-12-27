"""校验同步到本机的 QQ v1 消息包。"""
import re
from typing import Any


SUPPORTED_PLATFORMS = ("qq",)
SUPPORTED_COVERAGE = "unverified"
_PACKAGE_KEYS = frozenset(
    {
        "version",
        "platform",
        "accountAlias",
        "groupAlias",
        "start",
        "endExclusive",
        "exportedAt",
        "coverage",
        "messages",
    }
)
_MESSAGE_KEYS = frozenset({"id", "sentAt", "text"})
_HEX64 = re.compile(r"^[0-9a-f]{64}$")
_MAX_EPOCH = 10_000_000_000


class ValidationError(ValueError):
    """输入数据不符合 QQ v1 协议或表单校验失败。"""


def _require_int(value: Any, label: str) -> int:
    if type(value) is not int:
        raise ValidationError(f"{label} 必须是整数")
    return value


def _require_alias(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValidationError(f"{label} 必须是非空文本")
    if value != value.strip():
        raise ValidationError(f"{label} 不能包含首尾空白")
    return value


def validate_package(package: Any) -> dict[str, Any]:
    """严格校验 QQ v1 导出包，返回规范化后的新字典。"""
    if not isinstance(package, dict):
        raise ValidationError("导入包顶层必须是 JSON 对象")

    keys = set(package)
    missing = _PACKAGE_KEYS - keys
    extra = keys - _PACKAGE_KEYS
    if missing:
        raise ValidationError(f"导入包缺少字段：{', '.join(sorted(missing))}")
    if extra:
        raise ValidationError(f"导入包包含未知字段：{', '.join(sorted(extra))}")

    version = _require_int(package["version"], "version")
    if version != 1:
        raise ValidationError("仅支持 version=1 的导出包")

    platform = package["platform"]
    if not isinstance(platform, str) or platform not in SUPPORTED_PLATFORMS:
        raise ValidationError("仅支持 platform=qq")

    coverage = package["coverage"]
    if coverage != SUPPORTED_COVERAGE:
        raise ValidationError("仅接受 coverage=unverified 的导出包")

    account_alias = _require_alias(package["accountAlias"], "accountAlias")
    group_alias = _require_alias(package["groupAlias"], "groupAlias")

    start = _require_int(package["start"], "start")
    end_exclusive = _require_int(package["endExclusive"], "endExclusive")
    exported_at = _require_int(package["exportedAt"], "exportedAt")
    if not 0 < start < _MAX_EPOCH:
        raise ValidationError("start 必须是正的 Unix 秒时间戳")
    if not start < end_exclusive < _MAX_EPOCH:
        raise ValidationError("endExclusive 必须大于 start 且在有效时间范围内")
    if not 0 < exported_at < _MAX_EPOCH:
        raise ValidationError("exportedAt 必须是正的 Unix 秒时间戳")

    raw_messages = package["messages"]
    if type(raw_messages) is not list:
        raise ValidationError("messages 必须是数组")

    messages: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for index, item in enumerate(raw_messages):
        where = f"messages[{index}]"
        if not isinstance(item, dict):
            raise ValidationError(f"{where} 必须是对象")
        item_keys = set(item)
        item_missing = _MESSAGE_KEYS - item_keys
        item_extra = item_keys - _MESSAGE_KEYS
        if item_missing:
            raise ValidationError(
                f"{where} 缺少字段：{', '.join(sorted(item_missing))}"
            )
        if item_extra:
            raise ValidationError(
                f"{where} 包含未知字段：{', '.join(sorted(item_extra))}"
            )

        message_id = item["id"]
        if not isinstance(message_id, str) or not _HEX64.fullmatch(message_id):
            raise ValidationError(f"{where}.id 必须是 64 位小写十六进制 SHA-256")
        if message_id in seen_ids:
            raise ValidationError(f"{where}.id 在同一导入包内重复")
        seen_ids.add(message_id)

        sent_at = _require_int(item["sentAt"], f"{where}.sentAt")
        if not start <= sent_at < end_exclusive:
            raise ValidationError(f"{where}.sentAt 超出导入包时间范围")

        text = item["text"]
        if not isinstance(text, str) or not text.strip():
            raise ValidationError(f"{where}.text 必须是非空文本")
        if "\x00" in text:
            raise ValidationError(f"{where}.text 不能包含 NUL 字符")

        messages.append({"id": message_id, "sentAt": sent_at, "text": text})

    return {
        "version": 1,
        "platform": platform,
        "accountAlias": account_alias,
        "groupAlias": group_alias,
        "start": start,
        "endExclusive": end_exclusive,
        "exportedAt": exported_at,
        "coverage": coverage,
        "messages": messages,
    }
