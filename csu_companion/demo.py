"""演示模式：基于当前日期合成 QQ v1 数据并写入独立内存库。"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import datetime, time, timedelta
from typing import Any

from . import domain, storage


@dataclass(frozen=True)
class DemoSeed:
    """演示数据中预建任务与待处理候选的标识。"""

    task_for_postpone_id: int
    other_task_id: int
    postponement_candidate_id: int
    pending_homework_candidate_id: int
    first_task_deadline: int
    second_task_deadline: int
    postpone_deadline: int


def _stamp(value: datetime) -> int:
    return int(value.timestamp())


def _message_id(seed: str, sent_at: int, text: str) -> str:
    raw = f"{seed}:{sent_at}:{text}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def build_demo_package(
    now: datetime | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """按当前本地日期合成一个可通过严格校验的 QQ v1 演示导入包。"""
    current = (now or datetime.now()).replace(second=0, microsecond=0)
    day = current.date()
    task1_deadline_dt = datetime.combine(day + timedelta(days=2), time(23, 59))
    task2_deadline_dt = datetime.combine(day + timedelta(days=4), time(23, 59))
    postpone_deadline_dt = datetime.combine(day + timedelta(days=6), time(23, 59))

    task1_text = (
        "【演示】操作系统第3次上机："
        + task1_deadline_dt.strftime("%Y-%m-%d %H:%M")
        + " 前提交实验记录"
    )
    task2_text = (
        "【演示】数据结构课程设计报告："
        + task2_deadline_dt.strftime("%Y-%m-%d %H:%M")
        + " 前提交"
    )
    pending_text = "【演示】计算机网络作业：第2章习题，本周五 23:59 前提交"
    postpone_text = (
        "【演示】操作系统第3次上机改到 "
        + postpone_deadline_dt.strftime("%Y-%m-%d %H:%M")
        + "，地点不变（对应任务：操作系统第3次上机）"
    )
    chat_text = "【演示】今天食堂有新品，晚上一起去吃饭吗？"

    base_ts = _stamp(current)
    start = base_ts - 30 * 60
    end_exclusive = base_ts + 60
    exported_at = base_ts
    sent_offsets = (-20 * 60, -15 * 60, -10 * 60, -5 * 60, -60)
    texts = (task1_text, task2_text, pending_text, postpone_text, chat_text)
    messages = [
        {
            "id": _message_id(f"csu-demo-{current:%Y%m%d}", base_ts + offset, text),
            "sentAt": base_ts + offset,
            "text": text,
        }
        for offset, text in zip(sent_offsets, texts)
    ]

    package = domain.validate_package(
        {
            "version": 1,
            "platform": "qq",
            "accountAlias": "演示账号",
            "groupAlias": "演示群",
            "start": start,
            "endExclusive": end_exclusive,
            "exportedAt": exported_at,
            "coverage": "unverified",
            "messages": messages,
        }
    )
    meta: dict[str, Any] = {
        "now_ts": base_ts,
        "task1_text": task1_text,
        "task2_text": task2_text,
        "pending_text": pending_text,
        "postpone_text": postpone_text,
        "chat_text": chat_text,
        "task1": {
            "course": "操作系统",
            "title": "操作系统第3次上机",
            "deadline": _stamp(task1_deadline_dt),
            "estimated_hours": 4.0,
            "weight": 30.0,
        },
        "task2": {
            "course": "数据结构",
            "title": "数据结构课程设计报告",
            "deadline": _stamp(task2_deadline_dt),
            "estimated_hours": 6.0,
            "weight": 40.0,
        },
        "postpone_deadline": _stamp(postpone_deadline_dt),
    }
    return package, meta


def seed_demo(conn: Any, now: datetime | None = None) -> DemoSeed:
    """通过真实导入与确认服务写入演示数据，并预建两项任务。"""
    package, meta = build_demo_package(now)
    now_ts = int(meta["now_ts"])
    storage.import_package(conn, package, now=now_ts)
    pending = storage.list_candidates(conn, "pending")

    def pick(text: str, kind: str) -> dict[str, Any]:
        matches = [
            row for row in pending if row["text"] == text and row["kind"] == kind
        ]
        if len(matches) != 1:
            raise RuntimeError(f"演示数据候选生成异常：{kind}/{text}")
        return matches[0]

    task1 = meta["task1"]
    task2 = meta["task2"]
    pending_homework = pick(meta["pending_text"], "homework")
    postponement = pick(meta["postpone_text"], "postponement")
    first_task_id = storage.confirm_candidate_as_task(
        conn,
        pick(meta["task1_text"], "homework")["id"],
        course=task1["course"],
        title=task1["title"],
        deadline=task1["deadline"],
        estimated_hours=task1["estimated_hours"],
        weight=task1["weight"],
        now=now_ts,
    )
    second_task_id = storage.confirm_candidate_as_task(
        conn,
        pick(meta["task2_text"], "homework")["id"],
        course=task2["course"],
        title=task2["title"],
        deadline=task2["deadline"],
        estimated_hours=task2["estimated_hours"],
        weight=task2["weight"],
        now=now_ts,
    )
    return DemoSeed(
        task_for_postpone_id=first_task_id,
        other_task_id=second_task_id,
        postponement_candidate_id=int(postponement["id"]),
        pending_homework_candidate_id=int(pending_homework["id"]),
        first_task_deadline=int(task1["deadline"]),
        second_task_deadline=int(task2["deadline"]),
        postpone_deadline=int(meta["postpone_deadline"]),
    )
