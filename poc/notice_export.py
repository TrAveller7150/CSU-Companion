"""Export one authorized group to CSU JSON v1. Notice Hub 011bd9c."""
import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

root = Path(__file__).resolve().parents[1]
dependency = root / ".deps" / "notice-hub"
sys.path.insert(0, str(dependency if dependency.is_dir() else root.parent / "tools/notice-hub"))
from noticehub.application.history import backfill_range
from noticehub.adapters.qq.onebot import flatten_message
from noticehub.ingest.catchup import NapCatClient
from noticehub.platform.config import Settings


class HistoryClient(NapCatClient):
    """NapCat 4.18.42 needs reverse_order to page towards older records."""
    batch = None

    def expand_forwards(self, page):
        # Keep the parent intact. Independent IDs avoid conflicts on replay or a failed lookup.
        batch = self.batch
        if batch is None:
            return
        for parent in page:
            sent = int(parent.get("time") or 0)
            if str(parent.get("group_id")) != batch.group or not batch.start <= sent < batch.end:
                continue
            batch.collect_images(parent.get('message'), sent)
            for segment in parent.get("message") or []:
                if not isinstance(segment, dict) or segment.get("type") != "forward":
                    continue
                data = segment.get("data") or {}
                if not isinstance(data, dict):
                    continue
                resource = data.get("id") or parent.get("message_id")
                if not resource:
                    continue
                children = data.get("content")
                if not children:
                    try:
                        children = self.call("get_forward_msg", {"id": str(resource)})["data"]["messages"]
                    except Exception:
                        continue
                if not isinstance(children, list):
                    continue
                for index, child in enumerate(children):
                    if not isinstance(child, dict):
                        continue
                    node = child.get("data") if child.get("type") == "node" else child
                    if not isinstance(node, dict):
                        continue
                    batch.collect_images(node.get('message') or node.get('content'), sent)
                    try:
                        text = flatten_message(node.get("message") or node.get("content") or node.get("raw_message"))
                    except (AttributeError, TypeError):
                        continue
                    if not text:
                        continue
                    original = str(node.get("time") or "")
                    stamp = datetime.fromtimestamp(int(original),timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M") if original.isdecimal() and len(original)==10 else ""
                    label = f"转发 · {stamp}" if stamp else "转发 · 原时间未知"
                    batch.insert_message(msg_id=f"forward:{parent.get('message_id')}:{resource}:{index}", group_id=batch.group,
                                         ts=datetime.fromtimestamp(sent,timezone.utc).isoformat(), content=f"【{label}】{text}")

    def group_history(self, group_id, count, message_seq=None):
        payload = dict(group_id=str(group_id), count=min(count, 50), reverse_order=True)
        if message_seq is not None:
            payload["message_seq"] = message_seq
        page = self.call("get_group_msg_history", payload)["data"]["messages"]
        if not isinstance(page, list):
            raise ValueError("Invalid history page")
        if page and message_seq is not None:
            oldest = min(page, key=lambda m: int(m["time"]))
            if str(oldest.get("message_seq")) == str(message_seq):
                if len(page) == 1:
                    return []
                raise ValueError("History cursor stalled")
        self.expand_forwards(page)
        return page


def epoch(value):
    d = datetime.fromisoformat(value)
    if d.tzinfo is None or d.microsecond:
        raise ValueError("Expected ISO timestamp with timezone and whole seconds")
    return int(d.timestamp())


class Batch:
    def __init__(self, platform, account, group, start, end):
        if start >= end or not account.strip() or not group.strip():
            raise ValueError("Invalid selection")
        self.start, self.end = start, end
        self.group = group
        self.platform = platform
        self.account = account
        self.rows = {}
        self.images = {}

    def collect_images(self, segments, sent):
        for part in segments if isinstance(segments,list) else []:
            if not isinstance(part,dict) or part.get('type')!='image' or not isinstance(part.get('data'),dict):
                continue
            name = part['data'].get('file')
            if isinstance(name,str) and re.fullmatch(r'[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,159}',name):
                self.images.setdefault(name,sent)

    def insert_message(self, *, msg_id, group_id, ts, content, **ignored):
        # Notice Hub stores naive Windows local times to second precision.
        sent = int(datetime.fromisoformat(ts).timestamp())
        if group_id != self.group or not self.start <= sent < self.end:
            return False
        if not msg_id.strip() or not content.strip():
            raise ValueError("Missing message id or text")
        identity = [self.platform, self.account, group_id, msg_id]
        key = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
        row = dict(id=key, sentAt=sent, text=content)
        if key in self.rows:
            if self.rows[key] != row:
                raise ValueError("Conflicting versions of one message")
            return False
        self.rows[key] = row
        return True

    def chatlab(self, path):
        if self.platform != "wechat":
            raise ValueError("Expected a WeChat export")
        with path.open(encoding="utf-8-sig") as src:
            records = (json.loads(line) for line in src if line.strip() and not line.lstrip().startswith("#"))
            header = next(records, {})
            meta = header.get("meta", {})
            if (header.get("_type") != "header" or meta.get("type") != "group"
                    or meta.get("platform") != "wechat" or str(meta.get("groupId") or "") != self.group):
                raise ValueError("Unexpected ChatLab source or group")
            for msg in records:
                if msg.get("_type") == "member":
                    continue
                if msg.get("_type") != "message":
                    raise ValueError("Unknown ChatLab record")
                if msg.get("type") != 0:
                    continue
                stamp = msg.get("timestamp")
                if type(stamp) is not int or not 0 < stamp < 10_000_000_000:
                    raise ValueError("Expected Unix seconds")
                if self.start <= stamp < self.end:
                    self.insert_message(msg_id=str(msg.get("platformMessageId") or ""),
                                        group_id=self.group, content=msg.get("content") or "",
                                        ts=datetime.fromtimestamp(stamp, timezone.utc).isoformat())

    def snapshot(self, path):
        sources = ("wechat", "wechat") if self.platform == "wechat" else ("onebot", "onebot-catchup")
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            for mid, ts, text in db.execute(
                "SELECT msg_id,ts,content FROM messages WHERE group_id=? AND source IN (?,?)",
                (self.group, *sources)):
                self.insert_message(msg_id=mid, group_id=self.group, ts=ts, content=text)

    def refresh_wechat(self, path):
        """Read committed app records only. Rebuild from the selected range on restart."""
        if self.platform != "wechat":
            raise ValueError("Expected WeChat")
        before = len(self.rows)
        cursor = getattr(self, "_hub_cursor", 0)
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            for row, mid, ts, text in db.execute(
                "SELECT rowid,msg_id,ts,content FROM messages WHERE group_id=? AND source='wechat' "
                "AND rowid>? ORDER BY rowid", (self.group, cursor)):
                self.insert_message(msg_id=mid, group_id=self.group, ts=ts, content=text)
                cursor = row
        self._hub_cursor = cursor
        return len(self.rows) - before

    def fetch(self, port):
        if self.platform != "qq" or not 1 <= port <= 65535:
            raise ValueError("OneBot requires QQ and a local HTTP port")
        client = HistoryClient(f"http://127.0.0.1:{port}", os.getenv("CSU_ONEBOT_TOKEN", ""), timeout=30)
        client.batch = self
        result = backfill_range(Settings(), self, groups=[self.group], since=self.start,
                                until=self.end - 1, client=client)
        if not result["ok"] or result["groups"][0]["capped"]:
            raise RuntimeError("History failed or hit scan limit. No file written.")
        return result["scanned"]

    def package(self, alias):
        if not alias.strip():
            raise ValueError("Group alias required")
        return dict(version=1, platform=self.platform, accountAlias=self.account,
                    groupAlias=alias, start=self.start, endExclusive=self.end,
                    exportedAt=int(datetime.now(timezone.utc).timestamp()),
                    coverage="unverified",
                    messages=sorted(self.rows.values(), key=lambda r: (r["sentAt"], r["id"])))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("platform", choices=["qq", "wechat"])
    for name in ("account", "group", "alias", "start", "end"):
        p.add_argument("--" + name, required=True)
    source = p.add_mutually_exclusive_group(required=True)
    source.add_argument("--snapshot", type=Path)
    source.add_argument("--chatlab", type=Path)
    source.add_argument("--port", type=int)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--watch", action="store_true", help="Follow one append-only Notice Hub WeChat store until --end")
    a = p.parse_args()
    if a.watch and (not a.snapshot or a.platform != "wechat"):
        p.error("--watch requires wechat --snapshot")
    batch = Batch(a.platform, a.account, a.group, epoch(a.start), epoch(a.end))
    if a.watch:
        batch.refresh_wechat(a.snapshot)
    elif a.chatlab:
        batch.chatlab(a.chatlab)
    elif a.snapshot:
        batch.snapshot(a.snapshot)
    else:
        print("scanned", batch.fetch(a.port))
    data = batch.package(a.alias)
    with a.out.open("x", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print("exported", len(batch.rows), "coverage unverified")

    while a.watch and time.time() < batch.end:
        time.sleep(min(5, max(0, batch.end-time.time())))
        if batch.refresh_wechat(a.snapshot):
            tmp = a.out.with_suffix(a.out.suffix + ".part")
            with tmp.open("x", encoding="utf-8") as f:
                json.dump(batch.package(a.alias), f, ensure_ascii=False, indent=2)
            tmp.replace(a.out)
            print("exported", len(batch.rows), flush=True)
