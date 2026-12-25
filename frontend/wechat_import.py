"""Opt-in import of already exported plaintext WeChat group snapshots."""
import hashlib
import json
import sys
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

import academic

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from poc import wechat_bridge as bridge


def saved(db):
    row = db.execute("SELECT value FROM analysis_state WHERE name='wechat_import'").fetchone()
    return json.loads(row[0]) if row else []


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
                preview = dict(id=hashlib.sha256(raw).hexdigest(), name=name, count=len(rows), dates=dates)
                groups[pair] = (rank, preview, dict(name=name, messages=rows))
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
    return dict(groups=groups, imported=names, count=sum(len(r["messages"]) for r in records))


def selection(db_path, ids):
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        raise ValueError("invalid selection")
    if not ids:
        return None
    available = candidates(Path(db_path).parent)
    if any(i not in available for i in ids):
        raise ValueError("snapshot changed")
    records = [available[i][1] for i in dict.fromkeys(ids)]
    for record in records:
        for row in record["messages"]:
            academic._message_from(row)
    return json.dumps(records, ensure_ascii=False)
