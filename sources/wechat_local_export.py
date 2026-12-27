"""Read one authorized WeChat group from the local WeChat 4.x database.

This is a read-only PoC.  It reuses the SQLCipher v4 page decryption, live-file
reading and process-memory key discovery already present in Notice Hub 011bd9c
(``tools/notice-hub/noticehub/receivers/wechat_receiver.py``), and adds the
parts Notice Hub's running receiver does not provide for a historical export:

* each message shard may have its own key (a single key cannot decrypt all
  shards or ``contact.db``);
* message content may be zstd-compressed;
* a requested [start, end) window can be exported without waiting for new mail;
* text, images, files, group announcements, quoted replies and system events
  are normalised into one JSON shape;
* a persistent state file lets a second run/process emit only new (or changed)
  messages.

Nothing under the WeChat data directory is ever opened for writing.  The
decrypted copies are only held in memory and in Notice Hub's short-lived temp
files, which are deleted by its ``_temp_db`` context manager.

Notice Hub is PolyForm Noncommercial 1.0.0 (plus MIT for its historical
upstream); this file imports it rather than copying its source.  See
``docs/30-微信本地历史消息只读PoC.md`` for the license and verification notes.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import logging
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Optional

try:
    import zstandard
except ImportError:  # pragma: no cover - exercised only on a broken env
    zstandard = None  # type: ignore[assignment]

_ROOT = Path(__file__).resolve().parents[2]
_NH_ROOT = _ROOT / "tools" / "notice-hub"
if str(_NH_ROOT) not in sys.path:
    sys.path.insert(0, str(_NH_ROOT))

from noticehub.receivers import wechat_receiver as wr  # noqa: E402


TZ = timezone(timedelta(hours=8))
SNAPSHOT_SCHEMA = "csu.wechat.local.snapshot.v1"
STATE_SCHEMA = "csu.wechat.local.state.v1"
DEFAULT_DAYS = 30
DEFAULT_WATCH_INTERVAL = 10
MAX_CONTENT_BYTES = 16 * 1024 * 1024
ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"

_BASE_TYPES = {
    1: ("text", ""),
    3: ("image", "[图片]"),
    34: ("voice", "[语音]"),
    43: ("video", "[视频]"),
    47: ("emoji", "[表情]"),
    48: ("location", "[位置]"),
    10000: ("system", "系统消息"),
}


class WechatLocalError(RuntimeError):
    """A user-facing error; callers print the message instead of a traceback."""


class WechatStorageError(WechatLocalError):
    pass


class GroupSelectionError(WechatLocalError):
    pass


# ---------------------------------------------------------------------------
# Time / JSON helpers
# ---------------------------------------------------------------------------


def epoch_to_iso(value: int) -> str:
    return datetime.fromtimestamp(int(value), TZ).isoformat(timespec="seconds")


def parse_epoch(value: str) -> int:
    """Accept Unix seconds or ISO-8601; naive ISO values mean Beijing time."""
    text = str(value).strip()
    if re.fullmatch(r"-?\d+", text):
        return int(text)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as error:
        raise ValueError(f"无法解析时间：{value!r}（需 ISO-8601 或 Unix 秒）") from error
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=TZ)
    return int(parsed.timestamp())


def resolve_range(
    *,
    days: Optional[int],
    start: Optional[str],
    end: Optional[str],
    all_history: bool,
    now: int,
) -> tuple[int, int, bool]:
    """Return (start, end_exclusive, end_was_explicit)."""
    if all_history and (days is not None or start is not None):
        raise ValueError("--all 不能与 --days / --start 同时使用")
    if days is not None and start is not None:
        raise ValueError("--days 不能与 --start 同时使用")
    if days is not None and days <= 0:
        raise ValueError("--days 必须是正整数")
    end_epoch = parse_epoch(end) if end is not None else now + 1
    if all_history:
        start_epoch = 0
    elif start is not None:
        start_epoch = parse_epoch(start)
    else:
        span = DEFAULT_DAYS if days is None else days
        start_epoch = (end_epoch if end is not None else now + 1) - span * 86400
    if start_epoch < 0:
        start_epoch = 0
    if start_epoch >= end_epoch:
        raise ValueError("时间范围为空：start 必须早于 end")
    return start_epoch, end_epoch, end is not None


def _json_bytes(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _write_json_atomic(path: Path, value: Any) -> None:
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


def _read_json(path: Path, *, what: str) -> Any:
    try:
        with path.open("r", encoding="utf-8-sig") as handle:
            return json.load(handle)
    except FileNotFoundError:
        raise
    except (OSError, ValueError) as error:
        raise WechatLocalError(f"{what}读不出来：{path}（{error}）") from error


# ---------------------------------------------------------------------------
# Content decoding and XML helpers
# ---------------------------------------------------------------------------


def _zstd_decompress(data: bytes) -> bytes:
    if zstandard is None:
        raise WechatLocalError("缺少 zstandard 依赖，不能解压微信消息内容")
    stream = zstandard.ZstdDecompressor().stream_reader(io.BytesIO(data))
    try:
        output = stream.read(MAX_CONTENT_BYTES + 1)
    finally:
        stream.close()
    if len(output) > MAX_CONTENT_BYTES:
        raise WechatLocalError("单条消息解压后过大，已停止读取")
    return output


def decode_content(raw: Any) -> str:
    """Turn message_content (TEXT/BLOB, optionally zstd) into text."""
    if raw is None:
        return ""
    if isinstance(raw, str):
        text = raw
    else:
        blob = bytes(raw)
        if blob.startswith(ZSTD_MAGIC):
            blob = _zstd_decompress(blob)
        text = blob.decode("utf-8", "replace")
    return text.replace("\x00", "")


def _strip_prefix(text: str, prefixes: Iterable[str]) -> str:
    """Remove WeChat's ``sender_wxid:\\n`` envelope from a message body."""
    for prefix in prefixes:
        if not prefix:
            continue
        for separator in (":\n", ":\r\n"):
            marker = prefix + separator
            if text.startswith(marker):
                return text[len(marker):]
    # ``Name2Id`` can be absent/incomplete; the envelope is still unambiguous.
    match = re.match(r"^(?:wxid_[A-Za-z0-9_-]+|\d+@chatroom):\r?\n", text)
    if match:
        return text[match.end():]
    return text


def _xml_root(text: str) -> Optional[ET.Element]:
    stripped = text.strip()
    if not stripped:
        return None
    starts = [i for i in (stripped.find("<?xml"), stripped.find("<")) if i >= 0]
    if not starts:
        return None
    candidate = stripped[min(starts):]
    try:
        return ET.fromstring(candidate)
    except ET.ParseError:
        return None


def _flat_text(value: Any) -> str:
    if value is None:
        return ""
    return re.sub(r"\s+", " ", str(value)).strip()


def _clean_cdata(value: Optional[str]) -> str:
    return (value or "").replace("\r\n", "\n").replace("\r", "\n").strip()


def _int_or_none(value: Any) -> Optional[int]:
    if value is None or value == "":
        return None
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _xml_visible_text(root: ET.Element) -> str:
    parts = [piece.strip() for piece in root.itertext() if piece and piece.strip()]
    return " ".join(parts)


def render_system_text(body: str) -> tuple[str, dict[str, Any]]:
    """Render a WeChat ``sysmsg`` template into a readable sentence.

    Returns (text, metadata).  Metadata is only used for optional fields such as
    ``event``; it never contains raw XML.
    """
    text = body.strip()
    root = _xml_root(text)
    if root is None:
        return text, {}
    if root.tag != "sysmsg":
        visible = _xml_visible_text(root)
        return visible or text, {}

    kind = root.attrib.get("type", "")
    if kind == "revokemsg":
        node = root.find("revokemsg")
        if node is not None:
            content = _clean_cdata(node.findtext("content"))
            if content:
                return content, {"event": "recall"}
        return "有人撤回了一条消息", {"event": "recall"}

    content_template = root.find("./sysmsgtemplate/content_template")
    if content_template is not None:
        template = content_template.findtext("template")
        if template is not None:
            replacements: dict[str, str] = {}
            link_list = content_template.find("link_list")
            for link in link_list.findall("link") if link_list is not None else []:
                name = link.attrib.get("name", "")
                if not name:
                    continue
                members = link.findall("./memberlist/member")
                if members:
                    names = [
                        _clean_cdata(member.findtext("nickname"))
                        or _clean_cdata(member.findtext("username"))
                        for member in members
                    ]
                    names = [item for item in names if item]
                    separator = link.findtext("separator") or "、"
                    replacements[name] = separator.join(names)
                else:
                    plain = link.findtext("plain")
                    if plain is not None:
                        replacements[name] = _clean_cdata(plain)
            rendered = template
            for name, value in replacements.items():
                rendered = rendered.replace("$" + name + "$", value)
            rendered = _flat_text(rendered)
            if rendered:
                return rendered, {}

    # Unknown template/type: keep the human-readable leaf text, never raw tags.
    visible = _xml_visible_text(root)
    return _flat_text(visible) or "系统消息", {}


def _summarize_quoted(refer_type: Any, raw: Any) -> tuple[str, str]:
    """Return (message_type, readable text) for a quoted message payload."""
    text = decode_content(raw)
    stripped = text.strip()
    refer_base = _int_or_none(refer_type)
    if stripped.startswith("<"):
        root = _xml_root(stripped)
        if root is not None:
            if root.tag == "sysmsg":
                rendered, _meta = render_system_text(stripped)
                return "system", rendered
            appmsg = root.find(".//appmsg")
            if appmsg is not None:
                app_type = _int_or_none(appmsg.findtext("type"))
                if app_type == 87:
                    return "announcement", _announcement_text(appmsg)
                if app_type == 6:
                    return "file", appmsg.findtext("title") or "[文件]"
                if app_type == 19:
                    return "forward", appmsg.findtext("title") or "[合并转发]"
                if app_type == 57:
                    return "text", appmsg.findtext("title") or ""
            img = root.find(".//img")
            if img is not None:
                return "image", "[图片]"
            return "other", _xml_visible_text(root)
    if refer_base == 1:
        return "text", _flat_text(_strip_prefix(text, ("",)))
    if refer_base == 3:
        return "image", "[图片]"
    if refer_base == 10000:
        return "system", _flat_text(stripped)
    if stripped:
        return "other", _flat_text(stripped)
    return "other", ""


def _announcement_text(appmsg: ET.Element) -> str:
    text = _clean_cdata(appmsg.findtext("textannouncement"))
    if text:
        return text
    announcement = appmsg.findtext("announcement") or ""
    if announcement:
        try:
            note = ET.fromstring(announcement.strip())
            descriptions = []
            for item in note.findall(".//dataitem"):
                if item.attrib.get("datatype") == "1":
                    value = _clean_cdata(item.findtext("datadesc"))
                    if value:
                        descriptions.append(value)
            if descriptions:
                return "\n".join(descriptions)
            plain = _clean_cdata(note.findtext("textannouncement"))
            if plain:
                return plain
        except ET.ParseError:
            pass
    return _clean_cdata(appmsg.findtext("title")) or "[群公告]"


def _parse_img_attachment(body: str) -> dict[str, Any]:
    root = _xml_root(body)
    if root is None:
        return {"type": "image"}
    img = root.find(".//img")
    if img is None:
        return {"type": "image"}
    attrs = img.attrib
    item: dict[str, Any] = {
        "type": "image",
        "md5": attrs.get("md5") or None,
        "size": _int_or_none(attrs.get("length")),
        "width": _int_or_none(attrs.get("cdnthumbwidth")),
        "height": _int_or_none(attrs.get("cdnthumbheight")),
    }
    if attrs.get("hdlength"):
        item["hd_size"] = _int_or_none(attrs.get("hdlength"))
    return {key: value for key, value in item.items() if value is not None}


def _parse_forward_record(recorditem: Optional[str]) -> list[dict[str, Any]]:
    """Best-effort expansion of a type-19 appmsg.  Not exercised on real data."""
    if not recorditem:
        return []
    raw = recorditem.strip()
    if raw.startswith("&lt;"):
        import html

        raw = html.unescape(raw)
    children: list[dict[str, Any]] = []
    root = _xml_root(raw)
    if root is not None:
        for item in root.findall(".//dataitem"):
            fields = {child.tag: _clean_cdata(child.text) for child in item if child.tag}
            title = fields.get("datatitle") or fields.get("title") or ""
            desc = fields.get("datadesc") or fields.get("description") or fields.get("content") or ""
            if not (title or desc):
                continue
            child: dict[str, Any] = {
                "sender_name": fields.get("dataname") or fields.get("nickname") or "",
                "content": desc or title,
            }
            stamp = _int_or_none(fields.get("datatime") or fields.get("timestamp"))
            if stamp is not None:
                child["timestamp"] = epoch_to_iso(stamp)
            if fields.get("datatype"):
                child["message_type"] = "other"
            children.append(child)
        if children:
            return children

    # HTML records carry the fields on data-* attributes.  Keep only simple
    # text; never execute or render HTML.
    for block in re.findall(r"(?is)<div[^>]+data-(?:title|desc)=[^>]+>", raw):
        attrs = dict(re.findall(r'(data-[a-z-]+)="([^"]*)"', block))
        title = attrs.get("data-title") or ""
        desc = attrs.get("data-desc") or ""
        if title or desc:
            import html

            children.append({
                "sender_name": html.unescape(attrs.get("data-nickname", "")),
                "content": html.unescape(desc or title),
            })
    return children


class AttachmentLocator:
    """Find already-downloaded image/file paths for a group.

    It only lists local files; it never downloads or decrypts attachments.  A
    V2 ``.dat`` is ciphertext, so its path is recorded with ``encrypted: true``.
    """

    def __init__(self, storage: Path, group_id: str):
        self.storage = storage
        self.group_id = group_id
        self.account_root = storage.parent
        self.group_hash = wr._md5_suffix(group_id)  # noqa: SLF001 - stable public layout
        self.attach_root = self.account_root / "msg" / "attach" / self.group_hash
        self.file_root = self.account_root / "msg" / "file"
        self._image_files: Optional[list[tuple[Path, int]]] = None
        self._dat_index: Optional[dict[str, Path]] = None
        self._files: Optional[dict[str, list[Path]]] = None

    def _images(self) -> list[tuple[Path, int]]:
        if self._image_files is None:
            found: list[tuple[Path, int]] = []
            if self.attach_root.is_dir():
                for path in self.attach_root.rglob("*.dat"):
                    if not path.is_file() or path.name.endswith("_t.dat"):
                        continue
                    try:
                        found.append((path, path.stat().st_size))
                    except OSError:
                        continue
            self._image_files = found
        return self._image_files

    def _file_index(self) -> dict[str, list[Path]]:
        if self._files is None:
            index: dict[str, list[Path]] = {}
            if self.file_root.is_dir():
                for path in self.file_root.rglob("*"):
                    if path.is_file():
                        index.setdefault(path.name, []).append(path)
            self._files = index
        return self._files

    def _dat_files(self) -> dict[str, Path]:
        if self._dat_index is None:
            index: dict[str, Path] = {}
            if self.attach_root.is_dir():
                for path in self.attach_root.rglob("*.dat"):
                    if path.is_file():
                        index[path.name] = path
            self._dat_index = index
        return self._dat_index

    def paths_for_stem(self, stem: str) -> tuple[Optional[Path], Optional[Path]]:
        """Return (full, thumbnail) for the resource stem from message_resource.db."""
        if not stem or not re.fullmatch(r"[0-9A-Fa-f]{32}", stem):
            return None, None
        index = self._dat_files()
        full = index.get(stem + ".dat")
        thumbnail = index.get(stem + "_t.dat")
        return full, thumbnail

    def image(self, size: Optional[int], md5: Optional[str]) -> Optional[Path]:
        if not size:
            return None
        # WeChat 4.x V2 dat = 31-byte envelope + original length.
        candidates = [path for path, actual in self._images() if actual == size or actual == size + 31]
        if md5:
            by_name = [path for path in candidates if md5 in path.name]
            if by_name:
                candidates = by_name
        if len(candidates) == 1:
            return candidates[0]
        if candidates:
            return sorted(candidates, key=lambda item: item.stat().st_mtime_ns)[-1]
        return None

    def file(self, name: str, size: Optional[int]) -> Optional[Path]:
        if not name or Path(name).name != name:
            return None
        candidates = self._file_index().get(name, [])
        if size is not None:
            exact = [path for path in candidates if path.stat().st_size == size]
            if exact:
                candidates = exact
        if len(candidates) == 1:
            return candidates[0]
        if candidates:
            return sorted(candidates, key=lambda item: item.stat().st_mtime_ns)[-1]
        return None


def interpret_message(
    *,
    local_type: int,
    body: str,
    group_id: str,
    sender_name: str,
    sender_id: str,
    contacts: Mapping[str, Mapping[str, str]],
    attachments: Optional[AttachmentLocator] = None,
) -> dict[str, Any]:
    """Normalise one message body into type/content/attachments fields."""
    base = int(local_type) & 0xFFFFFFFF
    result: dict[str, Any] = {
        "message_type": "other",
        "content": "",
        "attachments": [],
        "forwarded_messages": [],
        "quoted_message": None,
    }

    if base == 1:
        result["message_type"] = "text"
        result["content"] = body.strip()
        return result

    if base == 3:
        item = _parse_img_attachment(body)
        if attachments is not None:
            path = attachments.image(item.get("size"), item.get("md5"))
            if path is not None:
                item["local_path"] = str(path)
                item["encrypted"] = True
                item["available"] = True
        result["message_type"] = "image"
        result["content"] = "[图片]"
        result["attachments"] = [item]
        return result

    if base == 10000:
        text, metadata = render_system_text(body)
        result["message_type"] = "system"
        result["content"] = text
        if metadata.get("event"):
            result["event"] = metadata["event"]
        return result

    if base == 49:
        root = _xml_root(body)
        appmsg = root.find(".//appmsg") if root is not None else None
        if appmsg is not None:
            app_type = _int_or_none(appmsg.findtext("type"))
            title = _flat_text(appmsg.findtext("title"))
            if app_type == 87:
                result["message_type"] = "announcement"
                result["content"] = _announcement_text(appmsg)
                return result
            if app_type == 6:
                appattach = appmsg.find("appattach")
                size = _int_or_none(appattach.findtext("totallen") if appattach is not None else None)
                ext = _flat_text(appattach.findtext("fileext") if appattach is not None else None)
                item: dict[str, Any] = {
                    "type": "file",
                    "name": title or "未命名文件",
                    "size": size,
                    "extension": ext or Path(title).suffix.lstrip("."),
                }
                if attachments is not None:
                    local = attachments.file(item["name"], size)
                    if local is not None:
                        item["local_path"] = str(local)
                        item["available"] = True
                result["message_type"] = "file"
                result["content"] = f"[文件] {item['name']}"
                result["attachments"] = [{k: v for k, v in item.items() if v is not None}]
                return result
            if app_type == 57:
                refer = appmsg.find("refermsg")
                reply = title or "[引用消息]"
                result["message_type"] = "text"
                result["content"] = reply
                if refer is not None:
                    q_type = _int_or_none(refer.findtext("type"))
                    q_raw = refer.findtext("content") or ""
                    q_kind, q_text = _summarize_quoted(q_type, q_raw)
                    q_svr = refer.findtext("svrid")
                    q_time = _int_or_none(refer.findtext("createtime"))
                    q_sender = refer.findtext("chatusr") or refer.findtext("fromusr") or ""
                    q_name = refer.findtext("displayname") or ""
                    quoted: dict[str, Any] = {
                        "message_id": f"wechat:{group_id}:{q_svr}" if q_svr else None,
                        "sender_id": q_sender,
                        "sender_name": q_name or (contacts.get(q_sender, {}) or {}).get("display_name", q_sender),
                        "timestamp": epoch_to_iso(q_time) if q_time else None,
                        "message_type": q_kind,
                        "content": q_text,
                    }
                    result["quoted_message"] = {k: v for k, v in quoted.items() if v is not None}
                return result
            if app_type == 19:
                recorditem = appmsg.findtext("recorditem")
                expanded = _parse_forward_record(recorditem)
                result["message_type"] = "forward"
                result["content"] = f"[合并转发] {title or '聊天记录'}"
                result["forwarded_messages"] = expanded
                return result
            if app_type == 62:
                rendered = title
                if rendered:
                    rendered = re.sub(
                        r"\$\{([^}]+)\}",
                        lambda m: (contacts.get(m.group(1), {}) or {}).get("display_name", m.group(1)),
                        rendered,
                    )
                result["message_type"] = "system"
                result["content"] = rendered or "拍了拍"
                return result
            if app_type == 5:
                url = _flat_text(appmsg.findtext("url"))
                result["message_type"] = "link"
                result["content"] = "\n".join(part for part in (title, url) if part) or "[链接]"
                return result
            result["message_type"] = "other"
            result["content"] = title or "[应用消息]"
            return result
        result["message_type"] = "other"
        result["content"] = "[应用消息]"
        return result

    if base in _BASE_TYPES:
        message_type, placeholder = _BASE_TYPES[base]
        result["message_type"] = message_type
        result["content"] = placeholder
        return result

    label = f"[未解析消息类型 {base}]"
    stripped = body.strip()
    result["message_type"] = "other"
    result["content"] = stripped if stripped and "<" not in stripped[:1] else label
    return result


def _message_fingerprint(message: Mapping[str, Any]) -> str:
    """Hash the stable, user-visible content that would matter to analysis.

    Display names, local ids, shard names and attachment paths are deliberately
    excluded.  Moving ``--media-dir`` or downloading a thumbnail must not make
    an otherwise unchanged message look edited.
    """
    attachment_keys = ("type", "name", "md5", "size", "width", "height", "hd_size", "extension", "resource_stem")
    view = {
        "message_id": message.get("message_id"),
        "timestamp": message.get("timestamp"),
        "sender_id": message.get("sender_id"),
        "message_type": message.get("message_type"),
        "content": message.get("content"),
        "event": message.get("event"),
        "quoted_message": message.get("quoted_message"),
        "forwarded_messages": message.get("forwarded_messages") or [],
        "attachments": [
            {key: item.get(key) for key in attachment_keys if item.get(key) is not None}
            for item in (message.get("attachments") or [])
            if isinstance(item, Mapping)
        ],
    }
    return hashlib.sha256(_json_bytes(view).encode("utf-8")).hexdigest()


def resource_stem_from_packed_info(packed_info: Any) -> Optional[str]:
    """Extract the local image-resource stem from MessageResourceInfo.packed_info.

    On WeChat 4.2.1.57 the BLOB is protobuf ``12 22 0a 20`` followed by a
    32-character lower-case hex stem.  Unknown layouts simply return None.
    """
    if packed_info is None:
        return None
    if isinstance(packed_info, str):
        blob = packed_info.encode("latin-1", "ignore")
    else:
        blob = bytes(packed_info)
    if len(blob) >= 36 and blob[:4] == b"\x12\x22\x0a\x20":
        candidate = blob[4:36].decode("ascii", "ignore").lower()
        if re.fullmatch(r"[0-9a-f]{32}", candidate):
            return candidate
    match = re.search(rb"(?<![0-9a-fA-F])([0-9a-fA-F]{32})(?![0-9a-fA-F])", blob)
    return match.group(1).decode("ascii").lower() if match else None


def _enrich_media(
    messages: list[dict[str, Any]],
    *,
    storage: Path,
    group_id: str,
    media_dir: Path,
    ffmpeg: Optional[str],
    logger: logging.Logger,
) -> None:
    """Decrypt target-group images into a caller-owned private directory.

    Failures are recorded per attachment and never abort the message export.
    Paths already in the JSON remain encrypted references; decoded copies are
    additive fields for later OCR.
    """
    try:
        import wechat_media as media  # direct CLI: sources is on sys.path
    except ModuleNotFoundError:  # imported through the CSU plugin as sources.*
        from sources import wechat_media as media

    attachments: list[dict[str, Any]] = []
    for message in messages:
        if message.get("message_type") != "image":
            continue
        for attachment in message.get("attachments") or []:
            if attachment.get("type") == "image" and (
                attachment.get("local_path") or attachment.get("thumbnail_path")
            ):
                attachments.append(attachment)
    if not attachments:
        return
    account_root = storage.parent
    sample_path: Optional[Path] = None
    for attachment in attachments:
        for key in ("local_path", "thumbnail_path"):
            candidate = attachment.get(key)
            if candidate:
                try:
                    data = Path(candidate).read_bytes()
                    media.parse_v2(data)
                except (OSError, ValueError):
                    continue
                sample_path = Path(candidate)
                break
        if sample_path is not None:
            break
    if sample_path is None:
        logger.warning("未找到可用的 V2 图片样本，跳过图片解密。")
        return
    try:
        key_info = media.find_key(sample_path.read_bytes(), account_root)
    except Exception as exc:  # noqa: BLE001 - optional media enrichment
        logger.warning("推导图片密钥失败，跳过图片解密：%s", exc)
        return
    if key_info is None:
        logger.warning("未能从本机微信配置推导图片密钥，跳过图片解密。")
        return
    aes_key, xor_key, _code, _wxid = key_info
    ffmpeg_path = media.find_ffmpeg(ffmpeg)
    group_dir = media_dir / hashlib.md5(group_id.encode("utf-8")).hexdigest()
    group_dir.mkdir(parents=True, exist_ok=True)
    logger.info(
        "开始解密图片附件：%d 张，输出到 %s，ffmpeg=%s",
        len(attachments), group_dir, ffmpeg_path or "未找到",
    )
    for index, attachment in enumerate(attachments, 1):
        stem = attachment.get("resource_stem") or attachment.get("md5") or f"image-{index}"
        safe_stem = re.sub(r"[^0-9A-Za-z_-]", "", str(stem))[:64] or f"image-{index}"
        thumb_saved: Optional[dict[str, Any]] = None
        full_saved: Optional[dict[str, Any]] = None
        thumb_path = attachment.get("thumbnail_path")
        if thumb_path:
            raw = Path(thumb_path)
            if raw.is_file():
                try:
                    result = media.decode_image_file(
                        raw, aes_key=aes_key, xor_key=xor_key,
                        destination_stem=group_dir / f"{safe_stem}_thumb",
                    )
                except Exception as exc:  # noqa: BLE001 - keep the message export
                    result = {"ok": False, "error": f"解码异常：{exc}"}
                if result.get("ok"):
                    thumb_saved = result
                    attachment["thumbnail_decoded_path"] = result["path"]
                    if result.get("width") and result.get("height"):
                        attachment["thumbnail_decoded_width"] = result["width"]
                        attachment["thumbnail_decoded_height"] = result["height"]
                else:
                    attachment["thumbnail_decode_error"] = result.get("error", "未知错误")
        full_path = attachment.get("local_path")
        if full_path:
            raw = Path(full_path)
            if raw.is_file():
                try:
                    result = media.decode_image_file(
                        raw, aes_key=aes_key, xor_key=xor_key,
                        destination_stem=group_dir / safe_stem, ffmpeg=ffmpeg_path,
                    )
                except Exception as exc:  # noqa: BLE001 - keep the message export
                    result = {"ok": False, "error": f"解码异常：{exc}"}
                if result.get("ok"):
                    full_saved = result
                    attachment["decoded_path"] = result["path"]
                    attachment["decoded_from"] = "full"
                    attachment["decoded_format"] = result.get("format")
                    attachment["decoded_size"] = result.get("size")
                    if result.get("width") and result.get("height"):
                        attachment["decoded_width"] = result["width"]
                        attachment["decoded_height"] = result["height"]
                else:
                    attachment["full_decode_error"] = result.get("error", "未知错误")
                    if result.get("needs_transcode"):
                        attachment["needs_transcode"] = True
                    if result.get("plain_path"):
                        attachment["full_plain_path"] = result["plain_path"]
        if full_saved is None and thumb_saved is not None:
            attachment["decoded_path"] = thumb_saved["path"]
            attachment["decoded_from"] = "thumbnail"
            attachment["decoded_format"] = thumb_saved.get("format")
            attachment["decoded_size"] = thumb_saved.get("size")
            if thumb_saved.get("width") and thumb_saved.get("height"):
                attachment["decoded_width"] = thumb_saved["width"]
                attachment["decoded_height"] = thumb_saved["height"]
        full_label = "已解码" if full_saved else ("无" if not full_path else "失败")
        thumb_label = "已解码" if thumb_saved else ("无" if not thumb_path else "失败")
        logger.info(
            "图片 %d/%d：资源=%s，完整图=%s，缩略图=%s",
            index, len(attachments), safe_stem, full_label, thumb_label,
        )
    for message in messages:
        if message.get("message_type") == "image":
            message["content_hash"] = _message_fingerprint(message)


# ---------------------------------------------------------------------------
# WeChat local database source
# ---------------------------------------------------------------------------


class WechatLocalSource:
    """Read-only access to one machine's WeChat 4.x data directory."""

    def __init__(
        self,
        storage_dir: Optional[str | Path] = None,
        *,
        key_resolver: Optional[Callable[[Path], Optional[bytes]]] = None,
        decryptor: Optional[Callable[[Path, bytes], bytes]] = None,
        logger: Optional[logging.Logger] = None,
        media_dir: Optional[str | Path] = None,
        ffmpeg: Optional[str] = None,
    ) -> None:
        self.logger = logger or logging.getLogger("csu.wechat_local")
        if storage_dir is not None:
            located = wr.locate_storage(str(storage_dir))
        else:
            located = wr.locate_storage()
        if located is None:
            hint = wr.storage_unavailable_hint() if storage_dir is None else str(storage_dir)
            raise WechatStorageError(
                "未找到微信本地数据库目录，请确认微信已登录并运行；"
                "也可用 --storage-dir 指向 …\\db_storage。\n" + hint
            )
        self.storage = Path(located)
        self._keys: dict[str, bytes] = {}
        self._key_resolver = key_resolver or self._resolve_key_default
        self._decryptor = decryptor or self._decrypt_default
        self._contacts: Optional[dict[str, dict[str, str]]] = None
        self._group_names: Optional[dict[str, str]] = None
        self._locator: Optional[AttachmentLocator] = None
        self._activity_cache: Optional[tuple[dict[str, tuple[int, int, int]], dict[str, int]]] = None
        self.media_dir = Path(media_dir) if media_dir else None
        self.ffmpeg = ffmpeg

    def _resolve_key_default(self, path: Path) -> Optional[bytes]:
        return wr.resolve_key(self.storage, None, self.logger, target_db=path)

    @staticmethod
    def _decrypt_default(path: Path, key: bytes) -> bytes:
        return wr.decrypt_database(path, None, key)

    def _key_for(self, path: Path) -> bytes:
        key = self._keys.get(str(path))
        if key is not None:
            return key
        try:
            key = self._key_resolver(path)
        except Exception as exc:  # noqa: BLE001 - normalise actionable errors
            raise WechatLocalError(
                f"无法取得 {path.name} 的解密密钥：{exc}。"
                "请确认微信 4.x 已登录且没有被退出；密钥仅在微信运行时可从进程内存读取。"
            ) from exc
        if not key:
            raise WechatLocalError(
                f"无法取得 {path.name} 的解密密钥。"
                "请确认微信 4.x 已登录且没有被退出，并保持运行后重试。"
            )
        self._keys[str(path)] = bytes(key)
        return bytes(key)

    def _contact_path(self) -> Path:
        return self.storage / "contact" / "contact.db"

    def _load_contacts(self) -> tuple[dict[str, str], dict[str, dict[str, str]]]:
        if self._contacts is not None and self._group_names is not None:
            return self._group_names, self._contacts
        path = self._contact_path()
        if not path.is_file():
            raise WechatStorageError(f"未找到微信联系人数据库：{path}")
        key = self._key_for(path)
        blob = self._decryptor(path, key)
        groups: dict[str, str] = {}
        contacts: dict[str, dict[str, str]] = {}
        try:
            with wr._temp_db(blob) as connection:  # noqa: SLF001
                cols = {
                    str(row[1].decode() if isinstance(row[1], bytes) else row[1])
                    for row in connection.execute("PRAGMA table_info(contact)")
                }
                if not {"username", "nick_name"} <= cols:
                    raise WechatLocalError("contact.db 的结构不符合预期，可能微信版本尚未适配")
                select = ["username", "nick_name"]
                if "remark" in cols:
                    select.append("remark")
                rows = connection.execute("SELECT " + ",".join(select) + " FROM contact").fetchall()
        except WechatLocalError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise WechatLocalError(f"读取微信联系人数据库失败：{exc}") from exc
        for row in rows:
            username = wr._as_text(row[0]).strip()
            nick = _flat_text(wr._as_text(row[1]))
            remark = _flat_text(wr._as_text(row[2])) if len(row) > 2 else ""
            if not username:
                continue
            display = remark or nick
            contacts[username] = {"nick_name": nick, "remark": remark, "display_name": display}
            if username.endswith("@chatroom") and nick:
                groups[username] = nick
        self._group_names = groups
        self._contacts = contacts
        return groups, contacts

    def list_groups(self) -> list[dict[str, str]]:
        groups, _contacts = self._load_contacts()
        return [{"id": group_id, "name": name} for group_id, name in sorted(groups.items(), key=lambda item: item[1])]

    def group_activity(self) -> dict[str, int]:
        """Best-effort latest message epoch per group, read from ``Msg_<md5>`` tables.

        QQ's overview gets this from OneBot's recent-contact list.  WeChat has no
        single session timestamp table in the inspected 4.2.1.57 schema, so this
        decrypts each message shard once, maps ``Msg_<md5(group_id)>`` tables back
        to contacts, and takes ``MAX(create_time)``.  Only timestamps are
        returned; message bodies are not read or retained here.
        """
        groups, _contacts = self._load_contacts()
        signature = self._signature()
        if self._activity_cache is not None and self._activity_cache[0] == signature:
            return dict(self._activity_cache[1])
        mapping = {wr.message_table_name(group_id): group_id for group_id in groups}
        latest: dict[str, int] = {}
        for db_path in wr._message_dbs(self.storage):
            try:
                key = self._key_for(db_path)
                blob = self._decrypt_default(db_path, key)
            except Exception as exc:  # noqa: BLE001 - activity is best-effort
                self.logger.warning("读取群活跃时间时无法解密 %s：%s", db_path.name, exc)
                continue
            try:
                with wr._temp_db(blob) as connection:
                    rows = connection.execute(
                        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'Msg_%'"
                    ).fetchall()
                    for row in rows:
                        raw_name = row[0]
                        name = raw_name.decode("utf-8", "replace") if isinstance(raw_name, bytes) else str(raw_name)
                        group_id = mapping.get(name)
                        if not group_id:
                            continue
                        try:
                            result = connection.execute(
                                f'SELECT MAX(create_time) FROM "{name}"'
                            ).fetchone()
                            value = int(result[0] or 0) if result else 0
                        except Exception:
                            continue
                        if value > latest.get(group_id, 0):
                            latest[group_id] = value
            except Exception as exc:  # noqa: BLE001 - keep partial activity
                self.logger.warning("读取群活跃时间失败：%s", exc)
        self._activity_cache = (signature, latest)
        return dict(latest)

    def select_group(self, group_ref: str) -> tuple[str, str]:
        groups, _contacts = self._load_contacts()
        ref = str(group_ref or "").strip()
        if ref in groups:
            return ref, groups[ref]
        matches = [group_id for group_id, name in groups.items() if name == ref]
        if len(matches) == 1:
            return matches[0], groups[matches[0]]
        if len(matches) > 1:
            raise GroupSelectionError(
                f"群名“{ref}”对应多个会话，请改用群标识：" + "、".join(matches)
            )
        suggestions = [f"{name} ({group_id})" for group_id, name in groups.items() if ref and ref in name]
        detail = "；名称相近的群：" + "、".join(suggestions[:8]) if suggestions else ""
        raise GroupSelectionError(f"没有找到名为“{ref}”的群。请用 --list-groups 核对准确名称或群标识{detail}")

    def _locator_for(self, group_id: str) -> AttachmentLocator:
        if self._locator is None or self._locator.group_id != group_id:
            self._locator = AttachmentLocator(self.storage, group_id)
        return self._locator

    def _load_image_resources(self, group_id: str) -> dict[tuple[int, int, str], dict[str, Any]]:
        """Read message_resource.db best-effort to map local_id -> image stems.

        This is an optional enrichment: if the database or its key is
        unavailable the exporter still writes the message and falls back to the
        size-based attachment lookup.
        """
        path = self.storage / "message" / "message_resource.db"
        if not path.is_file():
            return {}
        try:
            key = self._key_for(path)
            blob = self._decryptor(path, key)
            with wr._temp_db(blob) as connection:  # noqa: SLF001
                row = connection.execute(
                    "SELECT rowid FROM ChatName2Id WHERE user_name=?", (group_id,)
                ).fetchone()
                if row is None:
                    return {}
                chat_id = int(row[0])
                info_rows = connection.execute(
                    "SELECT message_local_id, message_create_time, message_svr_id, "
                    "message_id, message_local_type, packed_info "
                    "FROM MessageResourceInfo WHERE chat_id=?",
                    (chat_id,),
                ).fetchall()
                result: dict[tuple[int, int, str], dict[str, Any]] = {}
                for local_id, created, svrid, message_id, local_type, packed in info_rows:
                    if (int(local_type or 0) & 0xFFFFFFFF) != 3:
                        continue
                    stem = resource_stem_from_packed_info(packed)
                    if not stem:
                        continue
                    details = connection.execute(
                        "SELECT type, size, status FROM MessageResourceDetail WHERE message_id=?",
                        (message_id,),
                    ).fetchall()
                    full_size = 0
                    thumb_size = 0
                    for detail_type, size, _status in details:
                        kind = int(detail_type or 0)
                        if kind == 0x20001:
                            full_size = int(size or 0)
                        elif kind == 0x40001:
                            thumb_size = int(size or 0)
                    key_tuple = (
                        int(local_id or 0),
                        int(created or 0),
                        "" if svrid in (None, 0, "") else str(int(svrid)),
                    )
                    result[key_tuple] = {
                        "stem": stem,
                        "full_size": full_size,
                        "thumbnail_size": thumb_size,
                    }
                return result
        except Exception as exc:  # noqa: BLE001 - optional metadata enrichment
            self.logger.warning("读取 message_resource.db 失败，图片附件回退为大小匹配：%s", exc)
            return {}

    def _signature(self) -> dict[str, tuple[int, int, int]]:
        paths: list[Path] = []
        contact = self._contact_path()
        paths.extend([contact, Path(str(contact) + "-wal")])
        resource = self.storage / "message" / "message_resource.db"
        paths.extend([resource, Path(str(resource) + "-wal")])
        for db_path in wr._message_dbs(self.storage):  # noqa: SLF001
            paths.extend([db_path, Path(str(db_path) + "-wal")])
        signature: dict[str, tuple[int, int, int]] = {}
        for path in paths:
            try:
                stat = path.stat()
                signature[str(path)] = (stat.st_mtime_ns, stat.st_size, getattr(stat, "st_ino", 0))
            except OSError:
                signature[str(path)] = (0, 0, 0)
        return signature

    def source_signature(self) -> dict[str, tuple[int, int, int]]:
        """Small change detector for watch mode; never contains content."""
        return self._signature()

    def _read_shard(
        self,
        *,
        db_path: Path,
        blob: bytes,
        group_id: str,
        group_name: str,
        contacts: Mapping[str, Mapping[str, str]],
        image_resources: Mapping[tuple[int, int, str], Mapping[str, Any]],
        start: int,
        end: int,
    ) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        table = wr.message_table_name(group_id)
        selected: list[dict[str, Any]] = []
        info = {"shard": db_path.name, "has_group": False, "rows_in_range": 0, "integrity": "ok"}
        try:
            with wr._temp_db(blob) as connection:  # noqa: SLF001
                check = connection.execute("PRAGMA quick_check").fetchone()
                if not check or wr._as_text(check[0]).lower() != "ok":
                    raise WechatLocalError(f"{db_path.name} 解密后完整性校验失败：{check!r}")
                exists = connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
                ).fetchone()
                if not exists:
                    return selected, info
                info["has_group"] = True
                columns = {
                    wr._as_text(row[1])
                    for row in connection.execute(f'PRAGMA table_info("{table}")')
                }
                wanted = ["local_id", "server_id", "local_type", "real_sender_id", "create_time", "message_content"]
                available = [name for name in wanted if name in columns]
                if not {"local_id", "local_type", "create_time", "message_content"} <= set(available):
                    raise WechatLocalError(f"{table} 的字段结构不符合预期，可能微信版本尚未适配")
                try:
                    senders = wr._name2id(connection)
                except Exception:  # noqa: BLE001
                    senders = {}
                sql = (
                    "SELECT " + ", ".join(available) + f' FROM "{table}" '
                    "WHERE create_time >= ? AND create_time < ? ORDER BY create_time, local_id"
                )
                rows = connection.execute(sql, (start, end)).fetchall()
                info["rows_in_range"] = len(rows)
                locator = self._locator_for(group_id)
                for row in rows:
                    data = dict(zip(available, row))
                    record = self._build_message(
                        data=data,
                        shard=db_path.name,
                        group_id=group_id,
                        group_name=group_name,
                        senders=senders,
                        contacts=contacts,
                        locator=locator,
                        image_resources=image_resources,
                    )
                    selected.append(record)
        except WechatLocalError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise WechatLocalError(f"读取微信消息分片 {db_path.name} 失败：{exc}") from exc
        return selected, info

    def _build_message(
        self,
        *,
        data: Mapping[str, Any],
        shard: str,
        group_id: str,
        group_name: str,
        senders: Mapping[int, str],
        contacts: Mapping[str, Mapping[str, str]],
        locator: AttachmentLocator,
        image_resources: Mapping[tuple[int, int, str], Mapping[str, Any]],
    ) -> dict[str, Any]:
        local_id = int(data.get("local_id") or 0)
        server_id = data.get("server_id")
        real_sender_id = data.get("real_sender_id")
        local_type = int(data.get("local_type") or 0)
        created = int(data.get("create_time") or 0)
        sender_raw = ""
        if real_sender_id is not None:
            try:
                sender_raw = str(senders.get(int(real_sender_id)) or "")
            except (TypeError, ValueError):
                sender_raw = ""
        raw_body = decode_content(data.get("message_content"))
        body = _strip_prefix(raw_body, (sender_raw, group_id))
        interpreted = interpret_message(
            local_type=local_type,
            body=body,
            group_id=group_id,
            sender_name=(contacts.get(sender_raw, {}) or {}).get("display_name", sender_raw),
            sender_id=sender_raw,
            contacts=contacts,
            attachments=locator,
        )
        image_info = None
        if (local_type & 0xFFFFFFFF) == 3:
            resource_key = (
                local_id,
                created,
                "" if server_id in (None, 0, "") else str(int(server_id)),
            )
            image_info = image_resources.get(resource_key)
            if image_info and interpreted["attachments"]:
                attachment = interpreted["attachments"][0]
                attachment.pop("local_path", None)
                attachment.pop("available", None)
                attachment.pop("encrypted", None)
                attachment["resource_stem"] = image_info["stem"]
                full, thumbnail = locator.paths_for_stem(image_info["stem"])
                if full is not None:
                    attachment["local_path"] = str(full)
                    attachment["local_size"] = full.stat().st_size
                    attachment["full_available"] = True
                if thumbnail is not None:
                    attachment["thumbnail_path"] = str(thumbnail)
                    attachment["thumbnail_size"] = thumbnail.stat().st_size
                    attachment["thumbnail_available"] = True
                if full is not None or thumbnail is not None:
                    attachment["encrypted"] = True
                    attachment["available"] = True
        app_type = None
        if (local_type & 0xFFFFFFFF) == 49:
            match = re.search(r"<appmsg[^>]*>.*?<type>(\d+)</type>", body, re.S)
            if match:
                app_type = int(match.group(1))
        is_system = (local_type & 0xFFFFFFFF) == 10000 or app_type == 62
        if is_system:
            sender_id = "system"
            sender_name = "系统"
        else:
            sender_id = sender_raw or (str(real_sender_id) if real_sender_id is not None else "")
            profile = contacts.get(sender_raw, {}) or {}
            sender_name = profile.get("display_name") or sender_raw or "未知成员"

        identity_part = (
            str(int(server_id)) if server_id not in (None, "", 0)
            else f"{shard}:local-{local_id}"
        )
        message: dict[str, Any] = {
            "platform": "wechat",
            "conversation_id": group_id,
            "conversation_name": group_name,
            "message_id": f"wechat:{group_id}:{identity_part}",
            "sender_id": sender_id,
            "sender_name": sender_name,
            "timestamp": epoch_to_iso(created),
            "message_type": interpreted["message_type"],
            "content": interpreted["content"],
            "attachments": interpreted["attachments"],
            "forwarded_messages": interpreted["forwarded_messages"],
            "quoted_message": interpreted["quoted_message"],
            "source": "wechat_local_db",
            "raw_local_type": local_type,
            "local_id": local_id,
            "server_id": str(server_id) if server_id not in (None, "", 0) else None,
            "shard": shard,
        }
        if interpreted.get("event"):
            message["event"] = interpreted["event"]
        message["content_hash"] = _message_fingerprint(message)
        return message

    def scan_once(
        self,
        group_ref: str,
        start: int,
        end: int,
        *,
        attempts: int = 4,
    ) -> dict[str, Any]:
        """Decrypt current shards and return all target-group messages in [start,end)."""
        if start >= end:
            raise ValueError("时间范围为空：start 必须早于 end")
        group_id, group_name = self.select_group(group_ref)
        if not wr._message_dbs(self.storage):  # noqa: SLF001
            raise WechatStorageError("未找到微信消息数据库分片（message_*.db）")
        # Attachments may be downloaded while watch mode is running; rebuild the
        # small local-path index on every scan rather than freezing it at start.
        self._locator = None
        last_error: Optional[BaseException] = None
        for attempt in range(max(1, attempts)):
            before = self._signature()
            shard_infos: list[dict[str, Any]] = []
            records: list[dict[str, Any]] = []
            try:
                _groups, contacts = self._load_contacts()
                image_resources = self._load_image_resources(group_id)
                for db_path in wr._message_dbs(self.storage):  # noqa: SLF001
                    key = self._key_for(db_path)
                    blob = self._decryptor(db_path, key)
                    shard_records, info = self._read_shard(
                        db_path=db_path,
                        blob=blob,
                        group_id=group_id,
                        group_name=group_name,
                        contacts=contacts,
                        image_resources=image_resources,
                        start=start,
                        end=end,
                    )
                    records.extend(shard_records)
                    shard_infos.append(info)
                after = self._signature()
                if before != after:
                    last_error = WechatLocalError("扫描期间微信数据库发生变化")
                    if attempt + 1 < attempts:
                        time.sleep(0.35)
                        continue
                    break
                # server_id is the stable cross-shard identity; fall back to
                # (shard, local_id) only if a duplicate server id is observed.
                by_id: dict[str, dict[str, Any]] = {}
                for record in records:
                    existing = by_id.get(record["message_id"])
                    if existing is not None:
                        if existing["content_hash"] != record["content_hash"]:
                            raise WechatLocalError(
                                f"同一消息标识出现两份不同内容：{record['message_id']}"
                            )
                        continue
                    by_id[record["message_id"]] = record
                messages = sorted(
                    by_id.values(),
                    key=lambda item: (item["timestamp"], item["server_id"] or "", item["local_id"]),
                )
                if self.media_dir is not None and messages:
                    _enrich_media(
                        messages,
                        storage=self.storage,
                        group_id=group_id,
                        media_dir=self.media_dir,
                        ffmpeg=self.ffmpeg,
                        logger=self.logger,
                    )
                by_type = dict(sorted(Counter(item["message_type"] for item in messages).items()))
                stats = {
                    "source_rows_in_range": sum(info["rows_in_range"] for info in shard_infos),
                    "exported": len(messages),
                    "by_type": by_type,
                    "sender_count": len({item["sender_id"] for item in messages if item["sender_id"] != "system"}),
                    "shards": shard_infos,
                    "earliest": messages[0]["timestamp"] if messages else None,
                    "latest": messages[-1]["timestamp"] if messages else None,
                }
                return {
                    "group_id": group_id,
                    "group_name": group_name,
                    "messages": messages,
                    "stats": stats,
                    "source_signature": after,
                }
            except WechatLocalError as exc:
                last_error = exc
                # Key/integrity failures are not fixed by another immediate read.
                if "扫描期间" not in str(exc):
                    raise
        raise WechatLocalError(str(last_error) + "；请稍后重试，避免在群聊高峰时读取。") from last_error


# ---------------------------------------------------------------------------
# Snapshot, state and incremental delivery
# ---------------------------------------------------------------------------


def build_snapshot(
    outcome: Mapping[str, Any],
    *,
    start: int,
    end: int,
    account_alias: str,
    generated_at: Optional[int] = None,
) -> dict[str, Any]:
    return {
        "schema": SNAPSHOT_SCHEMA,
        "generated_at": epoch_to_iso(generated_at if generated_at is not None else int(time.time())),
        "platform": "wechat",
        "account_alias": account_alias,
        "conversation": {"id": outcome["group_id"], "name": outcome["group_name"]},
        "range": {
            "start": epoch_to_iso(start),
            "end_exclusive": epoch_to_iso(end),
            "start_epoch": int(start),
            "end_epoch_exclusive": int(end),
        },
        "coverage": {
            "state": "unverified",
            "source": "local_wechat_readonly",
            "scan_complete": True,
            "note": "本地库只读导出；未与微信界面逐条计数或服务端历史交叉核对。",
        },
        "stats": outcome["stats"],
        "messages": outcome["messages"],
    }


def _load_state(path: Path, group_id: str, account_alias: str) -> dict[str, Any]:
    if not path.exists():
        return {
            "schema": STATE_SCHEMA,
            "conversation_id": group_id,
            "account_alias": account_alias,
            "seen": {},
            "updated_at": None,
        }
    state = _read_json(path, what="状态文件")
    if not isinstance(state, dict) or state.get("schema") != STATE_SCHEMA:
        raise WechatLocalError(f"状态文件格式不正确：{path}")
    if state.get("conversation_id") != group_id:
        raise WechatLocalError(
            f"状态文件属于另一个会话（{state.get('conversation_id')!r}），不能用于 {group_id!r}：{path}"
        )
    state_account = state.get("account_alias")
    if state_account not in (None, "") and state_account != account_alias:
        raise WechatLocalError(
            f"状态文件属于另一个账号别名（{state_account!r}），不能用于 {account_alias!r}：{path}"
        )
    if not isinstance(state.get("seen"), dict):
        raise WechatLocalError(f"状态文件缺少 seen 映射：{path}")
    return state


def _append_new_jsonl(path: Path, messages: Iterable[Mapping[str, Any]]) -> int:
    """Append messages, skipping (message_id, content_hash) pairs already present."""
    existing: set[tuple[str, str]] = set()
    if path.exists():
        try:
            with path.open("r", encoding="utf-8") as handle:
                for line in handle:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        item = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(item, dict) and item.get("message_id"):
                        existing.add((str(item.get("message_id")), str(item.get("content_hash") or "")))
        except OSError as error:
            raise WechatLocalError(f"增量文件读不出来：{path}（{error}）") from error
    lines = []
    for message in messages:
        key = (str(message["message_id"]), str(message.get("content_hash") or ""))
        if key in existing:
            continue
        existing.add(key)
        lines.append(json.dumps(message, ensure_ascii=False, separators=(",", ":")))
    if lines:
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            with path.open("a", encoding="utf-8", newline="\n") as handle:
                for line in lines:
                    handle.write(line + "\n")
                handle.flush()
                os.fsync(handle.fileno())
        except OSError as error:
            raise WechatLocalError(f"增量文件写不进去：{path}（{error}）") from error
    return len(lines)


class ExportRunner:
    """Own the snapshot, JSONL feed and persistent dedupe state for one group."""

    def __init__(
        self,
        source: WechatLocalSource,
        *,
        group: str,
        out: Path,
        state: Optional[Path] = None,
        new_out: Optional[Path] = None,
        account_alias: str = "wechat-local",
        logger: Optional[logging.Logger] = None,
    ) -> None:
        self.source = source
        self.group = group
        self.out = Path(out)
        self.state_path = Path(state) if state is not None else self.out.with_name(self.out.name + ".state.json")
        self.new_out = Path(new_out) if new_out is not None else None
        self.account_alias = account_alias
        self.logger = logger or logging.getLogger("csu.wechat_local")

    def scan_and_publish(
        self,
        *,
        start: int,
        end: int,
        now: Optional[int] = None,
        already_announced_signature: Optional[dict[str, tuple[int, int, int]]] = None,
    ) -> dict[str, Any]:
        del already_announced_signature  # kept for callers that track it externally
        now = now if now is not None else int(time.time())
        outcome = self.source.scan_once(self.group, start, end)
        messages = outcome["messages"]
        for message in messages:
            message["account_alias"] = self.account_alias
            message["content_hash"] = _message_fingerprint(message)
        state = _load_state(self.state_path, outcome["group_id"], self.account_alias)
        seen: dict[str, Any] = state["seen"]

        new_messages: list[dict[str, Any]] = []
        changed_messages: list[dict[str, Any]] = []
        for message in messages:
            previous = seen.get(message["message_id"])
            if previous is None:
                new_messages.append(message)
            elif not isinstance(previous, dict) or previous.get("content_hash") != message["content_hash"]:
                changed_messages.append(message)

        snapshot = build_snapshot(
            outcome, start=start, end=end, account_alias=self.account_alias, generated_at=now
        )
        _write_json_atomic(self.out, snapshot)

        feed = sorted(
            new_messages + changed_messages,
            key=lambda item: (item["timestamp"], item["message_id"]),
        )
        appended = _append_new_jsonl(self.new_out, feed) if self.new_out is not None else 0

        stamp = epoch_to_iso(now)
        for message in feed:
            prior = seen.get(message["message_id"])
            first_seen = (
                prior.get("first_seen_at")
                if isinstance(prior, dict) and prior.get("first_seen_at")
                else stamp
            )
            seen[message["message_id"]] = {
                "content_hash": message["content_hash"],
                "timestamp": message["timestamp"],
                "first_seen_at": first_seen,
                "last_changed_at": stamp if prior is not None else None,
            }
        state.update({
            "schema": STATE_SCHEMA,
            "conversation_id": outcome["group_id"],
            "account_alias": self.account_alias,
            "updated_at": stamp,
            "last_scan": {
                "range_start": epoch_to_iso(start),
                "range_end_exclusive": epoch_to_iso(end),
                "exported": len(messages),
            },
        })
        _write_json_atomic(self.state_path, state)

        return {
            "outcome": outcome,
            "snapshot": snapshot,
            "new_count": len(new_messages),
            "changed_count": len(changed_messages),
            "appended": appended,
            "total_seen": len(seen),
            "state": state,
        }

    def one_shot(self, *, start: int, end: int, now: Optional[int] = None) -> dict[str, Any]:
        return self.scan_and_publish(start=start, end=end, now=now)


def _print_scan_summary(result: Mapping[str, Any]) -> None:
    outcome = result["outcome"]
    stats = outcome["stats"]
    by_type = "、".join(f"{key}={value}" for key, value in stats["by_type"].items()) or "无"
    earliest = outcome["messages"][0]["timestamp"] if outcome["messages"] else "空"
    latest = outcome["messages"][-1]["timestamp"] if outcome["messages"] else "空"
    print(
        f"扫描完成：范围 {earliest} → {latest}，"
        f"导出 {stats['exported']} 条（{by_type}），共扫描 {stats['source_rows_in_range']} 行。"
    )
    print(
        f"增量：新增 {result['new_count']} 条，内容变化 {result['changed_count']} 条；"
        f"状态累计 {result['total_seen']} 条。"
    )


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="只读导出指定微信群的本地历史消息（CSU Companion PoC）。",
    )
    parser.add_argument("--group", help="准确群名或群标识（@chatroom）；配合 --list-groups 选择")
    parser.add_argument("--list-groups", action="store_true", help="列出本机微信中的群名与群标识后退出")
    parser.add_argument("--storage-dir", help="可选：指向 …\\db_storage 或 …\\xwechat_files")
    parser.add_argument("--account-alias", default="wechat-local", help="导出中用于 CSU 的账号别名（默认 wechat-local）")

    window = parser.add_argument_group("时间范围（含起点，不含终点；不填默认最近 30 天）")
    window.add_argument("--days", type=int, help="以结束时间为终点向前 N 天")
    window.add_argument("--start", help="ISO-8601 起始时间；不带时区按北京时间")
    window.add_argument("--end", help="ISO-8601 结束时间（不含）；不带时区按北京时间")
    window.add_argument("--all", dest="all_history", action="store_true", help="本机全部可见历史")

    parser.add_argument("--out", help="快照 JSON 输出路径（建议放在项目外的私有目录）")
    parser.add_argument("--state", help="增量状态路径（默认 <out>.state.json）")
    parser.add_argument("--new-out", help="新增/变化消息的 JSONL 追加路径")
    parser.add_argument(
        "--media-dir",
        help="可选：将目标群图片解密到该私有目录（供 OCR）；输出文件含敏感图片，勿放进仓库",
    )
    parser.add_argument("--ffmpeg", help="可选：本机 ffmpeg.exe 路径；完整 wxgf 图片转 PNG 时需要")
    parser.add_argument("--watch", action="store_true", help="持续轮询；有变化才重新解密并更新输出")
    parser.add_argument("--interval", type=int, default=DEFAULT_WATCH_INTERVAL, help="轮询间隔秒（默认 10）")
    parser.add_argument("--duration", type=int, default=0, help="watch 最长运行秒数（0 表示不限；用于验收可设 300）")
    parser.add_argument("--max-scans", type=int, default=0, help="watch 最多扫描次数（验收/测试用，0 表示不限）")
    parser.add_argument("--log-file", help="可选的 UTF-8 运行日志（不记录消息正文）")
    return parser


def _setup_logging(log_file: Optional[str]) -> logging.Logger:
    logger = logging.getLogger("csu.wechat_local")
    logger.setLevel(logging.INFO)
    logger.handlers.clear()
    logger.propagate = False
    handler: logging.Handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    logger.addHandler(handler)
    if log_file:
        path = Path(log_file)
        path.parent.mkdir(parents=True, exist_ok=True)
        file_handler = logging.FileHandler(path, encoding="utf-8")
        file_handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        logger.addHandler(file_handler)
    # Notice Hub's own key-discovery INFO lines are chatty but contain no message
    # content; keep them visible when a file log is requested.
    logging.getLogger("noticehub").setLevel(logging.INFO if log_file else logging.WARNING)
    return logger


def main(argv: Optional[list[str]] = None) -> int:
    args = _parser().parse_args(argv)
    logger = _setup_logging(args.log_file)
    try:
        if args.media_dir:
            media_path = Path(args.media_dir).resolve()
            try:
                media_path.relative_to(_ROOT.resolve())
            except ValueError:
                pass
            else:
                print(
                    "注意：--media-dir 位于项目目录内；解密后的图片包含私聊内容，请不要提交到 Git。",
                    file=sys.stderr,
                )
        source = WechatLocalSource(
            args.storage_dir,
            logger=logger,
            media_dir=args.media_dir,
            ffmpeg=args.ffmpeg,
        )
        if args.list_groups:
            for group in source.list_groups():
                print(f"{group['id']}\t{group['name']}")
            return 0
        if not args.group:
            print("请用 --group 指定准确群名或群标识；可先用 --list-groups 查看。", file=sys.stderr)
            return 2
        if not args.out:
            print("请用 --out 指定快照 JSON 输出路径（建议放在项目外的私有目录）。", file=sys.stderr)
            return 2
        if args.interval < 2:
            print("--interval 至少为 2 秒。", file=sys.stderr)
            return 2
        if args.duration < 0 or args.max_scans < 0:
            print("--duration / --max-scans 不能为负数。", file=sys.stderr)
            return 2

        started = time.time()
        now = int(started)
        start, end, explicit_end = resolve_range(
            days=args.days,
            start=args.start,
            end=args.end,
            all_history=args.all_history,
            now=now,
        )
        runner = ExportRunner(
            source,
            group=args.group,
            out=Path(args.out),
            state=Path(args.state) if args.state else None,
            new_out=Path(args.new_out) if args.new_out else None,
            account_alias=args.account_alias,
            logger=logger,
        )
        last_signature: Optional[dict[str, tuple[int, int, int]]] = None
        first = True
        scans = 0
        while True:
            tick = int(time.time())
            current_end = end
            if args.watch and not explicit_end:
                current_end = max(end, tick + 1)
            current_sig = None
            if not first and args.watch:
                current_sig = source.source_signature()
            should_scan = first or not args.watch or current_sig != last_signature
            if should_scan:
                try:
                    result = runner.scan_and_publish(start=start, end=current_end, now=tick)
                except WechatLocalError as exc:
                    logger.error("读取失败：%s", exc)
                    print(f"读取失败：{exc}", file=sys.stderr)
                    return 1
                _print_scan_summary(result)
                print(f"快照：{runner.out}")
                if runner.new_out is not None:
                    print(f"增量：{runner.new_out}（本次追加 {result['appended']} 行）")
                print(f"状态：{runner.state_path}")
                scans += 1
                # Use the signature taken *after* the scan, not a fresh read that
                # could swallow a write arriving between the scan and this line.
                last_signature = result["outcome"]["source_signature"]
                first = False
                if not args.watch:
                    return 0
                if args.max_scans and scans >= args.max_scans:
                    return 0
            if explicit_end and args.watch and int(time.time()) >= end:
                logger.info("已到显式结束时间，停止 watch。")
                return 0
            if args.duration and time.time() - started >= args.duration:
                logger.info("达到 --duration，停止 watch。")
                return 0
            # Sleep in small slices so Ctrl+C / duration behave promptly.
            deadline = time.time() + max(2, args.interval)
            while time.time() < deadline:
                time.sleep(min(0.5, max(0.05, deadline - time.time())))
                if args.duration and time.time() - started >= args.duration:
                    logger.info("达到 --duration，停止 watch。")
                    return 0
                if explicit_end and int(time.time()) >= end:
                    logger.info("已到显式结束时间，停止 watch。")
                    return 0
    except GroupSelectionError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except WechatLocalError as exc:
        logger.error("%s", exc)
        print(str(exc), file=sys.stderr)
        return 1
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        logger.info("已停止 watch。")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
