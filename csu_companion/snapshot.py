"""只读载入本机 QQ 导出快照到独立内存库。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from . import domain, storage


def load_snapshot_package(path: str | Path) -> dict[str, Any]:
    """严格校验快照文件；文件不存在时报错，不做任何回退。"""
    source = Path(path)
    if not source.is_file():
        raise FileNotFoundError(f"快照文件不存在：{source}")
    return domain.load_package_file(source)


def import_snapshot(
    conn: Any, path: str | Path, now: int | None = None
) -> storage.ImportResult:
    """只读快照源文件，复用严格导入写入调用方提供的独立内存库。"""
    package = load_snapshot_package(path)
    return storage.import_package(conn, package, now=now)
