"""CSU Companion 核心测试：仅使用临时 SQLite 与合成数据。"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import sys
import tempfile
import threading
import types
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from csu_companion import demo, domain, qq_source, snapshot, storage


def message_id(seed: str) -> str:
    return hashlib.sha256(seed.encode("utf-8")).hexdigest()


def message(seed: str, sent_at: int, text: str) -> dict:
    return {"id": message_id(seed), "sentAt": sent_at, "text": text}


def make_package(
    messages: list[dict],
    *,
    start: int = 1_800_000_000,
    end: int = 1_800_000_200,
    account: str = "demo-account",
    group: str = "10001",
    alias: str = "SOA",
    exported_at: int = 1_800_000_500,
) -> dict:
    return {
        "version": 1,
        "platform": "qq",
        "accountAlias": account,
        "groupAlias": alias,
        "start": start,
        "endExclusive": end,
        "exportedAt": exported_at,
        "coverage": "unverified",
        "messages": messages,
    }


class TempDatabaseTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="csu-companion-test-")
        self.addCleanup(self._tmp.cleanup)
        self.db_path = Path(self._tmp.name) / "synthetic.sqlite3"
        self.db = storage.connect(self.db_path)
        self.addCleanup(self.db.close)

    def _count(self, table: str) -> int:
        return int(self.db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])


class ProtocolAndImportTests(TempDatabaseTestCase):
    def test_strict_protocol_validation(self) -> None:
        base = 1_800_000_000
        valid_package = make_package([message("m1", base + 5, "第三次实验周四提交")])
        self.assertEqual(domain.validate_package(valid_package), valid_package)

        def mutated(**changes):
            candidate = copy.deepcopy(valid_package)
            candidate.update(changes)
            return candidate

        bad_packages = [
            mutated(platform="wechat"),
            mutated(coverage="verified"),
            mutated(version=2),
            mutated(version=True),
            mutated(unknown=1),
            mutated(start=base + 10),
            mutated(exportedAt=0),
            mutated(messages=[message("m1", base - 1, "越界")]),
            mutated(messages=[message("m1", base + 5, "   ")]),
            mutated(
                messages=[
                    message("m1", base + 5, "重复一"),
                    message("m1", base + 6, "重复二"),
                ]
            ),
            mutated(
                messages=[
                    {
                        "id": "NOT-A-SHA256",
                        "sentAt": base + 5,
                        "text": "坏标识",
                    }
                ]
            ),
            mutated(
                messages=[
                    {
                        **message("m1", base + 5, "额外字段"),
                        "extra": "nope",
                    }
                ]
            ),
        ]
        for bad in bad_packages:
            with self.subTest(bad=bad):
                with self.assertRaises(domain.ValidationError):
                    domain.validate_package(bad)

        with self.assertRaises(domain.ValidationError):
            domain.parse_package_json('{"a": NaN}')
        with self.assertRaises(domain.ValidationError):
            domain.parse_package_json('{"a": 1, "a": 2}')
        self.assertEqual(
            domain.parse_package_json('{"version": 1, "messages": []}'),
            {"version": 1, "messages": []},
        )

    def test_replay_overlap_and_atomic_rollback(self) -> None:
        base = 1_800_000_000
        package = make_package(
            [
                message("m1", base, "第三次实验周四提交📚"),
                message("m2", base + 30, "改到周五，地点不变"),
            ]
        )
        first = storage.import_package(self.db, package, now=base + 100)
        self.assertEqual(first.inserted, 2)
        self.assertEqual(first.duplicates, 0)
        self.assertEqual(first.candidates_added, 2)
        self.assertEqual(first.coverage, "unverified")
        self.assertEqual(first.total, 2)

        import_row = self.db.execute(
            "SELECT platform, coverage FROM imports WHERE id = ?",
            (first.import_id,),
        ).fetchone()
        self.assertEqual(import_row["platform"], "qq")
        self.assertEqual(import_row["coverage"], "unverified")

        candidates = storage.list_candidates(self.db)
        self.assertCountEqual(
            [row["kind"] for row in candidates], ["homework", "postponement"]
        )
        self.assertEqual(self._count("messages"), 2)

        self.assertEqual(
            [row["text"] for row in storage.search_messages(self.db, "实验")],
            ["第三次实验周四提交📚"],
        )
        self.assertEqual(storage.search_messages(self.db, "%"), [])
        self.assertEqual(
            [row["text"] for row in storage.search_messages(self.db, "周五")],
            ["改到周五，地点不变"],
        )

        replay = storage.import_package(self.db, package, now=base + 110)
        self.assertEqual((replay.inserted, replay.duplicates), (0, 2))
        self.assertEqual(replay.candidates_added, 0)
        self.assertEqual(self._count("messages"), 2)
        self.assertEqual(self._count("imports"), 2)
        self.assertEqual(self._count("candidates"), 2)

        overlap = make_package(
            [
                message("m2", base + 30, "改到周五，地点不变"),
                message("m3", base + 45, "期末考试安排已发布"),
            ],
            start=base + 30,
            end=base + 120,
        )
        supplement = storage.import_package(self.db, overlap, now=base + 120)
        self.assertEqual(supplement.inserted, 1)
        self.assertEqual(supplement.duplicates, 1)
        self.assertEqual(supplement.candidates_added, 1)
        self.assertEqual(self._count("messages"), 3)

        count_messages = self._count("messages")
        count_imports = self._count("imports")
        count_candidates = self._count("candidates")
        conflicting = make_package(
            [
                message("m4", base + 50, "新作业提交"),
                {
                    "id": message_id("m1"),
                    "sentAt": base,
                    "text": "冲突版本：同一消息标识换了内容",
                },
            ],
            start=base,
            end=base + 120,
        )
        with self.assertRaises(domain.ImportConflictError):
            storage.import_package(self.db, conflicting, now=base + 130)

        self.assertEqual(self._count("messages"), count_messages)
        self.assertEqual(self._count("imports"), count_imports)
        self.assertEqual(self._count("candidates"), count_candidates)
        self.assertEqual(
            self.db.execute(
                "SELECT COUNT(*) FROM messages WHERE message_id = ?",
                (message_id("m4"),),
            ).fetchone()[0],
            0,
        )

        invalid = copy.deepcopy(package)
        invalid["coverage"] = "verified"
        with self.assertRaises(domain.ValidationError):
            storage.import_package(self.db, invalid, now=base + 140)
        self.assertEqual(self._count("messages"), count_messages)
        self.assertEqual(self._count("imports"), count_imports)


class TaskEvidenceAndPostponementTests(TempDatabaseTestCase):
    def test_evidence_change_postponement_and_completion(self) -> None:
        base = 1_800_000_000
        original_evidence = "第三次实验周四提交📚"
        postpone_evidence = "改到周五，地点不变"
        package = make_package(
            [
                message("m1", base, original_evidence),
                message("m2", base + 30, postpone_evidence),
                message("m3", base + 60, "期末考试范围公布"),
            ]
        )
        storage.import_package(self.db, package, now=base + 100)
        candidates = storage.list_candidates(self.db)
        homework = next(row for row in candidates if row["kind"] == "homework")
        postponement = next(
            row for row in candidates if row["kind"] == "postponement"
        )

        old_deadline = base + 4 * 86400
        task_id = storage.confirm_candidate_as_task(
            self.db,
            homework["id"],
            course="操作系统",
            title="第三次实验",
            deadline=old_deadline,
            estimated_hours=3,
            weight=25,
            now=base + 120,
        )
        task = storage.get_task(self.db, task_id)
        self.assertEqual(task["status"], "pending")
        self.assertEqual(task["evidence"], original_evidence)
        self.assertEqual(task["deadline"], old_deadline)
        self.assertEqual(task["estimated_hours"], 3.0)
        self.assertEqual(task["weight"], 25.0)
        confirmed_candidate = next(
            row for row in storage.list_candidates(self.db, "confirmed")
            if row["id"] == homework["id"]
        )
        self.assertEqual(confirmed_candidate["task_id"], task_id)
        with self.assertRaises(domain.ValidationError):
            storage.confirm_candidate_as_task(
                self.db,
                homework["id"],
                course="操作系统",
                title="重复确认",
                deadline=old_deadline,
                estimated_hours=1,
                weight=1,
                now=base + 130,
            )
        with self.assertRaises(domain.ValidationError):
            storage.confirm_candidate_as_task(
                self.db,
                postponement["id"],
                course="操作系统",
                title="不能直接建任务",
                deadline=old_deadline,
                estimated_hours=1,
                weight=1,
                now=base + 130,
            )

        updated_evidence = "更新后的证据：以教务系统周五 23:59 为准"
        updated_deadline = old_deadline + 86400
        storage.update_task(
            self.db,
            task_id,
            course="操作系统",
            title="第三次实验（更新）",
            deadline=updated_deadline,
            estimated_hours=4,
            weight=30,
            evidence=updated_evidence,
            now=base + 200,
        )
        task = storage.get_task(self.db, task_id)
        self.assertEqual(task["evidence"], updated_evidence)
        self.assertEqual(task["deadline"], updated_deadline)
        self.assertEqual(task["estimated_hours"], 4.0)
        self.assertEqual(task["weight"], 30.0)
        history = storage.get_task_history(self.db, task_id)
        self.assertEqual([row["event"] for row in history], ["created", "updated"])
        updated_event = history[-1]
        self.assertEqual(updated_event["old_evidence"], original_evidence)
        self.assertEqual(updated_event["new_evidence"], updated_evidence)
        self.assertEqual(updated_event["old_deadline"], old_deadline)
        self.assertEqual(updated_event["new_deadline"], updated_deadline)
        changes = json.loads(updated_event["changes_json"])
        self.assertEqual(changes["evidence"]["old"], original_evidence)
        self.assertEqual(changes["evidence"]["new"], updated_evidence)

        with self.assertRaises(domain.ValidationError):
            storage.confirm_postponement(
                self.db,
                postponement["id"],
                None,
                new_deadline=updated_deadline + 86400,
                now=base + 250,
            )
        with self.assertRaises(domain.ValidationError):
            storage.confirm_postponement(
                self.db,
                postponement["id"],
                999999,
                new_deadline=updated_deadline + 86400,
                now=base + 250,
            )
        pending = next(
            row for row in storage.list_candidates(self.db, "pending")
            if row["id"] == postponement["id"]
        )
        self.assertEqual(pending["status"], "pending")

        postponed_deadline = updated_deadline + 2 * 86400
        storage.confirm_postponement(
            self.db,
            postponement["id"],
            task_id,
            new_deadline=postponed_deadline,
            now=base + 300,
        )
        task = storage.get_task(self.db, task_id)
        self.assertEqual(task["deadline"], postponed_deadline)
        self.assertEqual(task["evidence"], updated_evidence)
        history = storage.get_task_history(self.db, task_id)
        last_event = history[-1]
        self.assertEqual(last_event["event"], "postponed")
        self.assertEqual(last_event["old_deadline"], updated_deadline)
        self.assertEqual(last_event["new_deadline"], postponed_deadline)
        self.assertEqual(last_event["evidence"], postpone_evidence)
        self.assertEqual(last_event["source_candidate_id"], postponement["id"])
        postponed_candidate = next(
            row for row in storage.list_candidates(self.db, "confirmed")
            if row["id"] == postponement["id"]
        )
        self.assertEqual(postponed_candidate["task_id"], task_id)

        self.assertEqual(
            [row["id"] for row in storage.recommendations(self.db, now=base + 350)],
            [task_id],
        )
        storage.set_task_status(self.db, task_id, True, now=base + 400)
        self.assertEqual(storage.get_task(self.db, task_id)["status"], "done")
        self.assertEqual(
            storage.recommendations(self.db, now=base + 400), []
        )
        history = storage.get_task_history(self.db, task_id)
        self.assertEqual(history[-1]["event"], "completed")

        storage.set_task_status(self.db, task_id, False, now=base + 500)
        self.assertEqual(storage.get_task(self.db, task_id)["status"], "pending")
        self.assertEqual(
            [row["id"] for row in storage.recommendations(self.db, now=base + 500)],
            [task_id],
        )
        self.assertEqual(
            [row["event"] for row in storage.get_task_history(self.db, task_id)],
            ["created", "updated", "postponed", "completed", "reopened"],
        )


class RecommendationOrderingTests(TempDatabaseTestCase):
    def test_sort_by_deadline_then_weight_and_exclude_done(self) -> None:
        base = 1_800_000_000
        package = make_package(
            [
                message(f"t{i}", base + i, f"第{i}次作业提交")
                for i in range(1, 6)
            ]
        )
        storage.import_package(self.db, package, now=base + 50)
        candidates = [
            row for row in storage.list_candidates(self.db)
            if row["kind"] == "homework"
        ]
        candidates.sort(key=lambda row: row["id"])
        self.assertEqual(len(candidates), 5)

        specs = [
            ("A", base + 2000, 10, 2),
            ("B", base + 1000, 10, 3),
            ("C", base + 1000, 50, 1),
            ("D", base + 1000, 50, 5),
            ("E", base + 3000, 99, 8),
        ]
        task_ids: dict[str, int] = {}
        for candidate, (label, deadline, weight, hours) in zip(candidates, specs):
            task_ids[label] = storage.confirm_candidate_as_task(
                self.db,
                candidate["id"],
                course=f"课程{label}",
                title=f"任务{label}",
                deadline=deadline,
                estimated_hours=hours,
                weight=weight,
                now=base + 100,
            )
        storage.set_task_status(self.db, task_ids["E"], True, now=base + 150)

        recs = storage.recommendations(self.db, now=base + 500)
        self.assertEqual(
            [row["title"] for row in recs],
            ["任务D", "任务C", "任务B", "任务A"],
        )
        self.assertAlmostEqual(
            next(row for row in recs if row["title"] == "任务B")["hours_left"],
            500 / 3600,
        )
        self.assertFalse(any(row["title"] == "任务E" for row in recs))

        late_now_recs = storage.recommendations(self.db, now=base + 1500)
        self.assertTrue(late_now_recs[0]["overdue"])
        self.assertFalse(
            next(row for row in late_now_recs if row["title"] == "任务A")["overdue"]
        )

        storage.set_task_status(self.db, task_ids["C"], True, now=base + 600)
        recs_after = storage.recommendations(self.db, now=base + 700)
        self.assertEqual(
            [row["title"] for row in recs_after],
            ["任务D", "任务B", "任务A"],
        )


class SimulatedQQTests(TempDatabaseTestCase):
    def test_simulated_qq_fetch_is_lazy_threaded_and_validated(self) -> None:
        base = 1_800_000_000
        self.assertNotIn("poc.notice_export", sys.modules)
        with self.assertRaises(domain.ValidationError):
            qq_source.fetch_qq_package(
                account="acct",
                group="12345",
                alias="SOA",
                start=base,
                end_exclusive=base + 100,
                port=0,
            )
        self.assertNotIn("poc.notice_export", sys.modules)

        calls: dict = {}
        main_thread = threading.current_thread()

        class FakeBatch:
            def __init__(self, platform, account, group, start, end):
                calls["init"] = (platform, account, group, start, end)
                calls["thread_ok"] = threading.current_thread() is not main_thread
                self.platform = platform
                self.account = account
                self.group = group
                self.start = start
                self.end = end

            def fetch(self, port):
                calls["fetch_port"] = port
                calls["token_from_env"] = os.environ.get("CSU_ONEBOT_TOKEN")
                return 2

            def package(self, alias):
                calls["package_alias"] = alias
                return make_package(
                    [
                        message("qq1", base + 10, "作业：提交实验报告"),
                        message("qq2", base + 20, "考试改到周五"),
                    ],
                    start=self.start,
                    end=self.end,
                    account=self.account,
                    group=self.group,
                    alias=alias,
                )

        fake_poc = types.ModuleType("poc")
        fake_poc.__path__ = []
        fake_export = types.ModuleType("poc.notice_export")
        fake_export.Batch = FakeBatch
        old_token = os.environ.get("CSU_ONEBOT_TOKEN")
        os.environ["CSU_ONEBOT_TOKEN"] = "synthetic-test-token"
        try:
            with patch.dict(
                sys.modules,
                {"poc": fake_poc, "poc.notice_export": fake_export},
            ):
                captured: dict = {}

                def background_call() -> None:
                    try:
                        captured["package"] = qq_source.fetch_qq_package(
                            account="acct",
                            group="12345",
                            alias="SOA",
                            start=base,
                            end_exclusive=base + 100,
                            port=3000,
                        )
                    except Exception as exc:  # pragma: no cover - 断言辅助
                        captured["error"] = exc

                worker = threading.Thread(target=background_call, daemon=True)
                worker.start()
                worker.join(timeout=5)
                self.assertFalse(worker.is_alive())
                self.assertNotIn("error", captured)
                package = captured["package"]

                self.assertEqual(
                    calls["init"], ("qq", "acct", "12345", base, base + 100)
                )
                self.assertEqual(calls["fetch_port"], 3000)
                self.assertEqual(calls["package_alias"], "SOA")
                self.assertTrue(calls["thread_ok"])
                self.assertEqual(calls["token_from_env"], "synthetic-test-token")
                self.assertEqual(len(package["messages"]), 2)
                self.assertEqual(package["coverage"], "unverified")

                imported = storage.import_package(self.db, package, now=base + 200)
                self.assertEqual(imported.inserted, 2)
                self.assertEqual(imported.duplicates, 0)
                self.assertEqual(self._count("messages"), 2)
                self.assertCountEqual(
                    [row["kind"] for row in storage.list_candidates(self.db)],
                    ["homework", "exam", "postponement"],
                )
        finally:
            if old_token is None:
                os.environ.pop("CSU_ONEBOT_TOKEN", None)
            else:
                os.environ["CSU_ONEBOT_TOKEN"] = old_token


class DemoModeTests(unittest.TestCase):
    def _seed(self, now: datetime) -> tuple:
        conn = storage.connect(":memory:")
        self.addCleanup(conn.close)
        return conn, demo.seed_demo(conn, now=now)

    def test_demo_data_is_complete_synthetic_and_prebuilt(self) -> None:
        fixed_now = datetime(2026, 5, 10, 9, 0)
        conn, seed = self._seed(fixed_now)
        now_ts = int(fixed_now.timestamp())

        messages = storage.search_messages(conn, "")
        self.assertEqual(len(messages), 5)
        self.assertTrue(all(row["platform"] == "qq" for row in messages))
        self.assertTrue(
            all(now_ts - 1800 <= row["sent_at"] < now_ts + 60 for row in messages)
        )
        self.assertEqual(len(conn.execute("SELECT * FROM imports").fetchall()), 1)

        pending = storage.list_candidates(conn, "pending")
        self.assertEqual(
            sorted(row["kind"] for row in pending), ["homework", "postponement"]
        )
        pending_homework = next(row for row in pending if row["kind"] == "homework")
        self.assertEqual(pending_homework["id"], seed.pending_homework_candidate_id)
        self.assertIn("作业", pending_homework["text"])

        confirmed = storage.list_candidates(conn, "confirmed")
        self.assertEqual(len(confirmed), 2)
        tasks = storage.list_tasks(conn)
        self.assertEqual(len(tasks), 2)
        task_by_id = {task["id"]: task for task in tasks}
        first = task_by_id[seed.task_for_postpone_id]
        second = task_by_id[seed.other_task_id]
        self.assertEqual(first["title"], "操作系统第3次上机")
        self.assertEqual(second["title"], "数据结构课程设计报告")
        self.assertTrue(all(task["status"] == "pending" for task in tasks))
        confirmed_by_task = {row["task_id"]: row for row in confirmed}
        first_candidate = confirmed_by_task[seed.task_for_postpone_id]
        second_candidate = confirmed_by_task[seed.other_task_id]
        for row, deadline in (
            (first_candidate, seed.first_task_deadline),
            (second_candidate, seed.second_task_deadline),
        ):
            text = row["text"]
            self.assertIn(domain.format_local(deadline), text)
            self.assertEqual(
                domain.parse_deadline_hint(text, row["sent_at"]), deadline
            )
            self.assertEqual(
                [
                    detected.kind
                    for detected in domain.detect_candidates(text, row["sent_at"])
                ],
                ["homework"],
            )
        for row in confirmed:
            history = storage.get_task_history(conn, row["task_id"])
            self.assertEqual(history[0]["event"], "created")
            self.assertEqual(history[0]["source_candidate_id"], row["id"])

        chat_rows = storage.search_messages(conn, "食堂")
        self.assertEqual(len(chat_rows), 1)

        postponement = next(row for row in pending if row["kind"] == "postponement")
        self.assertEqual(postponement["id"], seed.postponement_candidate_id)
        self.assertIn(first["title"], postponement["text"])
        self.assertEqual(postponement["suggested_deadline"], seed.postpone_deadline)
        self.assertEqual(first["deadline"], seed.first_task_deadline)
        self.assertEqual(second["deadline"], seed.second_task_deadline)
        self.assertGreater(seed.postpone_deadline, seed.second_task_deadline)
        self.assertEqual(
            [row["id"] for row in storage.recommendations(conn, now=now_ts)],
            [first["id"], second["id"]],
        )

    def test_confirm_postponement_reverses_recommendation_order(self) -> None:
        fixed_now = datetime(2026, 5, 10, 9, 0)
        conn, seed = self._seed(fixed_now)
        now_ts = int(fixed_now.timestamp())
        before = storage.recommendations(conn, now=now_ts)
        self.assertEqual(
            [row["id"] for row in before],
            [seed.task_for_postpone_id, seed.other_task_id],
        )

        storage.confirm_postponement(
            conn,
            seed.postponement_candidate_id,
            seed.task_for_postpone_id,
            new_deadline=seed.postpone_deadline,
            now=now_ts + 60,
        )
        after = storage.recommendations(conn, now=now_ts + 60)
        self.assertEqual(
            [row["id"] for row in after],
            [seed.other_task_id, seed.task_for_postpone_id],
        )
        history = storage.get_task_history(conn, seed.task_for_postpone_id)
        last = history[-1]
        self.assertEqual(last["event"], "postponed")
        self.assertEqual(last["old_deadline"], seed.first_task_deadline)
        self.assertEqual(last["new_deadline"], seed.postpone_deadline)
        self.assertIn("改到", last["evidence"] or "")
        remaining_pending = storage.list_candidates(conn, "pending")
        self.assertEqual([row["kind"] for row in remaining_pending], ["homework"])

    def test_each_demo_database_starts_fresh(self) -> None:
        fixed_now = datetime(2026, 5, 10, 9, 0)
        now_ts = int(fixed_now.timestamp())
        conn1, seed1 = self._seed(fixed_now)
        storage.confirm_postponement(
            conn1,
            seed1.postponement_candidate_id,
            seed1.task_for_postpone_id,
            new_deadline=seed1.postpone_deadline,
            now=now_ts + 60,
        )

        conn2, seed2 = self._seed(fixed_now)
        self.assertEqual(len(storage.list_tasks(conn2)), 2)
        self.assertEqual(len(storage.list_candidates(conn2, "pending")), 2)
        self.assertEqual(
            [row["id"] for row in storage.recommendations(conn2, now=now_ts)],
            [seed2.task_for_postpone_id, seed2.other_task_id],
        )

    def test_main_mode_flags_are_mutually_exclusive(self) -> None:
        import main

        parser = main.build_parser()
        self.assertTrue(parser.parse_args(["--demo"]).demo)
        self.assertEqual(parser.parse_args(["--db", "x.sqlite3"]).db, Path("x.sqlite3"))
        self.assertEqual(
            parser.parse_args(["--snapshot", "s.json"]).snapshot, Path("s.json")
        )
        for argv in (
            ["--demo", "--db", "x.sqlite3"],
            ["--snapshot", "s.json", "--demo"],
            ["--snapshot", "s.json", "--db", "x.sqlite3"],
        ):
            with self.subTest(argv=argv):
                with self.assertRaises(SystemExit) as caught:
                    parser.parse_args(argv)
                self.assertNotEqual(caught.exception.code, 0)


class SnapshotModeTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="csu-snapshot-test-")
        self.addCleanup(self._tmp.cleanup)
        self.tmp_dir = Path(self._tmp.name)
        self.conn = storage.connect(":memory:")
        self.addCleanup(self.conn.close)

    def _write_snapshot(self, name: str, package: dict) -> Path:
        path = self.tmp_dir / name
        path.write_text(json.dumps(package, ensure_ascii=False), encoding="utf-8")
        return path

    def test_snapshot_is_readonly_strict_and_memory_only(self) -> None:
        base = 1_800_000_000
        package = make_package(
            [
                message("snap1", base + 10, "作业：提交实验报告"),
                message("snap2", base + 20, "普通聊天：食堂有新菜"),
            ]
        )
        path = self._write_snapshot("snapshot.json", package)
        before = path.read_bytes()
        result = snapshot.import_snapshot(self.conn, path, now=base + 100)
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual(
            self.conn.execute("PRAGMA database_list").fetchone()["file"], ""
        )
        self.assertEqual(result.inserted, 2)
        self.assertEqual(result.duplicates, 0)
        self.assertEqual(result.candidates_added, 1)
        self.assertEqual(
            [row["kind"] for row in storage.list_candidates(self.conn)],
            ["homework"],
        )
        self.assertEqual(len(storage.search_messages(self.conn, "")), 2)

    def test_snapshot_reuses_strict_validation(self) -> None:
        base = 1_800_000_000
        package = make_package([message("bad1", base + 10, "作业提交")])
        package["coverage"] = "verified"
        path = self._write_snapshot("invalid.json", package)
        with self.assertRaises(domain.ValidationError):
            snapshot.import_snapshot(self.conn, path)
        self.assertEqual(storage.search_messages(self.conn, ""), [])
        self.assertEqual(storage.list_candidates(self.conn), [])

    def test_snapshot_zero_candidates_is_allowed(self) -> None:
        base = 1_800_000_000
        package = make_package(
            [message("snap0", base + 10, "普通聊天：食堂有新菜")]
        )
        path = self._write_snapshot("zero.json", package)
        result = snapshot.import_snapshot(self.conn, path, now=base + 100)
        self.assertEqual(result.inserted, 1)
        self.assertEqual(result.candidates_added, 0)
        self.assertEqual(storage.list_candidates(self.conn), [])

    def test_snapshot_missing_file_fails_without_fallback(self) -> None:
        missing = self.tmp_dir / "missing.json"
        with self.assertRaises(FileNotFoundError):
            snapshot.import_snapshot(self.conn, missing)
        self.assertEqual(storage.search_messages(self.conn, ""), [])
        self.assertEqual(storage.list_candidates(self.conn), [])

    def test_manual_homework_mark_is_idempotent_and_non_overwriting(self) -> None:
        base = 1_800_000_000
        chat_text = "普通聊天：食堂有新菜"
        homework_text = "作业：提交实验报告"
        package = make_package(
            [
                message("manual1", base + 10, chat_text),
                message("auto1", base + 20, homework_text),
            ]
        )
        path = self._write_snapshot("manual.json", package)
        snapshot.import_snapshot(self.conn, path, now=base + 100)
        rows = {row["text"]: row for row in storage.search_messages(self.conn, "")}
        chat_message_id = rows[chat_text]["id"]
        homework_message_id = rows[homework_text]["id"]
        auto_before = next(
            row
            for row in storage.list_candidates(self.conn)
            if row["message_pk"] == homework_message_id
        )
        self.assertEqual(auto_before["kind"], "homework")
        self.assertFalse(auto_before["rule_name"].startswith("人工标记"))

        count_before = len(storage.list_candidates(self.conn))
        manual_id, created = storage.mark_message_as_homework_candidate(
            self.conn, chat_message_id, now=base + 200
        )
        self.assertTrue(created)
        self.assertEqual(len(storage.list_candidates(self.conn)), count_before + 1)
        manual_row = next(
            row
            for row in storage.list_candidates(self.conn)
            if row["id"] == manual_id
        )
        self.assertEqual(manual_row["kind"], "homework")
        self.assertEqual(manual_row["status"], "pending")
        self.assertEqual(manual_row["rule_name"], storage.MANUAL_HOMEWORK_RULE)
        self.assertEqual(manual_row["message_pk"], chat_message_id)

        again_id, created_again = storage.mark_message_as_homework_candidate(
            self.conn, chat_message_id, now=base + 300
        )
        self.assertEqual(again_id, manual_id)
        self.assertFalse(created_again)
        self.assertEqual(len(storage.list_candidates(self.conn)), count_before + 1)

        auto_id, auto_created = storage.mark_message_as_homework_candidate(
            self.conn, homework_message_id, now=base + 400
        )
        self.assertEqual(auto_id, auto_before["id"])
        self.assertFalse(auto_created)
        auto_after = next(
            row
            for row in storage.list_candidates(self.conn)
            if row["id"] == auto_before["id"]
        )
        self.assertEqual(auto_after["kind"], auto_before["kind"])
        self.assertEqual(auto_after["status"], auto_before["status"])
        self.assertEqual(auto_after["rule_name"], auto_before["rule_name"])
        self.assertEqual(
            auto_after["suggested_deadline"], auto_before["suggested_deadline"]
        )
        self.assertEqual(len(storage.list_candidates(self.conn)), count_before + 1)

        task_id = storage.confirm_candidate_as_task(
            self.conn,
            manual_id,
            course="演示课程",
            title="手动标记任务",
            deadline=base + 3600,
            estimated_hours=2,
            weight=20,
            now=base + 500,
        )
        task = storage.get_task(self.conn, task_id)
        self.assertEqual(task["evidence"], chat_text)
        confirmed = next(
            row
            for row in storage.list_candidates(self.conn, "confirmed")
            if row["id"] == manual_id
        )
        self.assertEqual(confirmed["task_id"], task_id)


if __name__ == "__main__":
    unittest.main()
