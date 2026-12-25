"""Project a WeChat local-history export into CSU's existing academic/run input.

This is the non-invasive Phase-4 bridge.  It does not change QQ code, the QQ
JSON v1 contract or any CSU database schema.  It only:

1. validates the native ``csu.wechat.local.snapshot.v1`` file (or its JSONL
   incremental feed);
2. projects selected messages to the five fields already accepted by
   ``csu/frontend/batch.py``'s ``academic/run`` action;
3. optionally POSTs that projection to a running launcher's
   ``/api/<token>/academic/run`` endpoint.

The default dry-run is deterministic and makes no network/model call.  Text
and group announcements are projected by default; attachments and system
events stay in the native export unless explicitly requested with --types.
"""

from __future__ import annotations

import argparse
import getpass
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping, Optional


SNAPSHOT_SCHEMA = "csu.wechat.local.snapshot.v1"
DEFAULT_TYPES = "text,announcement"
MAX_BODY_BYTES = 32 * 1024 * 1024 - 1024  # launcher limit is 32 MiB
TZ = timezone(timedelta(hours=8))


class BridgeError(ValueError):
    pass


def _timestamp_epoch(value: Any) -> int:
    if not isinstance(value, str) or not value.strip():
        raise BridgeError("消息 timestamp 缺失或不是 ISO-8601 字符串")
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError as error:
        raise BridgeError(f"无法解析消息 timestamp：{value!r}") from error
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=TZ)
    return int(parsed.timestamp())


def _load_snapshot(data: Any) -> dict[str, Any]:
    if not isinstance(data, dict):
        raise BridgeError("快照顶层必须是 JSON 对象")
    if data.get("schema") != SNAPSHOT_SCHEMA:
        raise BridgeError(f"快照 schema 不是 {SNAPSHOT_SCHEMA}")
    if data.get("platform") != "wechat":
        raise BridgeError("快照 platform 必须是 wechat")
    conversation = data.get("conversation")
    if not isinstance(conversation, dict) or not conversation.get("id"):
        raise BridgeError("快照缺少 conversation.id")
    if not isinstance(data.get("account_alias"), str) or not data["account_alias"].strip():
        raise BridgeError("快照缺少非空 account_alias")
    account_alias = data["account_alias"].strip()
    messages = data.get("messages")
    if not isinstance(messages, list):
        raise BridgeError("快照 messages 必须是数组")
    time_range = data.get("range") or {}
    start = time_range.get("start_epoch")
    end = time_range.get("end_epoch_exclusive")
    if not isinstance(start, int) or not isinstance(end, int) or start >= end:
        raise BridgeError("快照 range 起止时间无效")
    for index, message in enumerate(messages):
        _require_message(message, where=f"messages[{index}]")
        if str(message.get("conversation_id") or "") != str(conversation["id"]):
            raise BridgeError(f"messages[{index}] 的 conversation_id 与快照会话不一致")
        message_account = str(message.get("account_alias") or "").strip()
        if message_account and message_account != account_alias:
            raise BridgeError(f"messages[{index}] 的 account_alias 与快照不一致")
        stamp = _timestamp_epoch(message["timestamp"])
        if not start <= stamp < end:
            raise BridgeError(f"messages[{index}] 的 timestamp 不在快照声明范围内")
    return data


def _require_message(message: Any, *, where: str) -> None:
    if not isinstance(message, dict):
        raise BridgeError(f"{where} 必须是对象")
    for field in ("message_id", "timestamp", "message_type", "content"):
        if field not in message:
            raise BridgeError(f"{where} 缺少 {field}")
    if not isinstance(message["message_id"], str) or not message["message_id"].strip():
        raise BridgeError(f"{where}.message_id 不能为空")
    if not isinstance(message["message_type"], str) or not message["message_type"].strip():
        raise BridgeError(f"{where}.message_type 不能为空")
    if not isinstance(message["content"], str):
        raise BridgeError(f"{where}.content 必须是字符串")
    if "\x00" in message["content"]:
        raise BridgeError(f"{where}.content 含 NUL 字符")
    _timestamp_epoch(message["timestamp"])


def _read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8-sig")
    except OSError as error:
        raise BridgeError(f"读不出来：{path}（{error}）") from error


def load_messages(path: Path) -> tuple[dict[str, Any], dict[str, Any], str]:
    """Load either a snapshot JSON or a JSONL incremental feed.

    Returns (messages metadata, source metadata, input kind).
    """
    text = _read_text(path)
    stripped = text.lstrip()
    if not stripped:
        raise BridgeError(f"输入文件为空：{path}")
    if stripped.startswith("{"):
        try:
            parsed = json.loads(text)
        except ValueError:
            parsed = None
        if isinstance(parsed, dict) and parsed.get("schema") == SNAPSHOT_SCHEMA:
            snapshot = _load_snapshot(parsed)
            return (
                {
                    "messages": snapshot["messages"],
                    "conversation_id": snapshot["conversation"]["id"],
                    "conversation_name": snapshot["conversation"].get("name", ""),
                    "account_alias": snapshot["account_alias"].strip(),
                },
                {"kind": "snapshot", "path": str(path)},
                "snapshot",
            )
        if isinstance(parsed, dict):
            # A one-line JSONL feed is indistinguishable from a JSON object.
            if "message_id" in parsed:
                text = "\n" + text
            else:
                raise BridgeError(f"不是受支持的微信导出：{path}")

    messages: list[dict[str, Any]] = []
    by_id: dict[str, dict[str, Any]] = {}
    for line_number, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        try:
            message = json.loads(line)
        except ValueError as error:
            raise BridgeError(f"{path}:{line_number} 不是有效 JSON") from error
        _require_message(message, where=f"{path}:{line_number}")
        # new-out is an append-only change feed.  A message that was corrected
        # later in the same file supersedes its earlier version; keeping both
        # would trip the duplicate-id conflict check below.
        by_id[str(message["message_id"])] = message
    messages = list(by_id.values())
    if not messages:
        raise BridgeError(f"输入没有消息：{path}")
    conversation_ids = {str(message.get("conversation_id") or "") for message in messages}
    if len(conversation_ids) != 1 or "" in conversation_ids:
        raise BridgeError("JSONL 必须是同一个 conversation_id 的消息")
    conversation_id = next(iter(conversation_ids))
    conversation_name = next(
        (str(m.get("conversation_name") or "") for m in messages if m.get("conversation_name")), ""
    )
    accounts = {str(m.get("account_alias") or "").strip() for m in messages} - {""}
    if len(accounts) > 1:
        raise BridgeError("JSONL 中出现了多个 account_alias，拒绝混用")
    account_alias = next(iter(accounts), "")
    return (
        {
            "messages": messages,
            "conversation_id": conversation_id,
            "conversation_name": conversation_name,
            "account_alias": account_alias,
        },
        {"kind": "jsonl", "path": str(path)},
        "jsonl",
    )


def parse_types(value: str) -> set[str]:
    parts = {part.strip() for part in str(value or "").split(",") if part.strip()}
    if not parts:
        raise BridgeError("--types 不能为空")
    supported = {
        "text", "image", "voice", "video", "emoji", "location", "file",
        "forward", "announcement", "system", "link", "other",
    }
    unknown = sorted(parts - supported)
    if unknown:
        raise BridgeError("不支持的 message_type：" + "、".join(unknown))
    return parts


def project_messages(
    messages: Iterable[Mapping[str, Any]],
    *,
    account_alias: str,
    group_alias: str,
    include_types: set[str],
    conversation_id: str,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Return the strict ``academic/run`` message projection and skip stats."""
    account_alias = str(account_alias or "").strip()
    group_alias = str(group_alias or "").strip()
    if not account_alias or not group_alias:
        raise BridgeError("accountAlias 与 groupAlias 都必须非空且稳定")
    projected: list[dict[str, Any]] = []
    by_type: dict[str, int] = {}
    seen: dict[str, tuple[int, str]] = {}
    for message in messages:
        message_type = str(message["message_type"])
        by_type[message_type] = by_type.get(message_type, 0) + 1
        if message.get("conversation_id") not in (None, "") and str(message.get("conversation_id")) != conversation_id:
            raise BridgeError("消息的 conversation_id 与请求的会话不一致")
        if message_type not in include_types:
            continue
        text = message["content"]
        if not text.strip():
            continue
        sent_at = _timestamp_epoch(message["timestamp"])
        stable_message_id = str(message["message_id"]).strip()
        if not stable_message_id:
            continue
        digest = hashlib.sha256(
            ("csu.wechat.v1\0" + account_alias + "\0" + conversation_id + "\0" + stable_message_id).encode("utf-8")
        ).hexdigest()
        previous = seen.get(digest)
        if previous is not None:
            if previous != (sent_at, text):
                raise BridgeError(
                    "同一消息标识对应两份不同正文或时间，拒绝投影：" + stable_message_id
                )
            continue
        seen[digest] = (sent_at, text)
        projected.append({
            "id": digest,
            "text": text,
            "sentAt": sent_at,
            "groupAlias": group_alias,
            "accountAlias": account_alias,
        })
    projected.sort(key=lambda item: (item["sentAt"], item["id"]))
    payload = {"messages": projected}
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(raw) > MAX_BODY_BYTES:
        raise BridgeError(
            f"投影请求体 {len(raw)} 字节超过 32 MiB 上限；请按日期拆分为多个快照后分别提交。"
        )
    stats = {
        "input_by_type": by_type,
        "selected_types": sorted(include_types),
        "projected": len(projected),
        "skipped": sum(by_type.values()) - len(projected),
    }
    return projected, stats


def _write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        with temp.open("w", encoding="utf-8", newline="\n") as handle:
            json.dump(value, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
    finally:
        if temp.exists():
            temp.unlink(missing_ok=True)


def post_projection(
    base_url: str,
    token: str,
    messages: list[dict[str, Any]],
    *,
    timeout: float = 30.0,
) -> dict[str, Any]:
    if not base_url.strip():
        raise BridgeError("--post 需要 --base-url")
    if not token.strip():
        raise BridgeError("--post 需要启动器 token（环境变量 CSU_ACADEMIC_TOKEN 或交互输入）")
    if not messages:
        raise BridgeError("没有可提交的消息")
    url = base_url.rstrip("/") + "/api/" + urllib.parse.quote(token.strip(), safe="") + "/academic/run"
    body = json.dumps({"messages": messages}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(body) > MAX_BODY_BYTES:
        raise BridgeError("请求体超过 32 MiB 上限")
    request = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read(1024 * 1024)
            status = response.status
    except urllib.error.HTTPError as error:
        raise BridgeError(f"CSU 拒绝提交（HTTP {error.code}）；请核对端口、token 与启动器状态。") from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise BridgeError(f"连不上 CSU 启动器：{error}") from error
    try:
        reply = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as error:
        raise BridgeError(f"CSU 返回的不是 JSON（HTTP {status}）") from error
    if not isinstance(reply, dict) or reply.get("error") or not reply.get("started"):
        reason = reply.get("error") if isinstance(reply, dict) else type(reply).__name__
        raise BridgeError(f"CSU 未接受提交：{reason}")
    return reply


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="把微信本地导出投影为 CSU academic/run 请求；默认只做离线 dry-run。"
    )
    parser.add_argument("--input", required=True, type=Path, help="导出的 snapshot JSON 或 new-out JSONL")
    parser.add_argument("--out", type=Path, help="可选：写出只含 messages 的投影 JSON")
    parser.add_argument("--types", default=DEFAULT_TYPES, help="投影的 message_type，逗号分隔（默认 text,announcement）")
    parser.add_argument("--account-alias", help="覆盖账号别名（快照默认使用其 account_alias）")
    parser.add_argument("--group-alias", help="覆盖群别名（默认 conversation_id；确定后不要更改）")
    parser.add_argument("--post", action="store_true", help="POST 到运行中的 CSU 启动器（会触发真实模型分析）")
    parser.add_argument("--base-url", default="", help="例如 http://127.0.0.1:端口；仅 --post 时使用")
    parser.add_argument("--token", help="启动器 URL 中的 token；更推荐环境变量 CSU_ACADEMIC_TOKEN")
    parser.add_argument("--timeout", type=float, default=30.0, help="POST 超时秒（默认 30）")
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = _parser().parse_args(argv)
    try:
        include_types = parse_types(args.types)
        loaded, source, kind = load_messages(args.input)
        account_alias = args.account_alias or loaded["account_alias"] or "wechat-local"
        group_alias = args.group_alias or loaded["conversation_id"]
        projected, stats = project_messages(
            loaded["messages"],
            account_alias=account_alias,
            group_alias=group_alias,
            include_types=include_types,
            conversation_id=loaded["conversation_id"],
        )
        projection = {"messages": projected}
        if args.out is not None:
            _write_json(args.out, projection)
        print(
            f"输入：{kind}，{len(loaded['messages'])} 条；"
            f"按类型：{stats['input_by_type']}；"
            f"投影 {stats['projected']} 条（types={','.join(sorted(include_types))}），跳过 {stats['skipped']} 条。"
        )
        print(f"会话：{loaded['conversation_name'] or loaded['conversation_id']}；accountAlias={account_alias}，groupAlias={group_alias}")
        if args.out is not None:
            print(f"投影文件：{args.out}")
        elif not args.post:
            print(json.dumps(projection, ensure_ascii=False, indent=2))
        if args.post:
            token = args.token or os.environ.get("CSU_ACADEMIC_TOKEN", "")
            if not token and sys.stdin.isatty():
                token = getpass.getpass("CSU 启动器 token：")
            reply = post_projection(args.base_url, token, projected, timeout=args.timeout)
            print("已提交 academic/run：" + json.dumps(reply, ensure_ascii=False))
        return 0
    except BridgeError as exc:
        print(f"失败：{exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
