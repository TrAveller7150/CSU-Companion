"""Read only the groups already imported into the assistant's local store."""
import hashlib
from contextlib import closing
from datetime import datetime

import wechat_import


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
