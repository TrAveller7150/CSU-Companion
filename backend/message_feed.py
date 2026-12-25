"""Read only the groups already imported into the assistant's local store."""
import base64
import hashlib
import json
from pathlib import Path
from contextlib import closing
from datetime import datetime

import wechat_import


def image_source(batch, mid):
    """Only resolve imported OCR evidence to existing local preview files."""
    missing = {"error": "image_unavailable"}
    if not isinstance(mid, str) or not mid.startswith("ocr-"):
        return missing
    with closing(batch.connect()) as db:
        row = next((m for r in wechat_import.saved(db) for m in r["messages"] if m["id"]==mid), None)
    if not row:
        return missing
    root = Path(batch.server.academic_db_path).resolve().parent / "wechat_plugin"
    media = root / "media"
    for snapshot in (root / "groups").glob("*/snapshot.json"):
        try:
            if not snapshot.resolve().is_relative_to(root / "groups") or snapshot.stat().st_size>16*1024*1024:
                continue
            data = json.loads(snapshot.read_text(encoding="utf-8-sig"))
            account, group = data["account_alias"], data["conversation"]["id"]
            if (account,group)!=(row["accountAlias"],row["groupAlias"]):
                continue
            for m in data["messages"]:
                if m.get("message_type")!="image":
                    continue
                digest = hashlib.sha256("\0".join(("wechat-ocr",account,group,str(m["message_id"]))).encode()).hexdigest()
                if mid!="ocr-"+digest:
                    continue
                for item in m.get("attachments") or []:
                    path = Path(item.get("decoded_path") or "")
                    if not path.is_relative_to(media) or not path.resolve().is_relative_to(media):
                        continue
                    if not path.is_file() or path.stat().st_size>6*1024*1024:
                        continue
                    raw = path.read_bytes()
                    mime = "png" if raw.startswith(b"\x89PNG\r\n\x1a\n") else "jpeg" if raw.startswith(b"\xff\xd8\xff") else None
                    if mime:
                        return {"image":"data:image/"+mime+";base64,"+base64.b64encode(raw).decode(),
                                "thumbnail":item.get("decoded_from")!="full"}
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
    return missing


def saved_messages(batch, previous):
    with closing(batch.connect()) as db:
        row = db.execute("SELECT value FROM analysis_state WHERE name='wechat_import'").fetchone()
        raw = row[0] if row else ""
        version = hashlib.sha256(raw if isinstance(raw, bytes) else raw.encode()).hexdigest()
        if previous == version:
            return {"version": version}
        groups = []
        for record in wechat_import.saved(db):
            first = record["messages"][0]
            account = record.get("accountAlias") or first.get("accountAlias")
            group = record.get("groupAlias") or record.get("groupId") or first.get("groupAlias")
            if not account or not group:
                continue
            messages = []
            for item in record["messages"]:
                try:
                    sent = int(item["sentAt"])
                    if sent > 10**12:
                        sent //= 1000
                    datetime.fromtimestamp(sent)
                except (KeyError, ValueError, TypeError, OSError, OverflowError):
                    continue
                if sent > 0 and item.get("id") and isinstance(item.get("text"), str):
                    messages.append(dict(id=str(item["id"]), sentAt=sent, text=item["text"]))
            groups.append(dict(accountAlias=account, groupAlias=group,
                               name=record.get("name") or group, messages=messages))
    return dict(version=version, groups=groups)
