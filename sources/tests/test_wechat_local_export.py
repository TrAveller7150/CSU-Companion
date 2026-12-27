"""Synthetic-only tests for the read-only WeChat local-history PoC.

Run with the workspace environment:
    tools/nh-local-env/Scripts/python.exe -B -m unittest discover -s csu/sources/tests -p "test_wechat_local_export.py"

No test here scans real WeChat memory, opens the real WeChat data directory, or
contains real chat text.  Constructed SQLite files stand in for the decrypted
databases; key discovery/decryption is injected as a trivial callback.
"""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path

import zstandard

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import wechat_local_export as wx  # noqa: E402
from noticehub.receivers import wechat_receiver as wr  # noqa: E402


TZ = timezone(timedelta(hours=8))
T = int(datetime(2026, 12, 20, 9, 0, 0, tzinfo=TZ).timestamp())
GROUP = "424242@chatroom"
OTHER_GROUP = "999999@chatroom"
SENDERS = [(10, "wxid_teacher"), (11, "wxid_student"), (19, "")]
KEYS_BY_NAME = {
    "contact.db": b"contact-key-0000000000000000000001",
    "message_resource.db": b"resource-key-00000000000000000001",
    "message_0.db": b"message-0-key-0000000000000000001",
    "message_1.db": b"message-1-key-0000000000000000001",
}
RESOURCE_STEM = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"
CONTACTS = [
    (GROUP, "合成课程群", ""),
    (OTHER_GROUP, "合成其他群", ""),
    ("wxid_teacher", "老师", "王老师"),
    ("wxid_student", "同学甲", ""),
]


def _zstd(text: str) -> bytes:
    return zstandard.ZstdCompressor().compress(text.encode("utf-8"))


def _image_xml(md5: str = "abc123", length: int = 10) -> str:
    return (
        '<msg><img aeskey="ignored" md5="%s" length="%d" '
        'cdnthumbwidth="120" cdnthumbheight="80" hdlength="999"></img></msg>'
        % (md5, length)
    )


def _announcement_xml() -> str:
    return (
        "<msg><appmsg><type>87</type><title>公告标题</title>"
        "<textannouncement><![CDATA[课程群公告：下周一交实验报告]]></textannouncement>"
        "<announcement><![CDATA[<group_notice_item><datalist>"
        '<dataitem datatype="1"><datadesc>备用公告正文</datadesc></dataitem>'
        "</datalist></group_notice_item>]]></announcement>"
        "</appmsg></msg>"
    )


def _file_xml(name: str = "实验指导书.pdf", size: int = 1234) -> str:
    return (
        "<msg><appmsg><type>6</type><title>%s</title><appattach>"
        "<totallen>%d</totallen><fileext>pdf</fileext><aeskey>ignored</aeskey>"
        "</appattach></appmsg></msg>" % (name, size)
    )


def _join_system_xml() -> str:
    return (
        "<sysmsg type=\"sysmsgtemplate\"><sysmsgtemplate>"
        "<content_template type=\"tmpl_type_profile\"><plain><![CDATA[]]></plain>"
        "<template><![CDATA[\"$username$\"邀请\"$names$\"加入了群聊]]></template>"
        "<link_list>"
        '<link name="username" type="link_profile"><memberlist><member>'
        "<username><![CDATA[wxid_teacher]]></username>"
        "<nickname><![CDATA[老师]]></nickname>"
        "</member></memberlist></link>"
        '<link name="names" type="link_profile"><memberlist><member>'
        "<username><![CDATA[wxid_student]]></username>"
        "<nickname><![CDATA[同学甲]]></nickname>"
        "</member></memberlist><separator><![CDATA[、]]></separator></link>"
        "</link_list></content_template></sysmsgtemplate></sysmsg>"
    )


def _quote_xml() -> str:
    import html

    return (
        "<msg><appmsg><type>57</type><title>收到，谢谢</title>"
        "<refermsg><chatusr>wxid_teacher</chatusr><type>49</type>"
        f"<createtime>{T + 4}</createtime><displayname>老师</displayname>"
        f"<svrid>900000005</svrid><content>{html.escape(_announcement_xml())}</content>"
        "</refermsg></appmsg></msg>"
    )


def _forward_xml() -> str:
    return (
        "<msg><appmsg><type>19</type><title>聊天记录</title><recorditem><![CDATA["
        "<recordinfo><datalist><dataitem>"
        "<dataname>甲</dataname><datatitle>子消息A</datatitle>"
        "<datadesc>子内容A</datadesc><datatime>%d</datatime>"
        "</dataitem></datalist></recordinfo>]]></recorditem></appmsg></msg>" % (T + 10)
    )


def _row(
    local_id: int,
    local_type: int,
    ts: int,
    content: str | bytes,
    *,
    sender: int = 10,
    server_id: int | None = None,
) -> tuple:
    payload = content.encode("utf-8") if isinstance(content, str) else content
    return (
        local_id,
        server_id if server_id is not None else 9_000_000_000 + local_id,
        local_type,
        sender,
        ts,
        payload,
    )


def _write_message_db(path: Path, rows_by_group: dict[str, list[tuple]], senders=SENDERS) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path)
    try:
        for group_id, rows in rows_by_group.items():
            table = wr.message_table_name(group_id)
            connection.execute(
                f'CREATE TABLE "{table}" (local_id INTEGER, server_id INTEGER, '
                "local_type INTEGER, real_sender_id INTEGER, create_time INTEGER, "
                "message_content BLOB)"
            )
            connection.executemany(f'INSERT INTO "{table}" VALUES (?, ?, ?, ?, ?, ?)', rows)
        connection.execute("CREATE TABLE Name2Id (user_name TEXT)")
        connection.executemany("INSERT INTO Name2Id (rowid, user_name) VALUES (?, ?)", senders)
        connection.commit()
    finally:
        connection.close()


def _write_contact_db(path: Path, contacts=CONTACTS) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path)
    try:
        connection.execute(
            "CREATE TABLE contact (id INTEGER PRIMARY KEY, username TEXT, "
            "nick_name TEXT, remark TEXT, alias TEXT)"
        )
        connection.executemany(
            "INSERT INTO contact (username, nick_name, remark) VALUES (?, ?, ?)",
            contacts,
        )
        connection.commit()
    finally:
        connection.close()


def _write_resource_db(path: Path, group_id: str, *, local_id: int, created: int,
                       server_id: int, stem: str, full_size: int, thumb_size: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path)
    try:
        connection.execute("CREATE TABLE ChatName2Id (user_name TEXT)")
        connection.execute("INSERT INTO ChatName2Id (user_name) VALUES (?)", (group_id,))
        connection.execute(
            "CREATE TABLE MessageResourceInfo (message_local_id INTEGER, "
            "message_create_time INTEGER, message_svr_id INTEGER, message_id INTEGER, "
            "message_local_type INTEGER, packed_info BLOB, chat_id INTEGER)"
        )
        connection.execute(
            "CREATE TABLE MessageResourceDetail (message_id INTEGER, type INTEGER, "
            "size INTEGER, status INTEGER)"
        )
        packed = b"\x12\x22\x0a\x20" + stem.encode("ascii")
        connection.execute(
            "INSERT INTO MessageResourceInfo VALUES (?, ?, ?, ?, ?, ?, 1)",
            (local_id, created, server_id, 77, 3, packed),
        )
        connection.executemany(
            "INSERT INTO MessageResourceDetail VALUES (77, ?, ?, 1)",
            [(0x20001, full_size), (0x40001, thumb_size)],
        )
        connection.commit()
    finally:
        connection.close()


class Fixture:
    def __init__(self, tmp: str):
        self.root = Path(tmp) / "account"
        self.storage = self.root / "db_storage"
        self.storage.mkdir(parents=True)
        (self.storage / "message").mkdir()
        _write_contact_db(self.storage / "contact" / "contact.db")
        self.group_hash = hashlib.md5(GROUP.encode()).hexdigest()
        self.attach = self.root / "msg" / "attach" / self.group_hash / "2026-12" / "Img"
        self.attach.mkdir(parents=True)
        self.full_image = self.attach / (RESOURCE_STEM + ".dat")
        self.thumb_image = self.attach / (RESOURCE_STEM + "_t.dat")
        self.full_image.write_bytes(b"x" * 41)
        self.thumb_image.write_bytes(b"t" * 7)
        _write_resource_db(
            self.storage / "message" / "message_resource.db",
            GROUP,
            local_id=3,
            created=T + 2,
            server_id=9_000_000_003,
            stem=RESOURCE_STEM,
            full_size=41,
            thumb_size=7,
        )
        self.file = self.root / "msg" / "file" / "2026-12" / "实验指导书.pdf"
        self.file.parent.mkdir(parents=True)
        self.file.write_bytes(b"f" * 1234)

        s0 = [
            _row(1, 1, T + 0, _zstd("wxid_teacher:\n周末前交报告")),
            _row(2, 1, T + 1, "wxid_student:\n收到", sender=11),
            _row(3, 3, T + 2, "wxid_teacher:\n" + _image_xml()),
            _row(4, 49, T + 3, "wxid_teacher:\n" + _file_xml()),
            _row(5, 49, T + 4, "wxid_teacher:\n" + _announcement_xml()),
            _row(6, 10000, T + 5, GROUP + ":\n" + _join_system_xml(), sender=19),
            _row(
                7,
                10000,
                T + 6,
                'wxid_teacher:\n<sysmsg type="revokemsg"><revokemsg>'
                '<content>"老师" 撤回了一条消息</content></revokemsg></sysmsg>',
                sender=19,
            ),
            _row(8, 49, T + 7, "wxid_student:\n" + _quote_xml(), sender=11),
            _row(
                9,
                49,
                T + 8,
                "<msg><appmsg><type>62</type>"
                '<title>"${wxid_student}" 拍了拍 "王老师"</title>'
                "</appmsg></msg>",
                sender=19,
            ),
            _row(10, 49, T + 9, "wxid_teacher:\n" + _forward_xml()),
            _row(11, 34, T + 10, "wxid_student:\nvoice-bytes", sender=11),
            _row(12, 49, T + 11, "wxid_teacher:\n<msg><appmsg><type>33</type>"
                 "<title>小程序</title></appmsg></msg>"),
            _row(13, 1, T - 1, "wxid_teacher:\n范围外左侧"),
            _row(14, 1, T + 3600, "wxid_teacher:\n结束点不含"),
        ]
        other_rows = [_row(15, 1, T + 2, "wxid_teacher:\n其他群不应导出")]
        _write_message_db(
            self.storage / "message" / "message_0.db",
            {GROUP: s0, OTHER_GROUP: other_rows},
        )
        s1 = [_row(16, 1, T + 12, "wxid_teacher:\n第二个分片的消息")]
        _write_message_db(self.storage / "message" / "message_1.db", {GROUP: s1})

    def source(self, storage: Path | None = None, resolver_calls: list[str] | None = None):
        calls = resolver_calls if resolver_calls is not None else []

        def resolver(path: Path):
            name = Path(path).name
            calls.append(name)
            return KEYS_BY_NAME[name]

        def decryptor(path: Path, key: bytes):
            # Distinct per-database keys: accidentally reusing the first
            # shard's key (or the contact key) must fail this test loudly.
            if key != KEYS_BY_NAME[Path(path).name]:
                raise AssertionError("wrong per-database key passed to decryptor")
            return Path(path).read_bytes()

        return wx.WechatLocalSource(
            storage or self.storage,
            key_resolver=resolver,
            decryptor=decryptor,
        )


class DecodeHelpersTests(unittest.TestCase):
    def test_zstd_and_plain_content(self):
        self.assertEqual(wx.decode_content(_zstd("中文消息")), "中文消息")
        self.assertEqual(wx.decode_content("普通文本".encode("utf-8")), "普通文本")
        self.assertEqual(wx.decode_content(None), "")

    def test_strip_sender_prefix_only(self):
        self.assertEqual(wx._strip_prefix("wxid_a:\n正文:\n第二行", ("wxid_a",)), "正文:\n第二行")
        self.assertEqual(wx._strip_prefix("wxid_other:\n正文", ("wxid_a",)), "正文")
        self.assertEqual(wx._strip_prefix("正文 wxid_a:\n", ("wxid_a",)), "正文 wxid_a:\n")

    def test_system_templates_and_recall(self):
        text, meta = wx.render_system_text(_join_system_xml())
        self.assertEqual(text, '"老师"邀请"同学甲"加入了群聊')
        self.assertEqual(meta, {})
        recalled, meta = wx.render_system_text(
            '<sysmsg type="revokemsg"><revokemsg><content>"同学甲" 撤回了一条消息'
            "</content></revokemsg></sysmsg>"
        )
        self.assertEqual(recalled, '"同学甲" 撤回了一条消息')
        self.assertEqual(meta["event"], "recall")

    def test_quote_reference_summary(self):
        kind, text = wx._summarize_quoted(49, _announcement_xml())
        self.assertEqual(kind, "announcement")
        self.assertIn("课程群公告", text)

    def test_range_rules(self):
        start, end, explicit_end = wx.resolve_range(
            days=30, start=None, end=None, all_history=False, now=T
        )
        self.assertEqual(end, T + 1)
        self.assertEqual(start, T + 1 - 30 * 86400)
        self.assertFalse(explicit_end)
        start, end, explicit_end = wx.resolve_range(
            days=None,
            start="2026-12-01T00:00:00",
            end="2026-12-02T00:00:00+08:00",
            all_history=False,
            now=T,
        )
        self.assertEqual(start, int(datetime(2026, 12, 1, tzinfo=TZ).timestamp()))
        self.assertEqual(end - start, 86400)
        self.assertTrue(explicit_end)
        with self.assertRaises(ValueError):
            wx.resolve_range(days=3, start="2026-12-01", end=None, all_history=False, now=T)
        with self.assertRaises(ValueError):
            wx.resolve_range(
                days=None,
                start="2026-12-02T00:00:00+08:00",
                end="2026-12-01T00:00:00+08:00",
                all_history=False,
                now=T,
            )

    def test_message_fingerprint_detects_changes(self):
        first = {"message_id": "wechat:g:1", "content": "A", "content_hash": "x"}
        second = {"message_id": "wechat:g:1", "content": "B", "content_hash": "y"}
        self.assertNotEqual(wx._message_fingerprint(first), wx._message_fingerprint(second))

    def test_fingerprint_ignores_local_paths_and_display_names(self):
        base = {
            "message_id": "wechat:g:1", "timestamp": "2026-12-20T09:00:00+08:00",
            "sender_id": "wxid_demo", "sender_name": "旧昵称", "message_type": "image",
            "content": "[图片]",
            "attachments": [{"type": "image", "size": 10, "resource_stem": "a" * 32,
                             "local_path": r"C:\old\pic.dat", "decoded_path": r"C:\old\pic.png"}],
        }
        moved = deepcopy(base)
        moved["sender_name"] = "新昵称"
        moved["account_alias"] = "wechat-local"
        moved["attachments"][0]["local_path"] = r"D:\new\pic.dat"
        moved["attachments"][0]["decoded_path"] = r"D:\new\pic.png"
        self.assertEqual(wx._message_fingerprint(base), wx._message_fingerprint(moved))
        edited = deepcopy(base)
        edited["content"] = "改过的内容"
        self.assertNotEqual(wx._message_fingerprint(base), wx._message_fingerprint(edited))

    def test_resource_stem_from_packed_info(self):
        packed = b"\x12\x22\x0a\x20" + RESOURCE_STEM.encode("ascii")
        self.assertEqual(wx.resource_stem_from_packed_info(packed), RESOURCE_STEM)
        self.assertIsNone(wx.resource_stem_from_packed_info(b"not protobuf"))
        self.assertIsNone(wx.resource_stem_from_packed_info(None))


class RealShapeFixtureTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.fx = Fixture(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def test_lists_and_selects_group_exactly(self):
        source = self.fx.source()
        groups = {item["id"]: item["name"] for item in source.list_groups()}
        self.assertEqual(groups[GROUP], "合成课程群")
        self.assertEqual(source.select_group("合成课程群"), (GROUP, "合成课程群"))
        self.assertEqual(source.select_group(GROUP), (GROUP, "合成课程群"))
        with self.assertRaises(wx.GroupSelectionError):
            source.select_group("合成")

    def test_multi_shard_full_range_and_normalisation(self):
        calls: list[str] = []
        source = self.fx.source(resolver_calls=calls)
        outcome = source.scan_once("合成课程群", T, T + 3600)
        self.assertEqual(len(outcome["messages"]), 13)
        self.assertEqual(outcome["stats"]["source_rows_in_range"], 13)
        self.assertEqual(outcome["stats"]["by_type"], {
            "announcement": 1, "file": 1, "forward": 1, "image": 1,
            "other": 1, "system": 3, "text": 4, "voice": 1,
        })
        self.assertEqual(outcome["group_name"], "合成课程群")
        self.assertEqual(set(calls), {
            "contact.db", "message_resource.db", "message_0.db", "message_1.db",
        })

        by_server = {message["server_id"]: message for message in outcome["messages"]}
        self.assertIn("9000000001", by_server)
        text = by_server["9000000001"]
        self.assertEqual(text["message_id"], f"wechat:{GROUP}:9000000001")
        self.assertEqual(text["content"], "周末前交报告")
        self.assertEqual(text["sender_name"], "王老师")
        self.assertEqual(text["timestamp"], wx.epoch_to_iso(T))
        self.assertEqual(text["message_type"], "text")
        self.assertEqual(by_server["9000000002"]["content"], "收到")
        self.assertEqual(by_server["9000000002"]["sender_name"], "同学甲")

        image = by_server["9000000003"]
        self.assertEqual(image["message_type"], "image")
        self.assertEqual(image["content"], "[图片]")
        self.assertEqual(image["attachments"][0]["size"], 10)
        self.assertEqual(image["attachments"][0]["resource_stem"], RESOURCE_STEM)
        self.assertEqual(image["attachments"][0]["local_path"], str(self.fx.full_image))
        self.assertEqual(image["attachments"][0]["thumbnail_path"], str(self.fx.thumb_image))
        self.assertEqual(image["attachments"][0]["local_size"], 41)
        self.assertEqual(image["attachments"][0]["thumbnail_size"], 7)
        self.assertTrue(image["attachments"][0]["encrypted"])
        self.assertTrue(image["attachments"][0]["available"])

        file_message = by_server["9000000004"]
        self.assertEqual(file_message["message_type"], "file")
        self.assertEqual(file_message["content"], "[文件] 实验指导书.pdf")
        self.assertEqual(file_message["attachments"][0]["name"], "实验指导书.pdf")
        self.assertEqual(file_message["attachments"][0]["local_path"], str(self.fx.file))

        announcement = by_server["9000000005"]
        self.assertEqual(announcement["message_type"], "announcement")
        self.assertEqual(announcement["content"], "课程群公告：下周一交实验报告")

        join = by_server["9000000006"]
        self.assertEqual(join["message_type"], "system")
        self.assertEqual(join["sender_id"], "system")
        self.assertEqual(join["content"], '"老师"邀请"同学甲"加入了群聊')

        recall = by_server["9000000007"]
        self.assertEqual(recall["message_type"], "system")
        self.assertEqual(recall["event"], "recall")
        self.assertIn("撤回", recall["content"])

        quote = by_server["9000000008"]
        self.assertEqual(quote["message_type"], "text")
        self.assertEqual(quote["content"], "收到，谢谢")
        self.assertEqual(quote["quoted_message"]["message_type"], "announcement")
        self.assertEqual(quote["quoted_message"]["content"], "课程群公告：下周一交实验报告")
        self.assertEqual(quote["quoted_message"]["sender_name"], "老师")

        pat = by_server["9000000009"]
        self.assertEqual(pat["message_type"], "system")
        self.assertEqual(pat["sender_id"], "system")
        self.assertIn("同学甲", pat["content"])
        self.assertNotIn("${", pat["content"])

        forward = by_server["9000000010"]
        self.assertEqual(forward["message_type"], "forward")
        self.assertIn("聊天记录", forward["content"])
        self.assertEqual(forward["forwarded_messages"][0]["content"], "子内容A")
        self.assertEqual(forward["forwarded_messages"][0]["timestamp"], wx.epoch_to_iso(T + 10))

        voice = by_server["9000000011"]
        self.assertEqual(voice["message_type"], "voice")
        self.assertEqual(voice["content"], "[语音]")

        other = by_server["9000000012"]
        self.assertEqual(other["message_type"], "other")
        self.assertEqual(other["content"], "小程序")

        self.assertEqual(by_server["9000000016"]["content"], "第二个分片的消息")

    def test_time_range_is_start_inclusive_end_exclusive(self):
        source = self.fx.source()
        outcome = source.scan_once("合成课程群", T + 2, T + 5)
        self.assertEqual(
            [item["server_id"] for item in outcome["messages"]],
            ["9000000003", "9000000004", "9000000005"],
        )
        self.assertEqual(outcome["stats"]["source_rows_in_range"], 3)

    def test_other_group_not_exported(self):
        source = self.fx.source()
        # The other group's table is in the same shard; selecting the normal
        # target table must never read it.
        outcome = source.scan_once(GROUP, T, T + 3600)
        self.assertNotIn("其他群不应导出", json.dumps(outcome, ensure_ascii=False))

    def test_missing_group_and_bad_range(self):
        source = self.fx.source()
        with self.assertRaises(wx.GroupSelectionError):
            source.scan_once("不存在的群", T, T + 10)
        with self.assertRaises(ValueError):
            source.scan_once("合成课程群", T + 1, T + 1)


class IncrementalStateTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        self.fx = Fixture(self._tmp.name)
        self.out = self.root / "private" / "snapshot.json"
        self.new_out = self.root / "private" / "new.jsonl"
        self.state = self.root / "private" / "state.json"
        self.runner = wx.ExportRunner(
            self.fx.source(), group="合成课程群", out=self.out, state=self.state, new_out=self.new_out
        )

    def _lines(self) -> list[dict]:
        if not self.new_out.exists():
            return []
        return [json.loads(line) for line in self.new_out.read_text(encoding="utf-8").splitlines() if line]

    def test_first_run_then_replay_then_new_then_restart(self):
        first = self.runner.one_shot(start=T, end=T + 3600)
        self.assertEqual(first["new_count"], 13)
        self.assertEqual(first["changed_count"], 0)
        self.assertEqual(len(self._lines()), 13)
        snapshot = json.loads(self.out.read_text(encoding="utf-8"))
        self.assertEqual(snapshot["schema"], wx.SNAPSHOT_SCHEMA)
        self.assertEqual(snapshot["coverage"]["state"], "unverified")
        self.assertEqual(snapshot["range"]["end_epoch_exclusive"], T + 3600)

        replay = self.runner.one_shot(start=T, end=T + 3600)
        self.assertEqual((replay["new_count"], replay["changed_count"], replay["appended"]), (0, 0, 0))
        self.assertEqual(len(self._lines()), 13)

        # A message arriving after the first run is seen exactly once even if the
        # database is scanned again; the state survives a new runner instance.
        db = self.fx.storage / "message" / "message_0.db"
        connection = sqlite3.connect(db)
        connection.execute(
            f'INSERT INTO "{wr.message_table_name(GROUP)}" VALUES (?, ?, ?, ?, ?, ?)',
            _row(17, 1, T + 20, "wxid_student:\n运行中新增", sender=11),
        )
        connection.commit()
        connection.close()

        restarted = wx.ExportRunner(
            self.fx.source(), group="合成课程群", out=self.out, state=self.state, new_out=self.new_out
        )
        after = restarted.one_shot(start=T, end=T + 3600)
        self.assertEqual((after["new_count"], after["changed_count"], after["appended"]), (1, 0, 1))
        self.assertEqual(len(self._lines()), 14)
        self.assertEqual(self._lines()[-1]["content"], "运行中新增")

        again = restarted.one_shot(start=T, end=T + 3600)
        self.assertEqual((again["new_count"], again["appended"]), (0, 0))
        self.assertEqual(len(self._lines()), 14)

    def test_changed_message_is_reemitted_once(self):
        self.runner.one_shot(start=T, end=T + 3600)
        db = self.fx.storage / "message" / "message_0.db"
        connection = sqlite3.connect(db)
        connection.execute(
            f'UPDATE "{wr.message_table_name(GROUP)}" SET message_content=? WHERE local_id=1',
            (_zstd("wxid_teacher:\n更正：周一交报告"),),
        )
        connection.commit()
        connection.close()
        changed = self.runner.one_shot(start=T, end=T + 3600)
        self.assertEqual((changed["new_count"], changed["changed_count"], changed["appended"]), (0, 1, 1))
        lines = self._lines()
        self.assertEqual(lines[-1]["message_id"], f"wechat:{GROUP}:9000000001")
        self.assertEqual(lines[-1]["content"], "更正：周一交报告")
        self.assertEqual(len(lines), 14)
        self.assertEqual(self.runner.one_shot(start=T, end=T + 3600)["appended"], 0)

    def test_state_refuses_other_group(self):
        self.runner.one_shot(start=T, end=T + 3600)
        other = wx.ExportRunner(
            self.fx.source(), group=OTHER_GROUP, out=self.out, state=self.state, new_out=self.new_out
        )
        with self.assertRaises(wx.WechatLocalError):
            other.one_shot(start=T, end=T + 3600)

    def test_state_refuses_other_account_alias(self):
        self.runner.one_shot(start=T, end=T + 3600)
        other = wx.ExportRunner(
            self.fx.source(), group="合成课程群", out=self.out, state=self.state,
            new_out=self.new_out, account_alias="another-account",
        )
        with self.assertRaises(wx.WechatLocalError):
            other.one_shot(start=T, end=T + 3600)
        state = json.loads(self.state.read_text(encoding="utf-8"))
        self.assertEqual(state["account_alias"], "wechat-local")
        self.assertTrue(all(m.get("account_alias") == "wechat-local"
                            for m in self._lines()))

    def test_existing_feed_deduplicates_if_state_was_lost(self):
        self.runner.one_shot(start=T, end=T + 3600)
        self.state.unlink()
        again = self.runner.one_shot(start=T, end=T + 3600)
        self.assertEqual(again["new_count"], 13)
        self.assertEqual(again["appended"], 0)
        self.assertEqual(len(self._lines()), 13)


if __name__ == "__main__":
    unittest.main()
