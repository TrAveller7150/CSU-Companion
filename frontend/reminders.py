"""学业任务提醒：北京时间分档、事务合并通知、SQLite 持久去重。"""

from datetime import date, datetime, time, timedelta
import re
import sqlite3

import academic

_DAY = timedelta(hours=24)
_TWO_HOURS = timedelta(hours=2)
_MAJOR_CLOCK = {
    1: time(8, 0), 3: time(10, 0), 5: time(14, 0),
    7: time(16, 0), 9: time(19, 0),
}
_SCHEMA = ("CREATE TABLE IF NOT EXISTS reminder_sent ("
           "task_id INTEGER NOT NULL, deadline TEXT NOT NULL, tier TEXT NOT NULL, "
           "PRIMARY KEY (task_id, deadline, tier))")


def effective_deadline(task):
    slot = task.get("slot")
    if isinstance(slot, dict) and type(slot.get("start")) is int:
        clock = _MAJOR_CLOCK.get(slot["start"])
        if clock is not None:
            try:
                day = date.fromisoformat(slot["date"])
                raw = task.get("deadline") or ""
                if isinstance(raw, str) and raw.replace("T", " ").startswith(day.isoformat() + " "):
                    try:
                        return datetime.strptime(raw.replace("T", " ")[:16], "%Y-%m-%d %H:%M")
                    except ValueError:
                        pass
                return datetime.combine(day, clock)
            except (KeyError, TypeError, ValueError):
                pass
    raw = task.get("deadline")
    if not isinstance(raw, str) or not raw.strip():
        return None
    value = raw.strip()
    try:
        if len(value) == 10:
            day = date.fromisoformat(value)
            if re.search(rf"(?<!\d)0?{day.month}月0?{day.day}日[）)]?前提交", task.get("requirements") or ""):
                return datetime.combine(day, time.min)
            return datetime.combine(day, time(23, 59))
        return datetime.strptime(value.replace("T", " ")[:16], "%Y-%m-%d %H:%M")
    except ValueError:
        return None


def _reminder_key(task, now):
    due = effective_deadline(task)
    if due is None:
        return None
    left = due - now
    if left <= timedelta(0) or left > _DAY:
        return None
    tier = "2h" if left <= _TWO_HOURS else "24h"
    return task["id"], due.strftime("%Y-%m-%d %H:%M"), tier


def check(path, now, notify):
    tasks = academic._handle_list({}, path)["tasks"]
    db = sqlite3.connect(path, timeout=30, isolation_level=None)
    try:
        db.execute("BEGIN IMMEDIATE")
        db.execute(_SCHEMA)
        sent = set(db.execute("SELECT task_id, deadline, tier FROM reminder_sent"))
        pending = []
        for task in tasks:
            if task.get("done"):
                continue
            key = _reminder_key(task, now)
            if key is not None and key not in sent:
                pending.append(key)
        if pending and notify(len(pending)) is True:
            db.executemany(
                "INSERT INTO reminder_sent (task_id, deadline, tier) VALUES (?, ?, ?)",
                pending,
            )
            db.execute("COMMIT")
            return len(pending)
        db.execute("ROLLBACK")
        return 0
    except BaseException:
        if db.in_transaction:
            db.execute("ROLLBACK")
        raise
    finally:
        db.close()


def desktop_notice(count, open_home):
    import tkinter as tk
    window = tk.Tk()
    window.withdraw()
    window.overrideredirect(True)
    window.attributes("-topmost", True)
    window.configure(bg="#5045d6", padx=2, pady=2)
    panel = tk.Frame(window, bg="white", padx=18, pady=14)
    panel.pack()
    tk.Label(panel, text="CSU Companion  ·  学业提醒", font=("Microsoft YaHei", 11, "bold"),
             bg="white", fg="#5045d6").pack(anchor="w")
    tk.Label(panel, text=f"{count} 项任务或课程即将截止或开始", padx=0, pady=8,
             bg="white", fg="#1b1c25", font=("Microsoft YaHei", 11)).pack(anchor="w")

    def show():
        window.destroy()
        open_home()

    tk.Button(panel, text="查看首页", command=show, relief="flat", bg="#f0efff").pack(side="left")
    tk.Button(panel, text="关闭", command=window.destroy, relief="flat", bg="white").pack(side="right")
    window.geometry("-24-80")
    window.after(20000, window.destroy)
    return window


def run(path, stop, open_home):
    while not stop.is_set():
        notice = None

        def notify(count):
            nonlocal notice
            notice = desktop_notice(count, open_home)
            notice.deiconify()
            notice.update_idletasks()
            return True

        try:
            check(path, datetime.now(academic.BEIJING).replace(tzinfo=None), notify)
            if notice is not None:
                notice.mainloop()
        except Exception:
            print("桌面提醒检查失败，一分钟后重试。")
            if notice is not None:
                notice.destroy()
        stop.wait(60)
