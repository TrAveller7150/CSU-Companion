"""Offline decryption of WeChat 4.x V2 ``.dat`` image files.

Verified against WeChat 4.2.1.57 on the test machine (2026-12-25).  This only
operates on files already present in the user's own WeChat attachment cache;
it performs no network access and writes decoded copies only where the caller
asks.  The AES primitive is Notice Hub's Windows CNG wrapper (``_BCryptAES``);
no extra crypto package is required.

Layout observed for the tested version::

    [6B 07 08 56 32 08 07] [u32le aes_size] [u32le xor_size] [1B 01]
    [aes_size bytes, AES-128-ECB]
    [16B marker 1f39c0af86c09205eec36a1e3767dd84]
    [xor_size bytes, one-byte XOR]

The decrypted payload may be JPEG/PNG or a ``wxgf`` HEVC container.  ``wxgf``
needs an external ffmpeg to become an OCR-ready image; thumbnails are ordinary
JPEGs.  See ``docs/30-微信本地历史消息只读PoC.md`` for the real verification
counts and references.
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Optional

_ROOT = Path(__file__).resolve().parents[2]
_NH_ROOT = _ROOT / "tools" / "notice-hub"
if str(_NH_ROOT) not in sys.path:
    sys.path.insert(0, str(_NH_ROOT))

from noticehub.receivers.dingtalk_receiver import _BCryptAES


V2_SIG = b"\x07\x08V2\x08\x07"
V2_MARKER16 = bytes.fromhex("1f39c0af86c09205eec36a1e3767dd84")
V2_HEADER_LEN = 15
IMAGE_HEADS = (b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n", b"RIFF", b"wxgf", b"GIF87a", b"GIF89a")
_KVCOMM_CODE_RE = re.compile(r"^key_(\d+)_")


def parse_v2(data: bytes) -> dict[str, int]:
    """Structurally validate a complete V2 ``.dat`` and return its offsets."""
    if len(data) < V2_HEADER_LEN + 16:
        raise ValueError("文件太短，不是完整的 V2 .dat")
    if data[:6] != V2_SIG:
        raise ValueError("不是 V2 .dat（文件头不匹配）")
    aes_size, xor_size = int.from_bytes(data[6:10], "little"), int.from_bytes(data[10:14], "little")
    aligned = (aes_size + 15) & ~15
    expected = V2_HEADER_LEN + aligned + 16 + xor_size
    if expected != len(data):
        raise ValueError(f"V2 长度不匹配：文件 {len(data)}，按头部应为 {expected}")
    marker_off = V2_HEADER_LEN + aligned
    if data[marker_off:marker_off + 16] != V2_MARKER16:
        raise ValueError("V2 标记不匹配，文件可能损坏或被截断")
    return {
        "aes_size": aes_size,
        "aligned_aes": aligned,
        "xor_size": xor_size,
        "marker_off": marker_off,
    }


def aes_ecb_decrypt(key: bytes, ciphertext: bytes) -> bytes:
    """AES-128-ECB via Windows CNG; accepts any 16-byte-aligned length."""
    if len(key) != 16 or len(ciphertext) % 16:
        raise ValueError("AES key / ciphertext length invalid")
    engine = _BCryptAES(key)
    try:
        out = bytearray()
        for offset in range(0, len(ciphertext), 4096):
            chunk = ciphertext[offset:offset + 4096]
            out += engine.decrypt(chunk + b"\0" * (4096 - len(chunk)))[:len(chunk)]
        return bytes(out)
    finally:
        engine.close()


def decrypt_v2(data: bytes, aes_key: bytes, xor_key: int) -> bytes:
    """Decrypt one complete V2 file: AES-ECB front + XOR tail; skip marker."""
    header = parse_v2(data)
    ciphertext = data[V2_HEADER_LEN:header["marker_off"]]
    xor_part = data[header["marker_off"] + 16:]
    return aes_ecb_decrypt(aes_key, ciphertext) + bytes(byte ^ (xor_key & 0xFF) for byte in xor_part)


def derive_key_material(code: int | str, wxid: str) -> tuple[bytes, int]:
    """Observed local derivation: md5(code + wxid)[:16] ASCII, XOR = code & 0xff."""
    code_text = str(code)
    aes_key = hashlib.md5((code_text + wxid).encode("utf-8")).hexdigest()[:16].encode("ascii")
    return aes_key, int(code) & 0xFF


def kvcomm_codes(appdata: Optional[Path] = None) -> list[int]:
    """Numeric codes from WeChat's local kvcomm key-statistic filenames."""
    base = appdata or Path(os.environ.get("APPDATA", ""))
    roots = [base / "Tencent" / "xwechat"]
    old = base / "Tencent" / "WeChat"
    if old.is_dir():
        roots.append(old)
    codes: set[int] = set()
    for root in roots:
        if not root.is_dir():
            continue
        for path in root.rglob("key_*_*.statistic"):
            match = _KVCOMM_CODE_RE.match(path.name)
            if match:
                codes.add(int(match.group(1)))
    return sorted(codes)


def wxid_candidates(account_dir: Path) -> list[str]:
    name = account_dir.name
    candidates = [name]
    if "_" in name:
        candidates.append(name.rsplit("_", 1)[0])
    return list(dict.fromkeys(candidates))


def looks_like_image(block: bytes) -> bool:
    return any(block.startswith(head) for head in IMAGE_HEADS)


def find_key(
    sample_v2: bytes,
    account_dir: Path,
    appdata: Optional[Path] = None,
) -> Optional[tuple[bytes, int, int, str]]:
    """Derive and validate the account's image key from local files only.

    The first AES block is checked against image magic, so wrong candidates are
    rejected before any full image is decrypted.  No key is written to disk.
    """
    try:
        parse_v2(sample_v2)
    except ValueError:
        return None
    first_block = sample_v2[V2_HEADER_LEN:V2_HEADER_LEN + 16]
    for code in kvcomm_codes(appdata):
        for wxid in wxid_candidates(account_dir):
            aes_key, xor_key = derive_key_material(code, wxid)
            if looks_like_image(aes_ecb_decrypt(aes_key, first_block)):
                return aes_key, xor_key, code, wxid
    return None


def wxgf_annexb(plain: bytes) -> bytes:
    """Return the HEVC Annex-B payload from a ``wxgf`` container."""
    if not plain.startswith(b"wxgf"):
        return plain
    position = plain.find(b"\x00\x00\x00\x01")
    while position != -1:
        if plain[position + 4:position + 6] == b"\x40\x01":
            return plain[position:]
        position = plain.find(b"\x00\x00\x00\x01", position + 1)
    return plain


def detect_format(plain: bytes) -> str:
    if plain[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if plain[:4] == b"wxgf":
        return "wxgf"
    if plain[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if plain[:4] == b"RIFF":
        return "webp"
    if plain[:3] == b"GIF":
        return "gif"
    return "unknown"


def find_ffmpeg(explicit: Optional[str] = None) -> Optional[str]:
    """Locate an explicitly supplied or PATH-available ffmpeg (never downloaded)."""
    candidates = [explicit, os.environ.get("CSU_FFMPEG"), shutil.which("ffmpeg")]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return str(candidate)
    return None


def _image_size(path: Path) -> Optional[tuple[int, int]]:
    try:
        from PIL import Image

        with Image.open(path) as image:
            image.load()
            return image.size
    except Exception:  # noqa: BLE001 - optional verification only
        return None


def _write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        temp.write_bytes(data)
        os.replace(temp, path)
    finally:
        if temp.exists():
            temp.unlink(missing_ok=True)


def save_plain_image(plain: bytes, destination_stem: Path) -> Optional[dict]:
    """Write a decrypted JPEG/PNG/WebP/GIF; return format/size metadata."""
    fmt = detect_format(plain)
    extensions = {"jpeg": ".jpg", "png": ".png", "webp": ".webp", "gif": ".gif"}
    if fmt not in extensions:
        return None
    destination = destination_stem.with_suffix(extensions[fmt])
    _write_atomic(destination, plain)
    size = _image_size(destination)
    result = {
        "path": str(destination),
        "format": fmt,
        "size": destination.stat().st_size,
    }
    if size:
        result["width"], result["height"] = size
    return result


def convert_wxgf(plain: bytes, destination_stem: Path, ffmpeg: str) -> Optional[dict]:
    """Convert a WXGF/HEVC payload to a PNG using a local ffmpeg.

    The WXGF container carries two frames on the tested version: a white alpha
    frame and the colour image.  We transcode both and keep the last non-empty
    frame as the full-size image.
    """
    annexb = wxgf_annexb(plain)
    with tempfile.TemporaryDirectory(prefix="csu-wxgf-") as temp_dir:
        temp = Path(temp_dir)
        source = temp / "frame.hevc"
        source.write_bytes(annexb)
        pattern = temp / "frame_%d.png"
        command = [
            ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
            "-f", "hevc", "-i", str(source),
            "-vsync", "0", "-pix_fmt", "rgb24", str(pattern),
        ]
        creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            completed = subprocess.run(
                command, capture_output=True, timeout=60, creationflags=creation_flags,
            )
        except (OSError, subprocess.SubprocessError):
            return None
        if completed.returncode != 0:
            return None
        frames = sorted(temp.glob("frame_*.png"))
        if not frames:
            return None
        chosen: Optional[Path] = None
        best_area = -1
        for frame in frames:
            size = _image_size(frame)
            if size and size[0] * size[1] > best_area:
                # The alpha frame is the same dimensions on this version; using
                # a non-white check avoids returning it when order changes.
                try:
                    from PIL import Image, ImageStat

                    with Image.open(frame) as image:
                        stat = ImageStat.Stat(image.convert("L"))
                        if max(stat.mean) > 250 and min(stat.stddev) < 1:
                            continue
                except Exception:  # noqa: BLE001
                    pass
                chosen = frame
                best_area = size[0] * size[1]
        if chosen is None:
            return None
        destination = destination_stem.with_suffix(".png")
        destination.parent.mkdir(parents=True, exist_ok=True)
        temp_destination = destination.with_name(f".{destination.name}.{os.getpid()}.tmp")
        try:
            shutil.copyfile(chosen, temp_destination)
            os.replace(temp_destination, destination)
        finally:
            if temp_destination.exists():
                temp_destination.unlink(missing_ok=True)
        size = _image_size(destination)
        result: dict = {
            "path": str(destination),
            "format": "png",
            "size": destination.stat().st_size,
            "transcoded_from": "wxgf",
        }
        if size:
            result["width"], result["height"] = size
        return result


def decode_image_file(
    dat_path: Path,
    *,
    aes_key: bytes,
    xor_key: int,
    destination_stem: Path,
    ffmpeg: Optional[str] = None,
) -> dict:
    """Decrypt one .dat into an OCR-ready image where possible.

    Returns metadata; never raises for an individual malformed image except when
    reading the file itself fails.
    """
    data = dat_path.read_bytes()
    try:
        plain = decrypt_v2(data, aes_key, xor_key)
    except Exception as error:  # noqa: BLE001
        return {"ok": False, "error": f"解密失败：{error}"}
    fmt = detect_format(plain)
    if fmt == "wxgf":
        if not ffmpeg:
            fallback = destination_stem.with_suffix(".wxgf")
            _write_atomic(fallback, wxgf_annexb(plain))
            return {
                "ok": False,
                "format": "wxgf",
                "plain_path": str(fallback),
                "needs_transcode": True,
                "error": "完整图为 wxgf/HEVC；需要 ffmpeg 才能转成 OCR 可读图片",
            }
        result = convert_wxgf(plain, destination_stem, ffmpeg)
        if result is None:
            return {"ok": False, "format": "wxgf", "needs_transcode": True, "error": "ffmpeg 转码失败"}
        result["ok"] = True
        return result
    saved = save_plain_image(plain, destination_stem)
    if saved is None:
        return {"ok": False, "format": fmt, "error": f"不支持的图片格式：{fmt}"}
    saved["ok"] = True
    return saved
