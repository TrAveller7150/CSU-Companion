"""学业抽取与字段仲裁测试：仅使用临时库和模拟模型响应，不联网、不读真实凭证。"""

from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

FRONTEND_DIR = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("csu_academic", FRONTEND_DIR / "academic.py")
assert SPEC is not None and SPEC.loader is not None
academic = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = academic
SPEC.loader.exec_module(academic)


def message(
    message_id: str = "m1",
    text: str = "实验一 3 月 5 日截止",
    sent_at: str = "2025-03-01T10:00:00+08:00",
    group: str = "group-a",
    account: str = "acc-a",
) -> dict:
    return {
        "id": message_id,
        "text": text,
        "sentAt": sent_at,
        "groupAlias": group,
        "accountAlias": account,
    }


def draft(**overrides) -> dict:
    value = {
        "kind": "homework",
        "course": "数据结构",
        "title": "实验一",
        "deadline": "2025-03-05 23:59",
        "location": "",
        "requirements": "提交源码与报告",
    }
    value.update(overrides)
    return value


def model_reply(payload: dict) -> dict:
    return {
        "choices": [
            {
                "message": {
                    "content": json.dumps(payload, ensure_ascii=False),
                }
            }
        ]
    }


class AcademicTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temp = tempfile.TemporaryDirectory()
        self.addCleanup(self._temp.cleanup)
        self.db_path = Path(self._temp.name) / "academic.sqlite3"

    def save(self, body: dict) -> dict:
        return academic.handle("save", body, self.db_path)

    def history(self, task_id: int) -> list[dict]:
        return academic.handle("history", {"taskId": task_id}, self.db_path)["history"]

    def test_extract_uses_mocked_model_and_hides_credentials(self) -> None:
        config = {
            "baseUrl": "http://127.0.0.1:18081/v1",
            "model": "mock-model",
            "apiKey": "sk-test-secret",
        }
        with mock.patch.object(
            academic, "_post_json", return_value=model_reply(draft())
        ) as post:
            result = academic.handle(
                "extract",
                {"message": message(), "config": config},
                self.db_path,
            )

        self.assertEqual(result, {"draft": draft(), "matches": []})
        url, payload, api_key = post.call_args.args
        self.assertEqual(url, "http://127.0.0.1:18081/v1/chat/completions")
        self.assertEqual(api_key, "sk-test-secret")
        self.assertEqual(payload["model"], "mock-model")
        user_content = json.loads(payload["messages"][1]["content"])
        self.assertEqual(
            user_content,
            {"beijingTime": "2025-03-01 10:00", "messageText": message()["text"]},
        )
        self.assertNotIn("m1", payload["messages"][1]["content"])
        self.assertNotIn("group-a", payload["messages"][1]["content"])
        self.assertNotIn("sk-test-secret", json.dumps(result, ensure_ascii=False))
        self.assertEqual(payload["messages"][0]["content"], academic.SYSTEM_PROMPT)

    def test_system_prompt_appends_verified_classification_examples(self) -> None:
        suffix = (
            "优先判断变更：出现延期、改到、推迟、取消必须填change，保留任务原名；"
            "仅明确考试或测验才是exam；上实验课、上机安排为lab，实验报告提交、作业为homework。闲聊为other。"
            '示例：数据库实验二报告周五提交 => {"kind":"homework","course":"数据库",'
            '"title":"实验二报告","deadline":"","location":"","requirements":""}。'
            '数据库实验二报告延期 => {"kind":"change","course":"数据库",'
            '"title":"实验二报告","deadline":"","location":"","requirements":""}。'
        )
        self.assertTrue(academic.SYSTEM_PROMPT.endswith(suffix))

    def test_environment_key_is_never_fallback_and_numeric_sent_at_is_parsed(
        self,
    ) -> None:
        config = {
            "baseUrl": "https://api.example.invalid/v1",
            "model": "mock-model",
        }
        with mock.patch.dict(
            os.environ, {"CSU_LLM_API_KEY": "sk-env-secret"}
        ), mock.patch.object(
            academic, "_post_json", return_value=model_reply(draft())
        ) as post:
            result = academic.handle(
                "extract",
                {
                    "message": message(sent_at=1740787200),
                    "config": config,
                },
                self.db_path,
            )

        self.assertNotIn("error", result)
        _url, payload, api_key = post.call_args.args
        self.assertIsNone(api_key)
        user_content = json.loads(payload["messages"][1]["content"])
        self.assertEqual(user_content["beijingTime"], "2025-03-01 08:00")
        self.assertNotIn("sk-env-secret", json.dumps(result, ensure_ascii=False))

    def test_save_creates_task_confirms_and_rejects_duplicate(self) -> None:
        created = self.save({"message": message(), "draft": draft()})["task"]
        self.assertEqual(created["id"], 1)
        self.assertEqual(created["version"], 1)
        self.assertEqual(created["kind"], "homework")
        self.assertEqual(created["deadline"], "2025-03-05 23:59")
        self.assertEqual(created["messageId"], "m1")

        listed = academic.handle("list", {}, self.db_path)["tasks"]
        self.assertEqual([task["id"] for task in listed], [1])

        duplicate = self.save(
            {
                "message": message("m2", "重复通知", "2025-03-01T11:00:00+08:00"),
                "draft": draft(),
            }
        )
        self.assertEqual(duplicate, {"error": "duplicate_task"})
        self.assertEqual(
            [task["id"] for task in academic.handle("list", {}, self.db_path)["tasks"]],
            [1],
        )

        history = self.history(1)
        self.assertEqual(
            [item["field"] for item in history], list(academic.EVENT_FIELDS)
        )
        self.assertTrue(
            all(item["action"] == "create" and item["version"] == 1 for item in history)
        )

    def test_postponed_deadline_update_keeps_unselected_fields_and_logs_history(
        self,
    ) -> None:
        self.save({"message": message(), "draft": draft()})
        changed = draft(
            deadline="2025-03-10 23:59",
            location="不应写入",
            requirements="不应覆盖",
        )
        updated = self.save(
            {
                "message": message(
                    "m2", "实验一延期至 3 月 10 日", "2025-03-02T09:00:00+08:00"
                ),
                "draft": changed,
                "taskId": 1,
                "version": 1,
                "fields": ["deadline"],
            }
        )["task"]
        self.assertEqual(updated["deadline"], "2025-03-10 23:59")
        self.assertEqual(updated["requirements"], draft()["requirements"])
        self.assertEqual(updated["location"], "")
        self.assertEqual(updated["version"], 2)
        self.assertEqual(updated["messageId"], "m2")
        self.assertEqual(updated["sentAt"], "2025-03-02T09:00:00+08:00")

        history = self.history(1)
        self.assertEqual(len(history), len(academic.EVENT_FIELDS) + 1)
        self.assertEqual([item["id"] for item in history], sorted(item["id"] for item in history))
        last = history[-1]
        self.assertEqual(last["action"], "update")
        self.assertEqual(last["version"], 2)
        self.assertEqual(last["field"], "deadline")
        self.assertEqual(last["oldValue"], "2025-03-05 23:59")
        self.assertEqual(last["newValue"], "2025-03-10 23:59")
        self.assertEqual(last["messageId"], "m2")
        self.assertEqual(last["evidence"], "实验一延期至 3 月 10 日")

    def test_update_rejects_stale_evidence_version_conflict_and_duplicate_evidence(
        self,
    ) -> None:
        self.save({"message": message(), "draft": draft()})
        self.save(
            {
                "message": message(
                    "m2", "延期到 3 月 10 日", "2025-03-02T10:00:00+08:00"
                ),
                "draft": draft(deadline="2025-03-10 23:59"),
                "taskId": 1,
                "version": 1,
                "fields": ["deadline"],
            }
        )

        conflict = self.save(
            {
                "message": message(
                    "m3", "改地点", "2025-03-03T10:00:00+08:00"
                ),
                "draft": draft(location="教学楼"),
                "taskId": 1,
                "version": 1,
                "fields": ["location"],
            }
        )
        self.assertEqual(conflict, {"error": "version_conflict"})

        stale = self.save(
            {
                "message": message(
                    "m0", "更早的旧消息", "2025-03-01T09:00:00+08:00"
                ),
                "draft": draft(deadline="2025-03-06 10:00"),
                "taskId": 1,
                "version": 2,
                "fields": ["deadline"],
            }
        )
        self.assertEqual(stale, {"error": "stale_evidence"})

        duplicate = self.save(
            {
                "message": message(
                    "m2", "延期到 3 月 10 日", "2025-03-02T10:00:00+08:00"
                ),
                "draft": draft(deadline="2025-03-11 10:00"),
                "taskId": 1,
                "version": 2,
                "fields": ["deadline"],
            }
        )
        self.assertEqual(duplicate, {"error": "duplicate_evidence"})

        task = academic.handle("list", {}, self.db_path)["tasks"][0]
        self.assertEqual(task["version"], 2)
        self.assertEqual(task["deadline"], "2025-03-10 23:59")
        self.assertEqual(len(self.history(1)), len(academic.EVENT_FIELDS) + 1)

    def test_cross_account_same_name_tasks_are_isolated(self) -> None:
        first = self.save(
            {
                "message": message("m1", "实验一 3 月 5 日截止", group="group-a", account="acc-a"),
                "draft": draft(),
            }
        )["task"]
        second = self.save(
            {
                "message": message("m2", "实验一 3 月 5 日截止", group="group-a", account="acc-b"),
                "draft": draft(),
            }
        )["task"]
        self.assertEqual((first["id"], second["id"]), (1, 2))
        self.assertEqual(first["accountAlias"], "acc-a")
        self.assertEqual(second["accountAlias"], "acc-b")

        duplicate_a = self.save(
            {
                "message": message("m3", "重复通知", "2025-03-01T11:00:00+08:00", "group-a", "acc-a"),
                "draft": draft(),
            }
        )
        self.assertEqual(duplicate_a, {"error": "duplicate_task"})
        duplicate_b = self.save(
            {
                "message": message("m4", "重复通知", "2025-03-01T11:00:00+08:00", "group-a", "acc-b"),
                "draft": draft(),
            }
        )
        self.assertEqual(duplicate_b, {"error": "duplicate_task"})

        all_tasks = academic.handle("list", {}, self.db_path)["tasks"]
        self.assertEqual([task["id"] for task in all_tasks], [1, 2])
        only_a = academic.handle(
            "list", {"accountAlias": "acc-a"}, self.db_path
        )["tasks"]
        only_b = academic.handle(
            "list", {"accountAlias": "acc-b"}, self.db_path
        )["tasks"]
        self.assertEqual([task["id"] for task in only_a], [1])
        self.assertEqual([task["id"] for task in only_b], [2])
        none = academic.handle(
            "list", {"accountAlias": "acc-missing"}, self.db_path
        )["tasks"]
        self.assertEqual(none, [])

        config = {
            "baseUrl": "http://127.0.0.1:18081/v1",
            "model": "mock-model",
        }
        with mock.patch.object(
            academic, "_post_json", return_value=model_reply(draft())
        ):
            extracted_a = academic.handle(
                "extract",
                {"message": message("ex1", group="group-a", account="acc-a"), "config": config},
                self.db_path,
            )
            extracted_b = academic.handle(
                "extract",
                {"message": message("ex2", group="group-a", account="acc-b"), "config": config},
                self.db_path,
            )
            extracted_other = academic.handle(
                "extract",
                {"message": message("ex3", group="group-a", account="acc-c"), "config": config},
                self.db_path,
            )
        self.assertEqual([match["id"] for match in extracted_a["matches"]], [1])
        self.assertEqual([match["id"] for match in extracted_b["matches"]], [2])
        self.assertEqual(extracted_other["matches"], [])

        history_a = academic.handle(
            "history", {"taskId": 1, "accountAlias": "acc-a"}, self.db_path
        )["history"]
        self.assertTrue(history_a)
        self.assertTrue(all(item["accountAlias"] == "acc-a" for item in history_a))
        history_wrong = academic.handle(
            "history", {"taskId": 1, "accountAlias": "acc-b"}, self.db_path
        )["history"]
        self.assertEqual(history_wrong, [])

        mismatch = self.save(
            {
                "message": message("m5", "跨账号更新", "2025-03-02T10:00:00+08:00", "group-a", "acc-b"),
                "draft": draft(deadline="2025-03-10 23:59"),
                "taskId": 1,
                "version": 1,
                "fields": ["deadline"],
            }
        )
        self.assertEqual(mismatch, {"error": "source_mismatch"})

        updated = self.save(
            {
                "message": message("m6", "同账号确认", "2025-03-02T11:00:00+08:00", "group-a", "acc-a"),
                "draft": draft(),
                "taskId": 1,
                "version": 1,
                "fields": ["course", "title"],
            }
        )
        self.assertNotIn("error", updated)
        self.assertEqual(updated["task"]["version"], 2)
        self.assertEqual(
            [task["id"] for task in academic.handle("list", {}, self.db_path)["tasks"]],
            [1, 2],
        )


if __name__ == "__main__":
    unittest.main()
