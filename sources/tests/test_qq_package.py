"""QQ 导出协议回归测试。"""
import copy
import hashlib
import unittest

from sources import qq_package as domain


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


class PackageTests(unittest.TestCase):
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
