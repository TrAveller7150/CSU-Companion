"""CSU Companion 桌面入口。运行：py -3 main.py、--snapshot PATH 或 --demo"""

from __future__ import annotations

import argparse
from pathlib import Path


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "CSU Companion：本机 QQ 通知导入、任务确认与建议（中文桌面首版）；"
            "--snapshot 只读载入快照内存库，--demo 仅用于回归"
        )
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument(
        "--db",
        type=Path,
        default=None,
        help="SQLite 数据库路径；默认 %%LOCALAPPDATA%%/CSUCompanion/csu.sqlite3",
    )
    group.add_argument(
        "--demo",
        action="store_true",
        help="回归用演示模式：仅使用合成数据和内存库，禁用外部导入与 QQ 读取",
    )
    group.add_argument(
        "--snapshot",
        type=Path,
        default=None,
        metavar="PATH",
        help="只读载入本机 QQ 导出快照到独立内存库（非实时），禁用外部导入与 QQ 读取",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    from csu_companion.ui import run

    return run(db_path=args.db, demo=args.demo, snapshot_path=args.snapshot)


if __name__ == "__main__":
    raise SystemExit(main())
