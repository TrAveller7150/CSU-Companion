"""Local screenshot recognition followed by explicit, editable text analysis."""
import base64
import hashlib
import io
import re
import threading
from datetime import date, datetime

import academic
import llama_wrapper

_lock = threading.Lock()
_engine = None


def recognize(encoded):
    global _engine
    try:
        from PIL import Image
        from rapidocr_onnxruntime import RapidOCR
    except ImportError:
        return {"error": "ocr_unavailable"}
    try:
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > 6 * 1024 * 1024:
            return {"error": "payload_too_large"}
        with Image.open(io.BytesIO(raw), formats=("JPEG", "PNG")) as image:
            if image.width * image.height > 16000000:
                return {"error": "payload_too_large"}
            image.verify()
        with _lock:
            if _engine is None:
                _engine = RapidOCR(intra_op_num_threads=3, inter_op_num_threads=1)
            rows, _ = _engine(raw)
        text = "\n".join(row[1] for row in rows or []).strip()
        return {"text": text} if text else {"error": "empty_text"}
    except Exception:
        return {"error": "ocr_failed"}


def handle(action, body, server):
    if action == "ocr":
        return recognize(body.get("imageBase64"))
    text = body.get("text")
    if not isinstance(text, str) or not text.strip():
        return {"error": "empty_text"}
    try:
        sent = body.get("sentDate")
        now = datetime.now(academic.BEIJING)
        if sent:
            now = datetime.combine(date.fromisoformat(sent), datetime.min.time(), academic.BEIJING)
        config = server.batch.config()
        if llama_wrapper.is_default_local_config(config):
            if server.llama_supervisor is None:
                raise academic._ApiError("model_required")
            ready, code = server.llama_supervisor.ensure_started()
            if not ready:
                return {"error": code or "local_model_unavailable"}
        message = dict(id=hashlib.sha256(f"{sent}|{text}".encode()).hexdigest(),
                       text=text, sentAt=int(now.timestamp()), groupAlias="聊天截图", accountAlias="screenshots")
        hint = "截图中聊天气泡外时间为消息时间。仅提取最主要的课程通知。"
        if not sent:
            hint += "发送日未知，参考时间只提供年份。缺少明确日期时留空，时间、教学周及节次保留在要求中。"
        result = academic.handle("extract", dict(message=dict(message,text=hint+"\n"+text),config=config),
                                 server.academic_db_path)
        if "error" in result:
            return result
        compact = re.sub(r"\s+", "", text)
        explicit = re.search(r"\d{1,2}月\d{1,2}|\d{4}[-./]\d{1,2}[-./]\d{1,2}", compact)
        if not sent and not explicit:
            if not re.search(r"\d{1,2}周[，,]?(星期|周)[一二三四五六日天]", compact):
                result.pop("slot", None)
            if "slot" not in result:
                result["draft"]["deadline"] = ""
        if not re.search(r"\d{1,2}[点时]|\d{1,2}[:：]\d{2}", compact):
            result["draft"]["deadline"] = result["draft"]["deadline"][:10]
        return dict(result, message=message, key=0)
    except academic._ApiError as e:
        return {"error": e.code}
    except (TypeError, ValueError):
        return {"error": "invalid_message"}
