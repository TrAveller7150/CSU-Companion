"""Opt-in import of already exported plaintext WeChat group snapshots."""
import hashlib
import json
import sys
from collections import Counter
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

import academic

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from sources import wechat_bridge as bridge


def _record_key(record):
    """Stable group identity independent of whether it came from a file or live DB."""
    messages = record.get("messages") if isinstance(record, dict) else None
    first = messages[0] if isinstance(messages, list) and messages and isinstance(messages[0], dict) else {}
    account = str(record.get("accountAlias") or first.get("accountAlias") or "")
    group = str(record.get("groupId") or record.get("groupAlias") or first.get("groupAlias") or "")
    if account or group:
        return account, group
    return "", str(record.get("id") or "")


def _merged_messages(old, new):
    by_id = {}
    for message in [*(old or []), *(new or [])]:
        if isinstance(message, dict) and message.get("id"):
            by_id[str(message["id"])] = message
    return sorted(by_id.values(), key=lambda m: (int(m.get("sentAt") or 0), str(m.get("id") or "")))


def _finalize_record(record):
    record = dict(record)
    messages = _merged_messages([], record.get("messages") or [])
    first = messages[0] if messages else {}
    account = str(record.get("accountAlias") or first.get("accountAlias") or "")
    group = str(record.get("groupId") or record.get("groupAlias") or first.get("groupAlias") or "")
    if account:
        record["accountAlias"] = account
    if group:
        record["groupId"] = group
        record["groupAlias"] = group
        record.setdefault("id", group)
    record["messages"] = messages
    try:
        record["messageCount"] = max(int(record.get("messageCount") or 0), len(messages))
    except (TypeError, ValueError):
        record["messageCount"] = len(messages)
    record["projectableCount"] = len(messages)
    if record.get("lastMessageAt") is None and messages:
        record["lastMessageAt"] = max(int(m.get("sentAt") or 0) for m in messages)
    return record


def _merge_records(existing, incoming):
    """Union saved messages by group; a later sync updates metadata and message bodies."""
    order = []
    merged = {}
    for raw in [*(existing or []), *(incoming or [])]:
        if not isinstance(raw, dict):
            continue
        record = _finalize_record(raw)
        key = _record_key(record)
        if key not in merged:
            order.append(key)
            merged[key] = record
            continue
        previous = merged[key]
        messages = _merged_messages(previous.get("messages"), record.get("messages"))
        combined = dict(previous)
        for field, value in record.items():
            if field != "messages" and value is not None:
                combined[field] = value
        combined["messages"] = messages
        counts = []
        for value in (previous.get("messageCount"), record.get("messageCount")):
            try:
                counts.append(int(value))
            except (TypeError, ValueError):
                pass
        combined["messageCount"] = max([len(messages), *counts])
        combined["projectableCount"] = len(messages)
        times = [int(m.get("sentAt") or 0) for m in messages]
        if times:
            combined["lastMessageAt"] = max(times)
        for field in ("lastSyncAt",):
            values = []
            for value in (previous.get(field), record.get(field)):
                try:
                    values.append(int(value))
                except (TypeError, ValueError):
                    pass
            if values:
                combined[field] = max(values)
        merged[key] = _finalize_record(combined)
    return [merged[key] for key in order]


def _load_saved_path(db_path):
    path = Path(db_path)
    if not path.is_file():
        return []
    with closing(academic._connect(path)) as db:
        if not db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='analysis_state'"
        ).fetchone():
            return []
        return saved(db)


def merge_saved(db_path, records):
    """Persist real-read/group selections into the existing ``wechat_import`` store.

    Existing snapshot selections used the same JSON list.  Keeping one canonical
    store means batch analysis, WeChat history search, task source labels and
    mobile group export all see real sync without a second parallel database.
    """
    if not db_path:
        raise ValueError("invalid db path")
    incoming = [_finalize_record(record) for record in (records or []) if isinstance(record, dict)]
    with closing(academic._connect(db_path)) as db:
        with db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS analysis_state "
                "(name TEXT PRIMARY KEY, value BLOB)"
            )
            row = db.execute(
                "SELECT value FROM analysis_state WHERE name='wechat_import'"
            ).fetchone()
            try:
                current = json.loads(row[0]) if row else []
            except (TypeError, ValueError):
                current = []
            if not isinstance(current, list):
                current = []
            merged = _merge_records(current, incoming)
            db.execute(
                "REPLACE INTO analysis_state(name,value) VALUES('wechat_import',?)",
                (json.dumps(merged, ensure_ascii=False),),
            )
    return merged


def saved(db):
    try:
        row = db.execute("SELECT value FROM analysis_state WHERE name='wechat_import'").fetchone()
    except Exception:
        return []
    if not row:
        return []
    try:
        value = json.loads(row[0])
    except (TypeError, ValueError):
        return []
    if not isinstance(value, list):
        return []
    return [
        record for record in value
        if isinstance(record, dict) and isinstance(record.get("messages"), list) and record["messages"]
    ]


def candidates(root):
    groups = {}
    for folder in (root / "wechat-import", root / "wechat-local-poc" / "final", root / "wechat_plugin" / "groups"):
        if not folder.is_dir() or not folder.resolve().is_relative_to(root.resolve()):
            continue
        for path in folder.rglob("snapshot*.json"):
            if path.name.endswith(".state.json"):
                continue
            try:
                if not path.resolve().is_relative_to(folder.resolve()) or path.stat().st_size > bridge.MAX_BODY_BYTES:
                    continue
                raw = path.read_bytes()
                data = bridge._load_snapshot(json.loads(raw.decode("utf-8-sig")))
                gid = data["conversation"]["id"]
                name = data["conversation"]["name"].strip()
                account = data["account_alias"]
                if not name or not gid.endswith("@chatroom") or not account.startswith("wechat"):
                    continue
                rows, _ = bridge.project_messages(data["messages"], account_alias=account,
                    group_alias=gid, conversation_id=gid, include_types={"text", "announcement"})
                if not rows:
                    continue
                start, end = data["range"]["start_epoch"], data["range"]["end_epoch_exclusive"]
                rank = ((end + 8 * 3600 - 1) // 86400, -start, end, len(rows))
                pair = (account, gid)
                if pair in groups and rank <= groups[pair][0]:
                    continue
                zone = timezone(timedelta(hours=8))
                dates = [datetime.fromtimestamp(t, zone).strftime("%Y-%m-%d") for t in (start, end - 1)]
                preview = dict(id=hashlib.sha256(raw).hexdigest(), groupId=gid, accountAlias=account,
                               name=name, count=len(rows), dates=dates)
                by_type = dict(Counter(str(m.get("message_type") or "other") for m in data["messages"]))
                record = _finalize_record(dict(
                    id=gid, groupId=gid, groupAlias=gid, accountAlias=account, name=name,
                    messages=rows, range=data.get("range"), byType=by_type,
                    messageCount=len(data["messages"]), lastSyncAt=int(path.stat().st_mtime),
                    source="snapshot",
                ))
                groups[pair] = (rank, preview, record)
            except (OSError, ValueError, TypeError, AttributeError, KeyError, OverflowError):
                continue
    return {p["id"]: (p, record) for _, p, record in groups.values()}


def search(batch, body):
    query, offset = body.get("query", ""), body.get("offset", 0)
    if not isinstance(query, str) or len(query) > 150 or type(offset) is not int or offset < 0:
        return {"error": "invalid_request"}
    terms = query.casefold().split()
    with closing(batch.connect()) as db:
        records = saved(db)
    items = []
    for record in records:
        for row in record["messages"]:
            sent = row["sentAt"]
            date = academic._beijing_reference(sent)[:10]
            text = f"{record['name']} {date} {row['text']}".casefold()
            if all(word in text for word in terms):
                items.append(dict(group=record["name"], sentAt=sent, text=row["text"]))
    items.sort(key=lambda item: item["sentAt"], reverse=True)
    return dict(total=len(items), items=items[offset:offset + 30])


def preview(batch, imported_only):
    with closing(batch.connect()) as db:
        records = saved(db)
        names = [record["name"] for record in records]
    groups = [] if imported_only else [p for p, _ in candidates(Path(batch.server.academic_db_path).parent).values()]
    saved_meta = [dict(
        id=record.get("id") or _record_key(record)[1],
        groupId=_record_key(record)[1], name=record.get("name", ""),
        messageCount=int(record.get("messageCount") or len(record.get("messages") or [])),
        projectableCount=len(record.get("messages") or []),
        lastSyncAt=record.get("lastSyncAt"),
    ) for record in records]
    return dict(groups=groups, imported=names, count=sum(len(r["messages"]) for r in records),
                saved=saved_meta)


def selection(db_path, ids):
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        raise ValueError("invalid selection")
    if not ids:
        return None
    available = candidates(Path(db_path).parent)
    if any(i not in available for i in ids):
        raise ValueError("snapshot changed")
    records = [_finalize_record(available[i][1]) for i in dict.fromkeys(ids)]
    try:
        existing = _load_saved_path(db_path)
    except Exception:
        existing = []
    merged = _merge_records(existing, records)
    for record in merged:
        for row in record["messages"]:
            academic._message_from(row)
    return json.dumps(merged, ensure_ascii=False)
