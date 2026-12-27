"""Local screenshot recognition followed by explicit, editable text analysis."""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
from contextlib import closing
from datetime import date, datetime
from pathlib import Path

import academic
import llama_wrapper

_workers = threading.BoundedSemaphore(2)


def recognize(encoded):
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (TypeError, ValueError):
        return {"error": "ocr_failed"}
    if len(raw) > 6 * 1024 * 1024:
        return {"error": "payload_too_large"}
    if not _workers.acquire(timeout=3):
        return {"error": "ocr_busy"}
    try:
        python, env = sys.executable, None
        if os.name == 'nt' and sys.prefix != sys.base_prefix:
            # As in multiprocessing, bypass the venv redirector so timeout kills the worker itself.
            python = sys._base_executable
            env = dict(os.environ, __PYVENV_LAUNCHER__=sys.executable)
        worker = subprocess.run(
            [python, '-B', str(Path(__file__).with_name('ocr_worker.py'))],
            input=raw, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), env=env,
        )
        if worker.returncode:
            return {"error": "ocr_failed"}
        return json.loads(worker.stdout)
    except subprocess.TimeoutExpired:
        return {"error": "ocr_timeout"}
    except (OSError, ValueError):
        return {"error": "ocr_failed"}
    finally:
        _workers.release()


def handle(action, body, server):
    if action == "ocr":
        return recognize(body.get("imageBase64"))
    text = body.get("text")
    if not isinstance(text, str) or not text.strip():
        return {"error": "empty_text"}
    try:
        sent = body.get("sentDate")
        if not sent:
            with closing(academic._connect(server.academic_db_path)) as db:
                existing = academic.screenshot_homework(db, text=text)
            if existing:
                return {"existingTask": existing}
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
        if result['draft']['kind'] == 'homework':
            with closing(academic._connect(server.academic_db_path)) as db:
                existing = academic.screenshot_homework(db, draft=result["draft"])
            if existing:
                return {"existingTask": existing}
        return dict(result, message=message, key=0)
    except academic._ApiError as e:
        return {"error": e.code}
    except (TypeError, ValueError):
        return {"error": "invalid_message"}
