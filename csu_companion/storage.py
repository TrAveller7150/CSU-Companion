"""SQLite 持久层：原子导入、消息检索、候选、任务历史与建议。"""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

from . import domain


SCHEMA = """
CREATE TABLE IF NOT EXISTS imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT NOT NULL CHECK (platform IN ('qq')),
    account_alias TEXT NOT NULL,
    group_alias TEXT NOT NULL,
    range_start INTEGER NOT NULL,
    range_end_exclusive INTEGER NOT NULL,
    exported_at INTEGER NOT NULL,
    coverage TEXT NOT NULL CHECK (coverage = 'unverified'),
    imported_at INTEGER NOT NULL,
    inserted_count INTEGER NOT NULL,
    duplicate_count INTEGER NOT NULL,
    package_sha256 TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT NOT NULL CHECK (platform IN ('qq')),
    account_alias TEXT NOT NULL,
    group_alias TEXT NOT NULL,
    message_id TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    text TEXT NOT NULL,
    imported_at INTEGER NOT NULL,
    UNIQUE (platform, account_alias, group_alias, message_id)
);

CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course TEXT NOT NULL,
    title TEXT NOT NULL,
    deadline INTEGER NOT NULL,
    estimated_hours REAL NOT NULL CHECK (estimated_hours > 0),
    weight REAL NOT NULL CHECK (weight > 0 AND weight <= 100),
    evidence TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_pk INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('homework', 'exam', 'postponement')),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'confirmed', 'dismissed')),
    rule_name TEXT NOT NULL,
    suggested_deadline INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    UNIQUE (message_pk, kind)
);

CREATE TABLE IF NOT EXISTS task_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    event TEXT NOT NULL
        CHECK (event IN ('created', 'updated', 'postponed', 'completed', 'reopened')),
    old_deadline INTEGER,
    new_deadline INTEGER,
    old_evidence TEXT,
    new_evidence TEXT,
    evidence TEXT,
    changes_json TEXT,
    source_candidate_id INTEGER REFERENCES candidates(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_time ON messages (sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_candidates_status ON candidates (status);
CREATE INDEX IF NOT EXISTS idx_tasks_status_deadline ON tasks (status, deadline);
CREATE INDEX IF NOT EXISTS idx_history_task ON task_history (task_id, id);
"""

MANUAL_HOMEWORK_RULE = "人工标记：作业候选"


@dataclass(frozen=True)
class ImportResult:
    """一次原子导入的结果摘要。"""

    import_id: int
    inserted: int
    duplicates: int
    candidates_added: int
    coverage: str

    @property
    def total(self) -> int:
        return self.inserted + self.duplicates


def default_db_path() -> Path:
    """默认库位于 %LOCALAPPDATA%/CSUCompanion/csu.sqlite3。"""
    base = os.environ.get("LOCALAPPDATA")
    if base:
        return Path(base) / "CSUCompanion" / "csu.sqlite3"
    return Path.home() / "AppData" / "Local" / "CSUCompanion" / "csu.sqlite3"


def connect(db_path: str | Path) -> sqlite3.Connection:
    """打开独立 SQLite 库并确保表结构存在。"""
    raw_path = str(db_path)
    if raw_path != ":memory:":
        path = Path(raw_path)
        path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(raw_path, timeout=10, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.executescript(SCHEMA)
    return conn


def _timestamp(now: int | float | None) -> int:
    if now is None:
        return int(time.time())
    value = int(now)
    if value <= 0:
        raise domain.ValidationError("时间戳必须为正数")
    return value


def _rows(rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
    return [dict(row) for row in rows]


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def import_package(
    conn: sqlite3.Connection, package: Mapping[str, Any], now: int | None = None
) -> ImportResult:
    """严格校验并在单个事务中导入、去重、补导；任一步失败整批回滚。"""
    normalized = domain.validate_package(package)
    imported_at = _timestamp(now)
    canonical = json.dumps(
        normalized, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    package_hash = hashlib.sha256(canonical).hexdigest()

    inserted = 0
    duplicates = 0
    candidates_added = 0
    new_messages: list[tuple[int, dict[str, Any]]] = []

    conn.execute("BEGIN IMMEDIATE")
    try:
        for message in normalized["messages"]:
            existing = conn.execute(
                """
                SELECT id, sent_at, text
                FROM messages
                WHERE platform = ? AND account_alias = ? AND group_alias = ?
                  AND message_id = ?
                """,
                (
                    normalized["platform"],
                    normalized["accountAlias"],
                    normalized["groupAlias"],
                    message["id"],
                ),
            ).fetchone()
            if existing is not None:
                if (
                    existing["sent_at"] != message["sentAt"]
                    or existing["text"] != message["text"]
                ):
                    raise domain.ImportConflictError(
                        "同一消息标识存在不同内容，导入已回滚："
                        f"{normalized['platform']}/{normalized['accountAlias']}/"
                        f"{normalized['groupAlias']}/{message['id']}"
                    )
                duplicates += 1
                continue

            cursor = conn.execute(
                """
                INSERT INTO messages
                    (platform, account_alias, group_alias, message_id, sent_at, text, imported_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    normalized["platform"],
                    normalized["accountAlias"],
                    normalized["groupAlias"],
                    message["id"],
                    message["sentAt"],
                    message["text"],
                    imported_at,
                ),
            )
            new_messages.append((int(cursor.lastrowid), message))
            inserted += 1

        cursor = conn.execute(
            """
            INSERT INTO imports
                (platform, account_alias, group_alias, range_start, range_end_exclusive,
                 exported_at, coverage, imported_at, inserted_count, duplicate_count,
                 package_sha256)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                normalized["platform"],
                normalized["accountAlias"],
                normalized["groupAlias"],
                normalized["start"],
                normalized["endExclusive"],
                normalized["exportedAt"],
                normalized["coverage"],
                imported_at,
                inserted,
                duplicates,
                package_hash,
            ),
        )
        import_id = int(cursor.lastrowid)

        for message_pk, message in new_messages:
            for detected in domain.detect_candidates(
                message["text"], message["sentAt"]
            ):
                candidate_cursor = conn.execute(
                    """
                    INSERT OR IGNORE INTO candidates
                        (message_pk, kind, status, rule_name, suggested_deadline,
                         created_at, updated_at)
                    VALUES (?, ?, 'pending', ?, ?, ?, ?)
                    """,
                    (
                        message_pk,
                        detected.kind,
                        detected.rule_name,
                        detected.suggested_deadline,
                        imported_at,
                        imported_at,
                    ),
                )
                if candidate_cursor.rowcount > 0:
                    candidates_added += 1

        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise

    return ImportResult(
        import_id=import_id,
        inserted=inserted,
        duplicates=duplicates,
        candidates_added=candidates_added,
        coverage=normalized["coverage"],
    )


def rescan_candidates(conn: sqlite3.Connection, now: int | None = None) -> int:
    """对库内已有消息重跑规则，只补新增候选，不改人工已处理状态。"""
    scanned_at = _timestamp(now)
    added = 0
    conn.execute("BEGIN IMMEDIATE")
    try:
        messages = conn.execute(
            "SELECT id, text, sent_at FROM messages ORDER BY id"
        ).fetchall()
        for message in messages:
            for detected in domain.detect_candidates(
                message["text"], message["sent_at"]
            ):
                cursor = conn.execute(
                    """
                    INSERT OR IGNORE INTO candidates
                        (message_pk, kind, status, rule_name, suggested_deadline,
                         created_at, updated_at)
                    VALUES (?, ?, 'pending', ?, ?, ?, ?)
                    """,
                    (
                        message["id"],
                        detected.kind,
                        detected.rule_name,
                        detected.suggested_deadline,
                        scanned_at,
                        scanned_at,
                    ),
                )
                if cursor.rowcount > 0:
                    added += 1
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    return added


def mark_message_as_homework_candidate(
    conn: sqlite3.Connection, message_pk: int, now: int | None = None
) -> tuple[int, bool]:
    """人工把消息标为作业候选；同消息已有作业候选时原样复用，不新增不覆盖。"""
    marked_at = _timestamp(now)
    conn.execute("BEGIN IMMEDIATE")
    try:
        message = conn.execute(
            "SELECT id, text, sent_at FROM messages WHERE id = ?", (message_pk,)
        ).fetchone()
        if message is None:
            raise domain.ValidationError("消息不存在")
        existing = conn.execute(
            "SELECT id FROM candidates WHERE message_pk = ? AND kind = 'homework'",
            (message_pk,),
        ).fetchone()
        if existing is not None:
            conn.execute("COMMIT")
            return int(existing["id"]), False
        suggested = domain.parse_deadline_hint(message["text"], message["sent_at"])
        cursor = conn.execute(
            """
            INSERT INTO candidates
                (message_pk, kind, status, rule_name, suggested_deadline,
                 created_at, updated_at)
            VALUES (?, 'homework', 'pending', ?, ?, ?, ?)
            """,
            (
                message_pk,
                MANUAL_HOMEWORK_RULE,
                suggested,
                marked_at,
                marked_at,
            ),
        )
        candidate_id = int(cursor.lastrowid)
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    return candidate_id, True


def search_messages(
    conn: sqlite3.Connection,
    query: str = "",
    *,
    group_alias: str | None = None,
    account_alias: str | None = None,
    limit: int = 200,
) -> list[dict[str, Any]]:
    """按原文子串搜索消息；空查询返回最近消息。"""
    clauses: list[str] = []
    params: list[Any] = []
    cleaned = (query or "").strip()
    if cleaned:
        clauses.append("m.text LIKE ? ESCAPE '\\'")
        params.append(f"%{_escape_like(cleaned)}%")
    if group_alias:
        clauses.append("m.group_alias = ?")
        params.append(group_alias)
    if account_alias:
        clauses.append("m.account_alias = ?")
        params.append(account_alias)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    bounded_limit = max(1, min(int(limit), 1000))
    params.append(bounded_limit)
    rows = conn.execute(
        f"""
        SELECT m.id, m.platform, m.account_alias, m.group_alias, m.message_id,
               m.sent_at, m.text, m.imported_at
        FROM messages AS m
        {where}
        ORDER BY m.sent_at DESC, m.id DESC
        LIMIT ?
        """,
        params,
    ).fetchall()
    return _rows(rows)


def list_candidates(
    conn: sqlite3.Connection, status: str | None = None
) -> list[dict[str, Any]]:
    """列出规则候选，并附带原文证据与已关联任务信息。"""
    params: list[Any] = []
    where = ""
    if status is not None:
        if status not in domain.CANDIDATE_STATUSES:
            raise domain.ValidationError("未知候选状态")
        where = "WHERE c.status = ?"
        params.append(status)
    rows = conn.execute(
        f"""
        SELECT c.id, c.kind, c.status, c.rule_name, c.suggested_deadline,
               c.message_pk, c.task_id, c.created_at, c.updated_at,
               m.platform, m.account_alias, m.group_alias, m.message_id,
               m.sent_at, m.text,
               t.course AS task_course, t.title AS task_title
        FROM candidates AS c
        JOIN messages AS m ON m.id = c.message_pk
        LEFT JOIN tasks AS t ON t.id = c.task_id
        {where}
        ORDER BY c.id ASC
        """,
        params,
    ).fetchall()
    return _rows(rows)


def dismiss_candidate(
    conn: sqlite3.Connection, candidate_id: int, now: int | None = None
) -> None:
    """人工忽略一个待处理候选。"""
    dismissed_at = _timestamp(now)
    conn.execute("BEGIN IMMEDIATE")
    try:
        candidate = conn.execute(
            "SELECT id, status FROM candidates WHERE id = ?", (candidate_id,)
        ).fetchone()
        if candidate is None:
            raise domain.ValidationError("候选不存在")
        if candidate["status"] == "confirmed":
            raise domain.ValidationError("已确认的候选不能忽略")
        if candidate["status"] == "dismissed":
            conn.execute("COMMIT")
            return
        conn.execute(
            """
            UPDATE candidates
            SET status = 'dismissed', updated_at = ?
            WHERE id = ?
            """,
            (dismissed_at, candidate_id),
        )
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise


def get_task(conn: sqlite3.Connection, task_id: int) -> dict[str, Any] | None:
    row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    return dict(row) if row is not None else None


def list_tasks(
    conn: sqlite3.Connection, status: str | None = None
) -> list[dict[str, Any]]:
    """列出任务；默认按截止与成绩权重排序。"""
    params: list[Any] = []
    where = ""
    if status is not None:
        if status not in domain.TASK_STATUSES:
            raise domain.ValidationError("未知任务状态")
        where = "WHERE status = ?"
        params.append(status)
    rows = conn.execute(
        f"""
        SELECT * FROM tasks
        {where}
        ORDER BY deadline ASC, weight DESC, estimated_hours DESC, id ASC
        """,
        params,
    ).fetchall()
    return _rows(rows)


def confirm_candidate_as_task(
    conn: sqlite3.Connection,
    candidate_id: int,
    *,
    course: str,
    title: str,
    deadline: int,
    estimated_hours: float,
    weight: float,
    evidence: str | None = None,
    now: int | None = None,
) -> int:
    """人工确认作业/考试候选并创建任务，证据默认取原文。"""
    confirmed_at = _timestamp(now)
    conn.execute("BEGIN IMMEDIATE")
    try:
        candidate = conn.execute(
            """
            SELECT c.id, c.kind, c.status, m.text
            FROM candidates AS c
            JOIN messages AS m ON m.id = c.message_pk
            WHERE c.id = ?
            """,
            (candidate_id,),
        ).fetchone()
        if candidate is None:
            raise domain.ValidationError("候选不存在")
        if candidate["status"] != "pending":
            raise domain.ValidationError("该候选已处理")
        if candidate["kind"] == "postponement":
            raise domain.ValidationError("延期候选必须选择已有任务并确认延期")
        if candidate["kind"] not in ("homework", "exam"):
            raise domain.ValidationError("该候选不能创建任务")

        source_evidence = candidate["text"] if evidence is None else evidence
        fields = domain.validate_task_fields(
            course=course,
            title=title,
            deadline=deadline,
            estimated_hours=estimated_hours,
            weight=weight,
            evidence=source_evidence,
        )
        cursor = conn.execute(
            """
            INSERT INTO tasks
                (course, title, deadline, estimated_hours, weight, evidence,
                 status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
            """,
            (
                fields["course"],
                fields["title"],
                fields["deadline"],
                fields["estimated_hours"],
                fields["weight"],
                fields["evidence"],
                confirmed_at,
                confirmed_at,
            ),
        )
        task_id = int(cursor.lastrowid)
        initial = json.dumps(
            {
                "course": fields["course"],
                "title": fields["title"],
                "deadline": fields["deadline"],
                "estimated_hours": fields["estimated_hours"],
                "weight": fields["weight"],
                "evidence": fields["evidence"],
                "status": "pending",
            },
            ensure_ascii=False,
            sort_keys=True,
        )
        conn.execute(
            """
            INSERT INTO task_history
                (task_id, event, new_deadline, new_evidence, evidence,
                 changes_json, source_candidate_id, created_at)
            VALUES (?, 'created', ?, ?, ?, ?, ?, ?)
            """,
            (
                task_id,
                fields["deadline"],
                fields["evidence"],
                fields["evidence"],
                initial,
                candidate_id,
                confirmed_at,
            ),
        )
        conn.execute(
            """
            UPDATE candidates
            SET status = 'confirmed', task_id = ?, updated_at = ?
            WHERE id = ?
            """,
            (task_id, confirmed_at, candidate_id),
        )
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    return task_id


def confirm_postponement(
    conn: sqlite3.Connection,
    candidate_id: int,
    task_id: int | None,
    *,
    new_deadline: int,
    evidence: str | None = None,
    now: int | None = None,
) -> int:
    """确认延期：必须选中已有任务，更新截止并保留原/新截止历史。"""
    if type(task_id) is not int or task_id <= 0:
        raise domain.ValidationError("确认延期前必须选中一个已有任务")
    if type(new_deadline) is not int or new_deadline <= 0:
        raise domain.ValidationError("新截止时间必须是有效的 Unix 秒时间戳")
    confirmed_at = _timestamp(now)

    conn.execute("BEGIN IMMEDIATE")
    try:
        candidate = conn.execute(
            """
            SELECT c.id, c.kind, c.status, m.text
            FROM candidates AS c
            JOIN messages AS m ON m.id = c.message_pk
            WHERE c.id = ?
            """,
            (candidate_id,),
        ).fetchone()
        if candidate is None:
            raise domain.ValidationError("候选不存在")
        if candidate["status"] != "pending":
            raise domain.ValidationError("该候选已处理")
        if candidate["kind"] != "postponement":
            raise domain.ValidationError("只有延期候选可以确认延期")

        task = conn.execute(
            "SELECT * FROM tasks WHERE id = ?", (task_id,)
        ).fetchone()
        if task is None:
            raise domain.ValidationError("选中的任务不存在")
        if task["status"] == "done":
            raise domain.ValidationError("已完成任务不能延期")
        if task["deadline"] == new_deadline:
            raise domain.ValidationError("新截止时间必须与原截止时间不同")

        reason = candidate["text"] if evidence is None else evidence
        if not isinstance(reason, str) or not reason.strip():
            raise domain.ValidationError("延期证据不能为空")
        reason = reason.strip()

        conn.execute(
            """
            UPDATE tasks
            SET deadline = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_deadline, confirmed_at, task_id),
        )
        changes = json.dumps(
            {
                "deadline": {
                    "old": task["deadline"],
                    "new": new_deadline,
                }
            },
            ensure_ascii=False,
            sort_keys=True,
        )
        conn.execute(
            """
            INSERT INTO task_history
                (task_id, event, old_deadline, new_deadline, evidence,
                 changes_json, source_candidate_id, created_at)
            VALUES (?, 'postponed', ?, ?, ?, ?, ?, ?)
            """,
            (
                task_id,
                task["deadline"],
                new_deadline,
                reason,
                changes,
                candidate_id,
                confirmed_at,
            ),
        )
        conn.execute(
            """
            UPDATE candidates
            SET status = 'confirmed', task_id = ?, updated_at = ?
            WHERE id = ?
            """,
            (task_id, confirmed_at, candidate_id),
        )
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    return task_id


def update_task(
    conn: sqlite3.Connection,
    task_id: int,
    *,
    course: str,
    title: str,
    deadline: int,
    estimated_hours: float,
    weight: float,
    evidence: str,
    now: int | None = None,
) -> int:
    """编辑任务字段并记录变更历史，包括证据变更前后的原文。"""
    updated_at = _timestamp(now)
    conn.execute("BEGIN IMMEDIATE")
    try:
        task = conn.execute(
            "SELECT * FROM tasks WHERE id = ?", (task_id,)
        ).fetchone()
        if task is None:
            raise domain.ValidationError("任务不存在")
        fields = domain.validate_task_fields(
            course=course,
            title=title,
            deadline=deadline,
            estimated_hours=estimated_hours,
            weight=weight,
            evidence=evidence,
        )
        changes: dict[str, dict[str, Any]] = {}
        for field in (
            "course",
            "title",
            "deadline",
            "estimated_hours",
            "weight",
            "evidence",
        ):
            if task[field] != fields[field]:
                changes[field] = {"old": task[field], "new": fields[field]}
        if not changes:
            conn.execute("COMMIT")
            return task_id

        conn.execute(
            """
            UPDATE tasks
            SET course = ?, title = ?, deadline = ?, estimated_hours = ?,
                weight = ?, evidence = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                fields["course"],
                fields["title"],
                fields["deadline"],
                fields["estimated_hours"],
                fields["weight"],
                fields["evidence"],
                updated_at,
                task_id,
            ),
        )
        conn.execute(
            """
            INSERT INTO task_history
                (task_id, event, old_deadline, new_deadline, old_evidence,
                 new_evidence, changes_json, created_at)
            VALUES (?, 'updated', ?, ?, ?, ?, ?, ?)
            """,
            (
                task_id,
                task["deadline"],
                fields["deadline"],
                task["evidence"],
                fields["evidence"],
                json.dumps(changes, ensure_ascii=False, sort_keys=True),
                updated_at,
            ),
        )
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    return task_id


def set_task_status(
    conn: sqlite3.Connection, task_id: int, done: bool, now: int | None = None
) -> int:
    """标记任务完成/恢复未完成，并记录状态历史。"""
    changed_at = _timestamp(now)
    target = "done" if done else "pending"
    event = "completed" if done else "reopened"
    conn.execute("BEGIN IMMEDIATE")
    try:
        task = conn.execute(
            "SELECT id, status FROM tasks WHERE id = ?", (task_id,)
        ).fetchone()
        if task is None:
            raise domain.ValidationError("任务不存在")
        if task["status"] == target:
            conn.execute("COMMIT")
            return task_id
        conn.execute(
            "UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?",
            (target, changed_at, task_id),
        )
        changes = json.dumps(
            {"status": {"old": task["status"], "new": target}},
            ensure_ascii=False,
            sort_keys=True,
        )
        conn.execute(
            """
            INSERT INTO task_history
                (task_id, event, changes_json, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (task_id, event, changes, changed_at),
        )
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    return task_id


def get_task_history(
    conn: sqlite3.Connection, task_id: int
) -> list[dict[str, Any]]:
    """读取任务历史（含截止与证据变更），按发生顺序返回。"""
    rows = conn.execute(
        """
        SELECT * FROM task_history
        WHERE task_id = ?
        ORDER BY id ASC
        """,
        (task_id,),
    ).fetchall()
    return _rows(rows)


def recommendations(
    conn: sqlite3.Connection, now: int | None = None, limit: int = 50
) -> list[dict[str, Any]]:
    """仅从未完成任务生成建议：截止升序，同截止按成绩权重降序。"""
    current = _timestamp(now)
    rows = conn.execute(
        "SELECT * FROM tasks WHERE status = 'pending'"
    ).fetchall()
    tasks = _rows(rows)
    tasks.sort(key=domain.recommendation_sort_key)
    bounded_limit = max(1, min(int(limit), 500))
    result: list[dict[str, Any]] = []
    for task in tasks[:bounded_limit]:
        item = dict(task)
        hours_left = (task["deadline"] - current) / 3600.0
        item["hours_left"] = hours_left
        item["overdue"] = task["deadline"] < current
        result.append(item)
    return result
