"""按剩余工作量推算建议开始日。考核占比与学分只用于展示。"""
import re
from datetime import datetime, timedelta

from reminders import effective_deadline

_LEAD = {"极小": 0, "较小": 1, "一般": 2, "较大": 4, "极大": 7}


def estimate_workload(task, source=""):
    # 部分旧任务只保留了日期摘要，原文仅用于提取工作量线索。
    if task.get("kind") == "exam" and "期末" in task.get("title", ""):
        return "极大"
    if "实验报告" in task.get("title", "") and re.search(
        r"(?:几|多|[二三四五六七八九两2-9])份实验报告", (task.get("requirements") or "") + "\n" + source
    ):
        return "较大"
    return "待估"


def _workload(task, facts):
    for level in (task.get("workload"), facts.get("workload")):
        if level in _LEAD:
            return level
    minutes = task.get("minutes")
    if type(minutes) in (int, float) and minutes >= 0:
        for limit, level in ((24, "极小"), (60, "较小"), (120, "一般"), (180, "较大")):
            if minutes <= limit:
                return level
        return "极大"
    return task.get("estimatedWorkload") or estimate_workload(task)


def _assessment(task, weights):
    for item in weights.get(task.get("course"), []):
        if item.get("name") != task.get("category"):
            continue
        count = item.get("count")
        single = count == 1 or (count and item.get("equal"))
        value = item["weight"] / count if single else item["weight"]
        return ("" if single else "该类合计") + f"占总评 {round(value, 2):g}%"
    return ""


def _reason(due, start, today, soon, exam):
    if not due:
        return "时间待定，可先核对要求"
    if soon:
        return "24 小时内开考" if exam else "24 小时内截止"
    action = "复习" if exam else "准备"
    if start < today:
        return "建议尽快开始" + action
    if start == today:
        return "建议今天开始" + action
    return f"建议 {start.month} 月 {start.day} 日开始{action}"


def rank(tasks, weights, strategy, now):
    if strategy not in ("balanced", "research", "graduate"):
        raise ValueError("unknown strategy")
    ranked = []
    for t in tasks:
        if t.get("done") or (t.get("slot") and t.get("kind") in ("lab", "change")):
            continue
        facts = t.get("facts") or {}
        workload = _workload(t, facts)
        lead = _LEAD.get(workload, _LEAD["一般"])
        if strategy == "research":
            lead += {"较大": 1, "极大": 2}.get(workload, 0)

        risk = facts.get("risk") if facts.get("confidence") != "low" else None
        label = "必须通过" if t.get("mandatory") else ""
        fallback = t.get("fallback") and not t.get("mandatory")
        if fallback:
            label = "已接受补救方案"
            if strategy == "balanced":
                lead = max(0, lead - 1)
        else:
            if not label and risk in ("critical", "serious"):
                label = facts.get("riskEvidence", "")
            if label:
                lead += 2 if strategy == "graduate" else 1

        due = effective_deadline(t)
        overdue = bool(due and due <= now)
        soon = bool(due and now < due <= now + timedelta(hours=24))
        recommend = not (overdue or (risk == "optional" and not t.get("mandatory"))
                         or (strategy == "graduate" and fallback))
        start = due.date() - timedelta(days=lead) if due else None
        reason = _reason(due, start, now.date(), soon, t.get("kind") == "exam") if recommend else ""
        item = dict(t, recommend=recommend, leadDays=lead, prepareOn=start.isoformat() if start else "",
                    workloadLabel=workload, priorityReason=reason, riskLabel=label,
                    assessmentLabel=_assessment(t, weights), dueSoon=soon, overdue=overdue)
        # 24 小时内按实际时间先后，其余按建议开始日，再按截止时间。完全相同则沿用原顺序。
        key = (not recommend, not soon, due is None, None if soon else start, due)
        ranked.append((key, item))
    return [item for _, item in sorted(ranked, key=lambda pair: pair[0])]
