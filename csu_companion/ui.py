"""Windows 中文 Tkinter 桌面界面。"""

from __future__ import annotations

import json
import queue
import sys
import threading
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import tkinter as tk
from tkinter import filedialog, messagebox, ttk

from . import demo as demo_data, domain, qq_source, snapshot, storage


KIND_LABELS = {"homework": "作业", "exam": "考试", "postponement": "延期"}
CANDIDATE_STATUS_LABELS = {
    "pending": "待确认",
    "confirmed": "已确认",
    "dismissed": "已忽略",
}
TASK_STATUS_LABELS = {"pending": "未完成", "done": "已完成"}
HISTORY_EVENT_LABELS = {
    "created": "创建",
    "updated": "编辑",
    "postponed": "延期",
    "completed": "完成",
    "reopened": "恢复未完成",
}


def _one_line(text: Any) -> str:
    return " ".join(str(text or "").splitlines())


def _fmt_number(value: Any) -> str:
    try:
        return f"{float(value):g}"
    except (TypeError, ValueError):
        return str(value or "")


class TaskFormDialog(tk.Toplevel):
    """人工确认候选或编辑任务时的字段表单。"""

    def __init__(
        self,
        parent: tk.Misc,
        title: str,
        initial: dict[str, Any] | None = None,
        *,
        evidence_readonly: bool = False,
    ) -> None:
        super().__init__(parent)
        self.title(title)
        self.resizable(True, True)
        self.result: dict[str, Any] | None = None
        self._evidence_readonly = evidence_readonly
        data = initial or {}

        self.course_var = tk.StringVar(value=str(data.get("course", "")))
        self.title_var = tk.StringVar(value=str(data.get("title", "")))
        self.deadline_var = tk.StringVar(value=str(data.get("deadline_text", "")))
        self.hours_var = tk.StringVar(value=_fmt_number(data.get("estimated_hours", "")))
        self.weight_var = tk.StringVar(value=_fmt_number(data.get("weight", "")))

        body = ttk.Frame(self, padding=12)
        body.pack(fill="both", expand=True)
        body.columnconfigure(1, weight=1)

        rows = (
            ("课程", self.course_var),
            ("任务标题", self.title_var),
            ("截止时间（YYYY-MM-DD HH:MM）", self.deadline_var),
            ("预估工时（小时）", self.hours_var),
            ("成绩权重（%，0-100）", self.weight_var),
        )
        self._first_entry: ttk.Entry | None = None
        for row, (label, variable) in enumerate(rows):
            ttk.Label(body, text=label).grid(
                row=row, column=0, sticky="w", padx=(0, 8), pady=4
            )
            entry = ttk.Entry(body, textvariable=variable, width=46)
            entry.grid(row=row, column=1, sticky="ew", pady=4)
            if self._first_entry is None:
                self._first_entry = entry

        evidence_row = len(rows)
        ttk.Label(body, text="原文证据").grid(
            row=evidence_row, column=0, sticky="nw", padx=(0, 8), pady=4
        )
        evidence_frame = ttk.Frame(body)
        evidence_frame.grid(row=evidence_row, column=1, sticky="nsew", pady=4)
        evidence_frame.columnconfigure(0, weight=1)
        body.rowconfigure(evidence_row, weight=1)
        self.evidence_text = tk.Text(
            evidence_frame,
            height=6,
            width=48,
            wrap="word",
            relief="solid",
            borderwidth=1,
        )
        evidence_scroll = ttk.Scrollbar(
            evidence_frame, orient="vertical", command=self.evidence_text.yview
        )
        self.evidence_text.configure(yscrollcommand=evidence_scroll.set)
        self.evidence_text.grid(row=0, column=0, sticky="nsew")
        evidence_scroll.grid(row=0, column=1, sticky="ns")
        self.evidence_text.insert("1.0", str(data.get("evidence", "")))
        if evidence_readonly:
            self.evidence_text.configure(state="disabled", background="#f2f2f2")

        button_row = ttk.Frame(body)
        button_row.grid(row=evidence_row + 1, column=0, columnspan=2, sticky="e", pady=(12, 0))
        ttk.Button(button_row, text="取消", command=self._cancel).pack(side="right")
        ttk.Button(button_row, text="保存", command=self._on_ok).pack(
            side="right", padx=(0, 8)
        )

        self.protocol("WM_DELETE_WINDOW", self._cancel)
        self.bind("<Escape>", lambda _event: self._cancel())
        self.after(50, self._focus)

    def _focus(self) -> None:
        try:
            if self._first_entry is not None and self.winfo_exists():
                self._first_entry.focus_set()
        except tk.TclError:
            pass

    def _on_ok(self) -> None:
        try:
            hours = float(self.hours_var.get().strip())
            weight = float(self.weight_var.get().strip())
            deadline = domain.parse_local_datetime(self.deadline_var.get())
            fields = domain.validate_task_fields(
                course=self.course_var.get(),
                title=self.title_var.get(),
                deadline=deadline,
                estimated_hours=hours,
                weight=weight,
                evidence=self.evidence_text.get("1.0", "end-1c"),
            )
        except (domain.ValidationError, ValueError) as exc:
            message = str(exc)
            if not message or message.startswith("could not convert"):
                message = "预估工时和成绩权重必须是数字。"
            messagebox.showwarning("输入有误", message, parent=self)
            return
        self.result = fields
        self.destroy()

    def _cancel(self) -> None:
        self.result = None
        self.destroy()

    def show(self) -> dict[str, Any] | None:
        self.transient(self.master)
        self.grab_set()
        self.wait_window(self)
        return self.result


class PostponeDialog(tk.Toplevel):
    """确认延期候选：必须选择一个已有任务。"""

    def __init__(
        self,
        parent: tk.Misc,
        candidate_text: str,
        suggested_deadline: int | None,
        tasks: list[dict[str, Any]],
    ) -> None:
        super().__init__(parent)
        self.title("确认延期（需选择已有任务）")
        self.resizable(True, True)
        self.result: dict[str, Any] | None = None
        self._choices: dict[str, int] = {}

        body = ttk.Frame(self, padding=12)
        body.pack(fill="both", expand=True)
        body.columnconfigure(1, weight=1)

        ttk.Label(body, text="选择已有任务").grid(
            row=0, column=0, sticky="w", padx=(0, 8), pady=4
        )
        choices: list[str] = []
        for task in tasks:
            label = (
                f"#{task['id']} | {task['course']} | {task['title']} | "
                f"{domain.format_local(task['deadline'])}"
            )
            choices.append(label)
            self._choices[label] = int(task["id"])
        self.task_var = tk.StringVar(value="")
        self.task_combo = ttk.Combobox(
            body, textvariable=self.task_var, values=choices, state="readonly", width=54
        )
        self.task_combo.grid(row=0, column=1, sticky="ew", pady=4)

        ttk.Label(body, text="新截止时间（YYYY-MM-DD HH:MM）").grid(
            row=1, column=0, sticky="w", padx=(0, 8), pady=4
        )
        self.deadline_var = tk.StringVar(
            value=(
                domain.format_local(suggested_deadline)
                if suggested_deadline is not None
                else ""
            )
        )
        self.deadline_entry = ttk.Entry(
            body, textvariable=self.deadline_var, width=30
        )
        self.deadline_entry.grid(row=1, column=1, sticky="ew", pady=4)

        ttk.Label(body, text="延期证据（原文）").grid(
            row=2, column=0, sticky="nw", padx=(0, 8), pady=4
        )
        self.evidence_text = tk.Text(
            body,
            height=5,
            width=54,
            wrap="word",
            relief="solid",
            borderwidth=1,
        )
        self.evidence_text.insert("1.0", candidate_text)
        self.evidence_text.configure(state="disabled", background="#f2f2f2")
        self.evidence_text.grid(row=2, column=1, sticky="nsew", pady=4)

        ttk.Label(
            body,
            text="确认后只更新所选任务的截止时间，并保留原截止、新截止与延期证据历史。",
            foreground="#555555",
        ).grid(row=3, column=0, columnspan=2, sticky="w", pady=(4, 8))

        button_row = ttk.Frame(body)
        button_row.grid(row=4, column=0, columnspan=2, sticky="e", pady=(8, 0))
        ttk.Button(button_row, text="取消", command=self._cancel).pack(side="right")
        ttk.Button(button_row, text="确认延期", command=self._on_ok).pack(
            side="right", padx=(0, 8)
        )
        self.protocol("WM_DELETE_WINDOW", self._cancel)
        self.bind("<Escape>", lambda _event: self._cancel())
        self.after(50, self._focus)

    def _focus(self) -> None:
        try:
            if self.winfo_exists():
                self.task_combo.focus_set()
        except tk.TclError:
            pass

    def _on_ok(self) -> None:
        selected = self.task_var.get()
        task_id = self._choices.get(selected)
        if task_id is None:
            messagebox.showwarning(
                "请选择任务", "确认延期前必须先选中一个已有任务。", parent=self
            )
            return
        try:
            new_deadline = domain.parse_local_datetime(self.deadline_var.get())
        except (domain.ValidationError, ValueError) as exc:
            messagebox.showwarning("输入有误", str(exc), parent=self)
            return
        evidence = self.evidence_text.get("1.0", "end-1c").strip()
        if not evidence:
            messagebox.showwarning("缺少证据", "延期证据不能为空。", parent=self)
            return
        self.result = {
            "task_id": task_id,
            "new_deadline": new_deadline,
            "evidence": evidence,
        }
        self.destroy()

    def _cancel(self) -> None:
        self.result = None
        self.destroy()

    def show(self) -> dict[str, Any] | None:
        self.transient(self.master)
        self.grab_set()
        self.wait_window(self)
        return self.result


class HistoryDialog(tk.Toplevel):
    """展示任务完整历史，尤其是截止与证据变更。"""

    def __init__(
        self,
        parent: tk.Misc,
        task_title: str,
        history: list[dict[str, Any]],
    ) -> None:
        super().__init__(parent)
        self.title(f"任务历史 — {task_title}")
        self.geometry("1080x420")
        self.minsize(760, 260)

        frame = ttk.Frame(self, padding=10)
        frame.pack(fill="both", expand=True)
        frame.rowconfigure(0, weight=1)
        frame.columnconfigure(0, weight=1)

        columns = (
            "time",
            "event",
            "old_deadline",
            "new_deadline",
            "old_evidence",
            "new_evidence",
            "note",
        )
        headings = (
            "时间",
            "事件",
            "原截止",
            "新截止",
            "原证据",
            "新证据",
            "证据/变更说明",
        )
        widths = (145, 90, 145, 145, 260, 260, 260)
        tree = ttk.Treeview(frame, columns=columns, show="headings", selectmode="browse")
        y_scroll = ttk.Scrollbar(frame, orient="vertical", command=tree.yview)
        x_scroll = ttk.Scrollbar(frame, orient="horizontal", command=tree.xview)
        tree.configure(yscrollcommand=y_scroll.set, xscrollcommand=x_scroll.set)
        tree.grid(row=0, column=0, sticky="nsew")
        y_scroll.grid(row=0, column=1, sticky="ns")
        x_scroll.grid(row=1, column=0, sticky="ew")
        for column, heading, width in zip(columns, headings, widths):
            tree.heading(column, text=heading)
            tree.column(column, width=width, minwidth=60, anchor="w")

        for item in history:
            note = item.get("evidence") or ""
            changes_raw = item.get("changes_json")
            if changes_raw:
                try:
                    changed = json.loads(changes_raw)
                    if item["event"] == "updated" and isinstance(changed, dict):
                        labels = {
                            "course": "课程",
                            "title": "标题",
                            "deadline": "截止",
                            "estimated_hours": "工时",
                            "weight": "权重",
                            "evidence": "证据",
                        }
                        note = "变更：" + "、".join(
                            labels.get(key, key) for key in changed
                        )
                except (TypeError, ValueError):
                    pass
            tree.insert(
                "",
                "end",
                values=(
                    domain.format_local(item["created_at"]),
                    HISTORY_EVENT_LABELS.get(item["event"], item["event"]),
                    domain.format_local(item["old_deadline"]),
                    domain.format_local(item["new_deadline"]),
                    _one_line(item["old_evidence"]) or "—",
                    _one_line(item["new_evidence"]) or "—",
                    _one_line(note) or "—",
                ),
            )

        close_row = ttk.Frame(self, padding=(10, 0, 10, 10))
        close_row.pack(fill="x")
        ttk.Button(close_row, text="关闭", command=self.destroy).pack(side="right")
        self.protocol("WM_DELETE_WINDOW", self.destroy)
        self.bind("<Escape>", lambda _event: self.destroy())

    def show(self) -> None:
        self.transient(self.master)
        self.grab_set()
        self.wait_window(self)


class QQFetchDialog(tk.Toplevel):
    """配置按群与时间读取本机 QQ；令牌不在此输入或保存。"""

    def __init__(self, parent: tk.Misc) -> None:
        super().__init__(parent)
        self.title("从本机 QQ 读取（后台线程）")
        self.resizable(True, True)
        self.result: dict[str, Any] | None = None

        now = datetime.now().replace(second=0, microsecond=0)
        default_start = (now - timedelta(days=1)).strftime("%Y-%m-%d %H:%M")
        default_end = now.strftime("%Y-%m-%d %H:%M")

        body = ttk.Frame(self, padding=12)
        body.pack(fill="both", expand=True)
        body.columnconfigure(1, weight=1)

        self.account_var = tk.StringVar()
        self.group_var = tk.StringVar()
        self.alias_var = tk.StringVar()
        self.start_var = tk.StringVar(value=default_start)
        self.end_var = tk.StringVar(value=default_end)
        self.port_var = tk.StringVar(value="3000")

        rows = (
            ("账号标识", self.account_var),
            ("群号", self.group_var),
            ("群别名", self.alias_var),
            ("开始时间（含）", self.start_var),
            ("结束时间（不含）", self.end_var),
            ("本机 OneBot HTTP 端口", self.port_var),
        )
        self._first_entry: ttk.Entry | None = None
        for row, (label, variable) in enumerate(rows):
            ttk.Label(body, text=label).grid(
                row=row, column=0, sticky="w", padx=(0, 8), pady=4
            )
            entry = ttk.Entry(body, textvariable=variable, width=36)
            entry.grid(row=row, column=1, sticky="ew", pady=4)
            if self._first_entry is None:
                self._first_entry = entry

        ttk.Label(
            body,
            text=(
                "说明：读取在本机后台线程执行，复用 poc.notice_export.Batch.fetch 与 package；"
                "令牌只从环境变量 CSU_ONEBOT_TOKEN 读取，本应用不接收、不显示、不保存令牌。"
            ),
            wraplength=520,
            foreground="#555555",
        ).grid(row=len(rows), column=0, columnspan=2, sticky="w", pady=(8, 8))

        button_row = ttk.Frame(body)
        button_row.grid(row=len(rows) + 1, column=0, columnspan=2, sticky="e", pady=(8, 0))
        ttk.Button(button_row, text="取消", command=self._cancel).pack(side="right")
        ttk.Button(button_row, text="开始读取", command=self._on_ok).pack(
            side="right", padx=(0, 8)
        )
        self.protocol("WM_DELETE_WINDOW", self._cancel)
        self.bind("<Escape>", lambda _event: self._cancel())
        self.after(50, self._focus)

    def _focus(self) -> None:
        try:
            if self._first_entry is not None and self.winfo_exists():
                self._first_entry.focus_set()
        except tk.TclError:
            pass

    def _on_ok(self) -> None:
        account = self.account_var.get().strip()
        group = self.group_var.get().strip()
        alias = self.alias_var.get().strip()
        if not account or not group or not alias:
            messagebox.showwarning(
                "输入有误", "账号标识、群号和群别名都不能为空。", parent=self
            )
            return
        try:
            start = domain.parse_local_datetime(self.start_var.get())
            end_exclusive = domain.parse_local_datetime(self.end_var.get())
            port = int(self.port_var.get().strip())
        except (domain.ValidationError, ValueError) as exc:
            messagebox.showwarning("输入有误", str(exc), parent=self)
            return
        if end_exclusive <= start:
            messagebox.showwarning(
                "时间范围无效", "结束时间必须晚于开始时间。", parent=self
            )
            return
        if not 1 <= port <= 65535:
            messagebox.showwarning(
                "端口无效", "本机 OneBot HTTP 端口必须在 1 到 65535 之间。", parent=self
            )
            return
        self.result = {
            "account": account,
            "group": group,
            "alias": alias,
            "start": start,
            "end_exclusive": end_exclusive,
            "port": port,
        }
        self.destroy()

    def _cancel(self) -> None:
        self.result = None
        self.destroy()

    def show(self) -> dict[str, Any] | None:
        self.transient(self.master)
        self.grab_set()
        self.wait_window(self)
        return self.result


class CSUCompanionApp(tk.Tk):
    """主窗口：导入、消息搜索、候选确认、任务与建议。"""

    def __init__(
        self,
        db_path: str | Path | None = None,
        *,
        demo: bool = False,
        snapshot_package: dict[str, Any] | None = None,
    ) -> None:
        super().__init__()
        self.demo = bool(demo)
        self.snapshot_mode = snapshot_package is not None
        if self.demo and self.snapshot_mode:
            raise ValueError("演示与快照模式不能同时使用")
        if self.demo:
            title = "CSU Companion — 演示模式（内存库）"
        elif self.snapshot_mode:
            title = "CSU Companion — 快照模式（非实时，内存库）"
        else:
            title = "CSU Companion — QQ 通知与任务"
        self.title(title)
        self.geometry("1180x760")
        self.minsize(960, 620)
        if self.demo or self.snapshot_mode:
            self.db_path = ":memory:"
        else:
            self.db_path = Path(db_path) if db_path else storage.default_db_path()
        self.db = storage.connect(self.db_path)
        self.demo_seed = demo_data.seed_demo(self.db) if self.demo else None
        self.snapshot_result = None
        if self.snapshot_mode:
            self.snapshot_result = storage.import_package(self.db, snapshot_package)
        self.qq_busy = False
        self._qq_queue: queue.Queue[tuple[str, Any]] = queue.Queue()
        self._msg_rows: dict[str, dict[str, Any]] = {}
        self._cand_rows: dict[str, dict[str, Any]] = {}
        self._task_rows: dict[str, dict[str, Any]] = {}
        self._rec_rows: dict[str, dict[str, Any]] = {}
        self._build_ui()
        self.refresh_all()
        self.protocol("WM_DELETE_WINDOW", self._on_close)
        self.bind("<F5>", lambda _event: self.refresh_all())
        if self.demo:
            self.notebook.select(1)
            try:
                postpone_iid = str(self.demo_seed.postponement_candidate_id)
                self.cand_tree.selection_set(postpone_iid)
                self.cand_tree.see(postpone_iid)
            except (AttributeError, tk.TclError):
                pass
            self._set_status(
                "演示模式就绪：内存库（每次启动重置）；外部导入与 QQ 读取已禁用。"
            )
        elif self.snapshot_mode:
            self.notebook.select(0)
            self._set_status(
                f"快照模式就绪（非实时）：消息 {self.snapshot_result.inserted} 条，"
                f"自动候选 {self.snapshot_result.candidates_added} 个；关闭后重置。"
            )
        else:
            self._set_status(f"就绪。数据库：{self.db_path}")

    def _build_ui(self) -> None:
        style = ttk.Style(self)
        try:
            if "vista" in style.theme_names():
                style.theme_use("vista")
        except tk.TclError:
            pass
        try:
            self.option_add("*Font", ("Microsoft YaHei UI", 10))
        except tk.TclError:
            pass

        toolbar = ttk.Frame(self, padding=(10, 8))
        toolbar.pack(fill="x")
        self.import_button = ttk.Button(
            toolbar, text="导入 QQ JSON…", command=self.on_import_json
        )
        self.import_button.pack(side="left")
        self.qq_button = ttk.Button(
            toolbar, text="从本机 QQ 读取…", command=self.on_fetch_qq
        )
        self.qq_button.pack(side="left", padx=(6, 0))
        if self.demo or self.snapshot_mode:
            self.import_button.configure(state="disabled")
            self.qq_button.configure(state="disabled")
        ttk.Button(toolbar, text="重新规则识别", command=self.on_rescan).pack(
            side="left", padx=(6, 0)
        )
        ttk.Button(toolbar, text="刷新（F5）", command=self.refresh_all).pack(
            side="left", padx=(6, 0)
        )

        if self.demo or self.snapshot_mode:
            if self.demo:
                guide_text = (
                    "演示模式：仅使用内存库，每次启动重置，不读取真实数据；"
                    "外部导入与本机 QQ 读取已禁用。\n"
                    "操作指引：在“候选”页选中“延期”候选 → 点击“确认延期…” → "
                    "选择任务“操作系统第3次上机”并确认；再到“建议”页查看排序反转。"
                    "也可在候选页确认“待确认作业”，或浏览“消息搜索/任务”页。"
                )
            else:
                guide_text = (
                    "快照模式（非实时）：只读载入本机 QQ 导出快照到独立内存库，关闭后重置；"
                    "不读取实时 QQ，外部导入与本机 QQ 读取已禁用。\n"
                    f"当前快照：消息 {self.snapshot_result.inserted} 条，"
                    f"自动候选 {self.snapshot_result.candidates_added} 个（允许为 0）。"
                    "操作指引：在“消息搜索”页选中消息后点击“标为作业候选”，"
                    "再到“候选”页确认/创建任务。"
                )
            tk.Label(
                self,
                text=guide_text,
                justify="left",
                anchor="w",
                background="#fff4ce",
                foreground="#333333",
                padx=10,
                pady=6,
                wraplength=1120,
            ).pack(fill="x", padx=8, pady=(0, 6))

        self.notebook = ttk.Notebook(self)
        self.notebook.pack(fill="both", expand=True, padx=8, pady=(0, 6))
        self._build_messages_tab()
        self._build_candidates_tab()
        self._build_tasks_tab()
        self._build_recommendations_tab()

        self.status_var = tk.StringVar(value="")
        tk.Label(
            self,
            textvariable=self.status_var,
            anchor="w",
            padx=10,
            pady=4,
            bd=1,
            relief="sunken",
        ).pack(fill="x", side="bottom")

    def _create_tree(
        self,
        parent: tk.Misc,
        columns: tuple[str, ...],
        headings: tuple[str, ...],
        widths: tuple[int, ...],
    ) -> ttk.Treeview:
        container = ttk.Frame(parent)
        container.pack(fill="both", expand=True, pady=(8, 4))
        container.rowconfigure(0, weight=1)
        container.columnconfigure(0, weight=1)
        tree = ttk.Treeview(
            container, columns=columns, show="headings", selectmode="browse"
        )
        y_scroll = ttk.Scrollbar(container, orient="vertical", command=tree.yview)
        x_scroll = ttk.Scrollbar(container, orient="horizontal", command=tree.xview)
        tree.configure(yscrollcommand=y_scroll.set, xscrollcommand=x_scroll.set)
        tree.grid(row=0, column=0, sticky="nsew")
        y_scroll.grid(row=0, column=1, sticky="ns")
        x_scroll.grid(row=1, column=0, sticky="ew")
        for column, heading, width in zip(columns, headings, widths):
            tree.heading(column, text=heading)
            tree.column(column, width=width, minwidth=45, anchor="w", stretch=True)
        return tree

    def _build_messages_tab(self) -> None:
        frame = ttk.Frame(self.notebook, padding=8)
        self.notebook.add(frame, text="消息搜索")

        search_row = ttk.Frame(frame)
        search_row.pack(fill="x")
        ttk.Label(search_row, text="搜索消息原文：").pack(side="left")
        self.search_var = tk.StringVar()
        self.search_entry = ttk.Entry(search_row, textvariable=self.search_var)
        self.search_entry.pack(side="left", fill="x", expand=True, padx=(6, 6))
        self.search_entry.bind("<Return>", lambda _event: self.refresh_messages())
        ttk.Button(search_row, text="搜索", command=self.refresh_messages).pack(
            side="left"
        )
        ttk.Button(search_row, text="清空", command=self._clear_search).pack(
            side="left", padx=(6, 0)
        )

        self.msg_tree = self._create_tree(
            frame,
            ("time", "platform", "group", "account", "text"),
            ("消息时间", "平台", "群", "账号", "原文"),
            (155, 55, 120, 110, 620),
        )
        self.msg_count_var = tk.StringVar()
        ttk.Label(frame, textvariable=self.msg_count_var).pack(anchor="w")
        msg_action_row = ttk.Frame(frame)
        msg_action_row.pack(fill="x", pady=(2, 0))
        ttk.Button(
            msg_action_row,
            text="标为作业候选",
            command=self.on_mark_homework_candidate,
        ).pack(side="left")

    def _build_candidates_tab(self) -> None:
        frame = ttk.Frame(self.notebook, padding=8)
        self.notebook.add(frame, text="候选")

        top_row = ttk.Frame(frame)
        top_row.pack(fill="x")
        ttk.Label(
            top_row,
            text="作业/考试候选可人工确认任务；延期候选必须选中已有任务并保留历史。",
        ).pack(side="left")
        ttk.Label(top_row, text="状态筛选：").pack(side="right", padx=(8, 0))
        self.cand_filter_var = tk.StringVar(value="待确认")
        cand_filter = ttk.Combobox(
            top_row,
            textvariable=self.cand_filter_var,
            values=("待确认", "已确认", "已忽略", "全部"),
            state="readonly",
            width=9,
        )
        cand_filter.pack(side="right")
        cand_filter.bind(
            "<<ComboboxSelected>>", lambda _event: self.refresh_candidates()
        )

        self.cand_tree = self._create_tree(
            frame,
            (
                "kind",
                "source",
                "status",
                "time",
                "group",
                "text",
                "suggested",
                "task",
            ),
            (
                "类型",
                "来源",
                "状态",
                "消息时间",
                "群",
                "原文证据",
                "建议截止",
                "关联任务",
            ),
            (60, 85, 65, 145, 95, 390, 140, 140),
        )
        button_row = ttk.Frame(frame)
        button_row.pack(fill="x", pady=(2, 0))
        ttk.Button(
            button_row, text="确认/创建任务…", command=self.on_candidate_confirm
        ).pack(side="left")
        ttk.Button(
            button_row, text="确认延期…", command=self.on_candidate_postpone
        ).pack(side="left", padx=(6, 0))
        ttk.Button(
            button_row, text="忽略候选", command=self.on_candidate_dismiss
        ).pack(side="left", padx=(6, 0))

    def _build_tasks_tab(self) -> None:
        frame = ttk.Frame(self.notebook, padding=8)
        self.notebook.add(frame, text="任务")
        self.task_tree = self._create_tree(
            frame,
            ("id", "status", "course", "title", "deadline", "hours", "weight", "evidence"),
            ("编号", "状态", "课程", "任务", "截止时间", "工时", "权重", "原文证据"),
            (50, 75, 120, 200, 150, 65, 70, 430),
        )
        self.task_tree.bind(
            "<<TreeviewSelect>>", lambda _event: self._update_task_toggle_label()
        )
        button_row = ttk.Frame(frame)
        button_row.pack(fill="x", pady=(2, 0))
        self.task_toggle_button = ttk.Button(
            button_row, text="标记完成", command=self.on_task_toggle
        )
        self.task_toggle_button.pack(side="left")
        ttk.Button(button_row, text="编辑任务…", command=self.on_task_edit).pack(
            side="left", padx=(6, 0)
        )
        ttk.Button(button_row, text="查看历史", command=self.on_task_history).pack(
            side="left", padx=(6, 0)
        )

    def _build_recommendations_tab(self) -> None:
        frame = ttk.Frame(self.notebook, padding=8)
        self.notebook.add(frame, text="建议")
        ttk.Label(
            frame,
            text=(
                "仅列出未完成任务。排序：截止时间升序；同一截止按成绩权重（%）降序，"
                "再按预估工时降序。"
            ),
        ).pack(anchor="w")
        self.rec_tree = self._create_tree(
            frame,
            ("rank", "course", "title", "deadline", "remaining", "hours", "weight", "state"),
            ("建议序", "课程", "任务", "截止时间", "距截止", "预估工时", "成绩影响（权重%）", "状态"),
            (60, 130, 250, 155, 145, 85, 130, 80),
        )

    def _selected_row(
        self, tree: ttk.Treeview, rows: dict[str, dict[str, Any]]
    ) -> dict[str, Any] | None:
        selection = tree.selection()
        if not selection:
            return None
        return rows.get(selection[0])

    def _set_status(self, text: str) -> None:
        self.status_var.set(text)

    def refresh_all(self) -> None:
        self.refresh_messages()
        self.refresh_candidates()
        self.refresh_tasks()
        self.refresh_recommendations()

    def refresh_messages(self) -> None:
        limit = 1000 if self.snapshot_mode else 200
        rows = storage.search_messages(self.db, self.search_var.get(), limit=limit)
        self._msg_rows = {}
        for item in self.msg_tree.get_children():
            self.msg_tree.delete(item)
        for row in rows:
            item_id = str(row["id"])
            self._msg_rows[item_id] = row
            self.msg_tree.insert(
                "",
                "end",
                iid=item_id,
                values=(
                    domain.format_local(row["sent_at"]),
                    row["platform"].upper(),
                    row["group_alias"],
                    row["account_alias"],
                    _one_line(row["text"]),
                ),
            )
        self.msg_count_var.set(f"显示 {len(rows)} 条消息（最多显示最近 {limit} 条）")

    def refresh_candidates(self) -> None:
        filter_map = {
            "待确认": "pending",
            "已确认": "confirmed",
            "已忽略": "dismissed",
            "全部": None,
        }
        status = filter_map.get(self.cand_filter_var.get(), "pending")
        rows = storage.list_candidates(self.db, status)
        self._cand_rows = {}
        for item in self.cand_tree.get_children():
            self.cand_tree.delete(item)
        for row in rows:
            item_id = str(row["id"])
            self._cand_rows[item_id] = row
            task_text = "—"
            if row.get("task_id"):
                task_text = f"#{row['task_id']} {row.get('task_title') or ''}".strip()
            self.cand_tree.insert(
                "",
                "end",
                iid=item_id,
                values=(
                    KIND_LABELS.get(row["kind"], row["kind"]),
                    "人工标记"
                    if str(row.get("rule_name") or "").startswith("人工标记")
                    else "自动规则",
                    CANDIDATE_STATUS_LABELS.get(row["status"], row["status"]),
                    domain.format_local(row["sent_at"]),
                    row["group_alias"],
                    _one_line(row["text"]),
                    domain.format_local(row["suggested_deadline"]),
                    task_text,
                ),
            )

    def refresh_tasks(self) -> None:
        rows = storage.list_tasks(self.db)
        self._task_rows = {}
        for item in self.task_tree.get_children():
            self.task_tree.delete(item)
        for row in rows:
            item_id = str(row["id"])
            self._task_rows[item_id] = row
            self.task_tree.insert(
                "",
                "end",
                iid=item_id,
                values=(
                    row["id"],
                    TASK_STATUS_LABELS.get(row["status"], row["status"]),
                    row["course"],
                    row["title"],
                    domain.format_local(row["deadline"]),
                    _fmt_number(row["estimated_hours"]),
                    f"{_fmt_number(row['weight'])}%",
                    _one_line(row["evidence"]),
                ),
            )
        self._update_task_toggle_label()

    def refresh_recommendations(self) -> None:
        rows = storage.recommendations(self.db)
        self._rec_rows = {}
        for item in self.rec_tree.get_children():
            self.rec_tree.delete(item)
        for rank, row in enumerate(rows, start=1):
            item_id = str(row["id"])
            self._rec_rows[item_id] = row
            hours_left = float(row["hours_left"])
            if row["overdue"]:
                remaining = f"已逾期 {-hours_left:.1f} 小时"
                state = "已逾期"
            else:
                remaining = f"剩 {hours_left:.1f} 小时"
                state = "进行中"
            self.rec_tree.insert(
                "",
                "end",
                iid=item_id,
                values=(
                    rank,
                    row["course"],
                    row["title"],
                    domain.format_local(row["deadline"]),
                    remaining,
                    _fmt_number(row["estimated_hours"]),
                    f"{_fmt_number(row['weight'])}%",
                    state,
                ),
            )

    def _update_task_toggle_label(self) -> None:
        row = self._selected_row(self.task_tree, self._task_rows)
        if row is not None and row["status"] == "done":
            self.task_toggle_button.configure(text="恢复未完成")
        else:
            self.task_toggle_button.configure(text="标记完成")

    def _clear_search(self) -> None:
        self.search_var.set("")
        self.refresh_messages()

    def on_mark_homework_candidate(self) -> None:
        row = self._selected_row(self.msg_tree, self._msg_rows)
        if row is None:
            messagebox.showinfo(
                "请选择消息", "请先在消息列表中选择一条消息。", parent=self
            )
            return
        try:
            candidate_id, created = storage.mark_message_as_homework_candidate(
                self.db, row["id"]
            )
        except Exception as exc:
            messagebox.showerror("标记失败", str(exc), parent=self)
            return
        self.cand_filter_var.set("全部")
        self.refresh_candidates()
        try:
            self.cand_tree.selection_set(str(candidate_id))
            self.cand_tree.see(str(candidate_id))
        except tk.TclError:
            pass
        self.notebook.select(1)
        if created:
            self._set_status(
                f"消息 #{row['id']} 已人工标记为作业候选 #{candidate_id}，"
                "请在候选页继续确认/创建任务。"
            )
        else:
            self._set_status(
                f"该消息已有作业候选 #{candidate_id}，未重复新增，也未覆盖原候选。"
            )

    def on_import_json(self) -> None:
        if self.demo or self.snapshot_mode:
            messagebox.showinfo(
                "只读模式", "演示/快照模式已禁用外部导入。", parent=self
            )
            return
        path = filedialog.askopenfilename(
            parent=self,
            title="选择 QQ v1 JSON",
            filetypes=(("JSON 文件", "*.json"), ("所有文件", "*.*")),
        )
        if path:
            self._import_file(path)

    def _import_file(self, path: str | Path) -> None:
        try:
            package = domain.load_package_file(path)
            result = storage.import_package(self.db, package)
        except Exception as exc:
            messagebox.showerror("导入失败", str(exc), parent=self)
            self._set_status("导入失败，数据库未写入部分数据。")
            return
        self.refresh_all()
        messagebox.showinfo(
            "导入完成",
            (
                f"消息：新增 {result.inserted} 条，去重 {result.duplicates} 条。\n"
                f"新增候选：{result.candidates_added} 个。\n"
                f"覆盖状态：{result.coverage}（未核实）。"
            ),
            parent=self,
        )
        self._set_status(
            f"导入完成：新增 {result.inserted} 条，去重 {result.duplicates} 条，"
            f"新增候选 {result.candidates_added} 个；覆盖未核实。"
        )

    def on_rescan(self) -> None:
        try:
            added = storage.rescan_candidates(self.db)
        except Exception as exc:
            messagebox.showerror("规则识别失败", str(exc), parent=self)
            return
        self.refresh_candidates()
        messagebox.showinfo(
            "规则识别", f"重新扫描完成，新增 {added} 个候选。", parent=self
        )
        self._set_status(f"规则识别完成：新增 {added} 个候选。")

    def on_candidate_confirm(self) -> None:
        row = self._selected_row(self.cand_tree, self._cand_rows)
        if row is None:
            messagebox.showinfo("请选择候选", "请先在候选列表中选择一项。", parent=self)
            return
        if row["status"] != "pending":
            messagebox.showinfo("候选已处理", "该候选已经处理过。", parent=self)
            return
        if row["kind"] == "postponement":
            messagebox.showinfo(
                "延期候选",
                "延期候选不能直接创建新任务，请使用“确认延期…”并选择已有任务。",
                parent=self,
            )
            return
        initial = {
            "title": _one_line(row["text"])[:80],
            "deadline_text": (
                domain.format_local(row["suggested_deadline"])
                if row["suggested_deadline"] is not None
                else ""
            ),
            "evidence": row["text"],
        }
        dialog = TaskFormDialog(
            self,
            f"确认{KIND_LABELS.get(row['kind'], row['kind'])}候选为任务",
            initial,
            evidence_readonly=True,
        )
        fields = dialog.show()
        if fields is None:
            return
        try:
            task_id = storage.confirm_candidate_as_task(
                self.db, row["id"], **fields
            )
        except Exception as exc:
            messagebox.showerror("确认失败", str(exc), parent=self)
            return
        self.refresh_candidates()
        self.refresh_tasks()
        self.refresh_recommendations()
        self._set_status(f"已人工确认任务 #{task_id}。")

    def on_candidate_postpone(self) -> None:
        row = self._selected_row(self.cand_tree, self._cand_rows)
        if row is None:
            messagebox.showinfo("请选择候选", "请先在候选列表中选择一项。", parent=self)
            return
        if row["status"] != "pending":
            messagebox.showinfo("候选已处理", "该候选已经处理过。", parent=self)
            return
        if row["kind"] != "postponement":
            messagebox.showinfo(
                "候选类型不符", "只有延期候选可以使用“确认延期…”。", parent=self
            )
            return
        pending_tasks = storage.list_tasks(self.db, status="pending")
        if not pending_tasks:
            messagebox.showinfo(
                "没有可延期任务",
                "请先人工确认至少一个未完成任务，再确认延期。",
                parent=self,
            )
            return
        dialog = PostponeDialog(
            self, row["text"], row["suggested_deadline"], pending_tasks
        )
        result = dialog.show()
        if result is None:
            return
        try:
            task_id = storage.confirm_postponement(
                self.db,
                row["id"],
                result["task_id"],
                new_deadline=result["new_deadline"],
                evidence=result["evidence"],
            )
        except Exception as exc:
            messagebox.showerror("延期确认失败", str(exc), parent=self)
            return
        self.refresh_candidates()
        self.refresh_tasks()
        self.refresh_recommendations()
        self._set_status(f"已确认任务 #{task_id} 延期，原/新截止与证据已写入历史。")

    def on_candidate_dismiss(self) -> None:
        row = self._selected_row(self.cand_tree, self._cand_rows)
        if row is None:
            messagebox.showinfo("请选择候选", "请先在候选列表中选择一项。", parent=self)
            return
        if row["status"] != "pending":
            messagebox.showinfo("候选已处理", "该候选已经处理过。", parent=self)
            return
        if not messagebox.askyesno("忽略候选", "确定忽略该候选吗？", parent=self):
            return
        try:
            storage.dismiss_candidate(self.db, row["id"])
        except Exception as exc:
            messagebox.showerror("操作失败", str(exc), parent=self)
            return
        self.refresh_candidates()
        self._set_status(f"已忽略候选 #{row['id']}。")

    def on_task_toggle(self) -> None:
        row = self._selected_row(self.task_tree, self._task_rows)
        if row is None:
            messagebox.showinfo("请选择任务", "请先在任务列表中选择一项。", parent=self)
            return
        done = row["status"] != "done"
        try:
            storage.set_task_status(self.db, row["id"], done)
        except Exception as exc:
            messagebox.showerror("操作失败", str(exc), parent=self)
            return
        self.refresh_tasks()
        self.refresh_recommendations()
        self._set_status(
            f"任务 #{row['id']} 已{'标记完成' if done else '恢复未完成'}。"
        )

    def on_task_edit(self) -> None:
        row = self._selected_row(self.task_tree, self._task_rows)
        if row is None:
            messagebox.showinfo("请选择任务", "请先在任务列表中选择一项。", parent=self)
            return
        initial = {
            "course": row["course"],
            "title": row["title"],
            "deadline_text": domain.format_local(row["deadline"]),
            "estimated_hours": row["estimated_hours"],
            "weight": row["weight"],
            "evidence": row["evidence"],
        }
        dialog = TaskFormDialog(
            self, f"编辑任务 #{row['id']}", initial, evidence_readonly=False
        )
        fields = dialog.show()
        if fields is None:
            return
        try:
            storage.update_task(self.db, row["id"], **fields)
        except Exception as exc:
            messagebox.showerror("保存失败", str(exc), parent=self)
            return
        self.refresh_tasks()
        self.refresh_recommendations()
        self._set_status(f"任务 #{row['id']} 已更新，变更历史已保留。")

    def on_task_history(self) -> None:
        row = self._selected_row(self.task_tree, self._task_rows)
        if row is None:
            messagebox.showinfo("请选择任务", "请先在任务列表中选择一项。", parent=self)
            return
        history = storage.get_task_history(self.db, row["id"])
        HistoryDialog(self, f"#{row['id']} {row['title']}", history).show()

    def on_fetch_qq(self) -> None:
        if self.demo or self.snapshot_mode:
            messagebox.showinfo(
                "只读模式", "演示/快照模式已禁用本机 QQ 读取。", parent=self
            )
            return
        if self.qq_busy:
            messagebox.showinfo("正在读取", "本机 QQ 读取任务仍在后台运行。", parent=self)
            return
        dialog = QQFetchDialog(self)
        params = dialog.show()
        if params is None:
            return
        self.qq_busy = True
        self.qq_button.configure(state="disabled")
        self._set_status(
            "正在后台线程读取本机 QQ…（令牌仅从环境变量 CSU_ONEBOT_TOKEN 读取）"
        )

        def worker() -> None:
            try:
                package = qq_source.fetch_qq_package(**params)
            except Exception as exc:
                self._qq_queue.put(("error", exc))
            else:
                self._qq_queue.put(("ok", package))

        threading.Thread(target=worker, name="qq-fetch", daemon=True).start()
        self.after(120, self._poll_qq_result)

    def _poll_qq_result(self) -> None:
        try:
            kind, payload = self._qq_queue.get_nowait()
        except queue.Empty:
            if self.qq_busy:
                self.after(120, self._poll_qq_result)
            return
        self.qq_busy = False
        try:
            self.qq_button.configure(state="normal")
        except tk.TclError:
            pass
        if kind == "error":
            self._set_status("读取本机 QQ 失败，未写库。")
            messagebox.showerror("读取本机 QQ 失败", str(payload), parent=self)
            return
        try:
            result = storage.import_package(self.db, payload)
        except Exception as exc:
            self._set_status("本机 QQ 数据导入失败，未写入部分数据。")
            messagebox.showerror("导入失败", str(exc), parent=self)
            return
        self.refresh_all()
        self._set_status(
            f"本机 QQ 读取完成：新增 {result.inserted} 条，去重 {result.duplicates} 条，"
            f"新增候选 {result.candidates_added} 个；覆盖未核实。"
        )
        messagebox.showinfo(
            "读取完成",
            (
                f"已处理 {result.total} 条消息：新增 {result.inserted} 条，"
                f"去重 {result.duplicates} 条，新增候选 {result.candidates_added} 个。\n"
                "覆盖状态保持 unverified（未核实）。"
            ),
            parent=self,
        )

    def _on_close(self) -> None:
        self.qq_busy = False
        try:
            self.db.close()
        finally:
            self.destroy()

def run(
    db_path: str | Path | None = None,
    *,
    demo: bool = False,
    snapshot_path: str | Path | None = None,
) -> int:
    if sum(
        (db_path is not None, bool(demo), snapshot_path is not None)
    ) > 1:
        raise ValueError("--demo、--db 与 --snapshot 不能同时使用")
    snapshot_package = None
    if snapshot_path is not None:
        try:
            snapshot_package = snapshot.load_snapshot_package(snapshot_path)
        except Exception as exc:
            print(f"快照读取失败：{exc}", file=sys.stderr)
            return 2
    app = CSUCompanionApp(
        db_path=db_path,
        demo=demo,
        snapshot_package=snapshot_package,
    )
    app.mainloop()
    return 0
