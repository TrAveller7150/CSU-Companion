"""Synthetic unit tests for WeChat V2 image container helpers."""

from __future__ import annotations

import io
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import wechat_media as media  # noqa: E402


def v2_blob(aes_size: int = 16, xor_size: int = 5, *, marker: bytes = media.V2_MARKER16) -> bytes:
    aligned = (aes_size + 15) & ~15
    return (
        media.V2_SIG
        + struct.pack("<II", aes_size, xor_size)
        + b"\x01"
        + b"A" * aligned
        + marker
        + b"x" * xor_size
    )


def jpeg_bytes(width: int = 12, height: int = 8) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), (20, 100, 200)).save(buffer, format="JPEG")
    return buffer.getvalue()


class V2Tests(unittest.TestCase):
    def test_parse_valid_and_reject_malformed(self):
        blob = v2_blob(16, 5)
        header = media.parse_v2(blob)
        self.assertEqual(header["aes_size"], 16)
        self.assertEqual(header["xor_size"], 5)
        self.assertEqual(header["marker_off"], 15 + 16)
        with self.assertRaises(ValueError):
            media.parse_v2(b"not a v2 file")
        with self.assertRaises(ValueError):
            media.parse_v2(blob[:-1])
        bad_marker = v2_blob(16, 5, marker=b"\0" * 16)
        with self.assertRaises(ValueError):
            media.parse_v2(bad_marker)

    def test_format_detection_and_annexb(self):
        self.assertEqual(media.detect_format(jpeg_bytes()), "jpeg")
        self.assertEqual(media.detect_format(b"\x89PNG\r\n\x1a\n" + b"x"), "png")
        self.assertEqual(media.detect_format(b"wxgf" + b"x"), "wxgf")
        annexb = b"\x00\x00\x00\x01\x40\x01" + b"vps" + b"\x00\x00\x00\x01\x42\x01" + b"sps"
        payload = b"wxgf" + b"prefix" + annexb
        self.assertEqual(media.wxgf_annexb(payload), annexb)
        self.assertEqual(media.wxgf_annexb(b"plain"), b"plain")

    def test_key_material_shape(self):
        aes_key, xor = media.derive_key_material(12345, "wxid_demo")
        self.assertEqual(len(aes_key), 16)
        self.assertEqual(xor, 12345 & 0xFF)
        self.assertTrue(aes_key.isalnum())
        self.assertEqual(media.wxid_candidates(Path("wxid_abc_2a5b")), ["wxid_abc_2a5b", "wxid_abc"])

    def test_find_key_rejects_non_v2(self):
        self.assertIsNone(media.find_key(b"not-v2", Path("wxid_demo")))

    def test_decode_image_file_with_stubbed_cipher(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "x.dat"
            source.write_bytes(b"ciphertext")
            expected = jpeg_bytes(12, 8)
            with patch.object(media, "decrypt_v2", return_value=expected):
                result = media.decode_image_file(
                    source,
                    aes_key=b"0123456789abcdef",
                    xor_key=0x79,
                    destination_stem=Path(tmp) / "out" / "image",
                )
            self.assertTrue(result["ok"])
            self.assertEqual(result["format"], "jpeg")
            self.assertEqual((result["width"], result["height"]), (12, 8))
            self.assertEqual(Path(result["path"]).read_bytes(), expected)

    def test_save_plain_image_keeps_png(self):
        buffer = io.BytesIO()
        Image.new("RGB", (9, 7), (1, 2, 3)).save(buffer, format="PNG")
        with tempfile.TemporaryDirectory() as tmp:
            result = media.save_plain_image(buffer.getvalue(), Path(tmp) / "pic")
            self.assertTrue(result["path"].endswith(".png"))
            self.assertEqual((result["width"], result["height"]), (9, 7))

    def test_decode_wxgf_without_ffmpeg_reports_need(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "x.dat"
            source.write_bytes(b"ciphertext")
            with patch.object(media, "decrypt_v2", return_value=b"wxgf" + b"payload"):
                result = media.decode_image_file(
                    source,
                    aes_key=b"0123456789abcdef",
                    xor_key=0x79,
                    destination_stem=Path(tmp) / "out" / "image",
                    ffmpeg=None,
                )
            self.assertFalse(result["ok"])
            self.assertTrue(result["needs_transcode"])
            self.assertEqual(result["format"], "wxgf")
            self.assertTrue(Path(result["plain_path"]).is_file())


if __name__ == "__main__":
    unittest.main()
