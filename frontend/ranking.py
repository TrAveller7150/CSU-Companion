"""学业任务排序（纯函数，仅标准库）。

rank(tasks, weights, strategy, now) 返回新列表，不修改输入：
- 过滤已完成任务，以及已有 slot 的 lab/change 任务；
- 截止支持 YYYY-MM-DD（按当天末）和 YYYY-MM-DD HH:MM，now 为北京时间 naive；
- 五维百分制：时间 T、工作负荷 W、考核单项 G、风险 R、学分 C；
  T = 100 * 2 ** (-max(0, 剩余天数) / 3)，未知 20；
  W 取极小/较小/一般/较大/极大 = 10/25/50/75/100，兼容旧 minutes，未知 50；
  G = 100 * min(1, sqrt(单项百分比 / 50))，未知类别按类型估算；
  R 必过 100，其余按 facts.risk，未知考试 75、其他 40；
  C 学分 1~5 映射 30/50/70/90/100，未知 50；
- 策略权重（时间, 工作负荷, 考核单项, 风险, 学分）：
  balanced=(30, 15, 25, 20, 10)，research=(25, 15, 30, 20, 10)，
  graduate=(30, 10, 10, 45, 5)；
- 必过且未来 48 小时内截止保底 90；毕业策略 fallback 仅提醒零分；
- 仅按规则排序，不预测成绩。
"""

from __future__ import annotations

import math
import re
from collections.abc import Mapping
from datetime import date, datetime, time
from typing import Any

_DATE_ONLY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_DATE_TIME = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$")

_STRATEGY_WEIGHTS = {
    "balanced": {
        "time": 0.30,
        "workload": 0.15,
        "grade": 0.25,
        "risk": 0.20,
        "credits": 0.10,
    },
    "research": {
        "time": 0.25,
        "workload": 0.15,
        "grade": 0.30,
        "risk": 0.20,
        "credits": 0.10,
    },
    "graduate": {
        "time": 0.30,
        "workload": 0.10,
        "grade": 0.10,
        "risk": 0.45,
        "credits": 0.05,
    },
}
_STRATEGY_REASONS = {
    "balanced": "策略「均衡」：兼顾时间、工作量、考核项、风险与学分",
    "research": "策略「保研」：提高考核单项权重",
    "graduate": "策略「毕业」：提高风险与必过权重",
}
_FACTOR_KEYS = ("time", "workload", "grade", "risk", "credits")

_WORKLOAD_SCORES = {
    "极小": 10.0,
    "较小": 25.0,
    "一般": 50.0,
    "较大": 75.0,
    "极大": 100.0,
}
_RISK_SCORES = {
    "serious": 90.0,
    "exam": 75.0,
    "normal": 40.0,
    "optional": 5.0,
}
_CREDITS_SCORES = {
    1.0: 30.0,
    2.0: 50.0,
    3.0: 70.0,
    4.0: 90.0,
    5.0: 100.0,
}
_GRADE_SUFFIX = "（仅按考核结构估算，不等同单项得分）"


def _parse_deadline(value: Any) -> tuple[datetime | None, bool, str]:
    if not isinstance(value, str):
        return None, False, ""
    text = value.strip()
    if not text:
        return None, False, ""
    if _DATE_ONLY.fullmatch(text):
        try:
            day = date.fromisoformat(text)
        except ValueError:
            return None, False, ""
        return datetime.combine(day, time.max), True, text
    if _DATE_TIME.fullmatch(text):
        try:
            return datetime.strptime(text, "%Y-%m-%d %H:%M"), False, text
        except ValueError:
            return None, False, ""
    return None, False, ""


def _remaining_text(seconds: float) -> str:
    if seconds < 60:
        return "不足1分钟"
    minutes = seconds / 60.0
    if minutes < 60:
        return f"约{round(minutes)}分钟"
    if minutes < 48 * 60:
        return f"约{minutes / 60.0:.1f}小时"
    return f"约{minutes / 1440.0:.1f}天"


def _deadline_info(
    deadline: datetime | None,
    date_only: bool,
    text: str,
    now: datetime,
) -> tuple[float, float | None, str]:
    if deadline is None:
        return 20.0, None, "截止时间未知或格式无效，时间项按20处理"
    delta = (deadline - now).total_seconds()
    if delta < 0:
        return 100.0, delta, f"已过截止时间（{text}），时间项按最高100处理"
    days = max(0.0, delta / 86400.0)
    value = 100.0 * (2.0 ** (-days / 3.0))
    if date_only:
        return value, delta, f"截止 {text}（按当天末计），{_remaining_text(delta)}"
    return value, delta, f"截止 {text}，{_remaining_text(delta)}"


def _is_number(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(float(value))
    )


def _fmt(value: float) -> str:
    return f"{value:g}"


def _workload_label(value: Any) -> tuple[str, float] | None:
    if isinstance(value, str):
        label = value.strip()
        if label in _WORKLOAD_SCORES:
            return label, _WORKLOAD_SCORES[label]
    return None


def _workload_label_from_score(score: float) -> str:
    if score < 25.0:
        return "极小"
    if score <= 25.0:
        return "较小"
    if score <= 50.0:
        return "一般"
    if score <= 75.0:
        return "较大"
    return "极大"


def _workload_info(task: Mapping[str, Any]) -> tuple[float, str, str]:
    parsed = _workload_label(task.get("workload"))
    if parsed is not None:
        label, score = parsed
        return score, label, f"工作量为「{label}」，工作负荷按{_fmt(score)}分计"

    facts = task.get("facts")
    if isinstance(facts, Mapping):
        parsed = _workload_label(facts.get("workload"))
        if parsed is not None:
            label, score = parsed
            return score, label, f"工作量为「{label}」，工作负荷按{_fmt(score)}分计"

    minutes = task.get("minutes")
    if _is_number(minutes) and float(minutes) >= 0.0:
        mins = float(minutes)
        score = 100.0 * min(1.0, mins / 240.0)
        label = _workload_label_from_score(score)
        minutes_text = str(int(mins)) if mins.is_integer() else _fmt(mins)
        return (
            score,
            label,
            f"旧工时字段预计剩余{minutes_text}分钟，工作负荷按{_fmt(score)}分计",
        )

    title = str(task.get("title") or "")
    if task.get("kind") == "exam" and "期末" in title:
        return 75, "较大", "按期末考试暂估，复习范围和难度尚未核实"
    if "实验报告" in title and re.search(r"(?:几|多|[二三四五六七八九两2-9])份实验报告", str(task.get("requirements"))):
        return 75, "较大", "按多份实验报告暂估，若仅剩提交可修正工作量"
    return (
        50.0,
        "待估",
        "工作量待估，暂取中性值50分",
    )


def _grade_value(percent: float) -> float:
    return 100.0 * min(1.0, math.sqrt(max(0.0, percent) / 50.0))


def _grade_info(
    weights: Any,
    course: Any,
    category: Any,
    kind: Any,
) -> tuple[float, str]:
    cat = category.strip() if isinstance(category, str) else ""
    course_name = course.strip() if isinstance(course, str) else ""
    kind_key = kind.strip().lower() if isinstance(kind, str) else ""
    kind_name, estimate = {"exam": ("考试", 75), "homework": ("作业", 35)}.get(kind_key, ("其他", 20))
    fallback = f"按{kind_name}类型估算影响为{estimate}分{_GRADE_SUFFIX}"
    if not cat:
        return estimate, "考核类别未知，" + fallback
    entries = weights.get(course_name) if isinstance(weights, Mapping) else None
    if not isinstance(entries, (list, tuple)):
        return estimate, "未配置课程考核，" + fallback
    entry = next((e for e in entries if isinstance(e, Mapping) and e.get("name")==cat), None)
    if not entry:
        return estimate, "未匹配到考核类别，" + fallback
    weight, count = entry.get("weight"), entry.get("count")
    if not _is_number(weight) or not 0 < weight <= 100:
        return estimate, "考核配置无效，" + fallback
    if type(count) is not int or count < 1 or (count != 1 and entry.get("equal") is not True):
        return estimate, "等权次数未知，不将普通类别当作单项，" + fallback
    total = weight / count
    value = _grade_value(total)
    return (
        value,
        f"课程「{course_name}」考核类别「{cat}」单项占比{_fmt(total)}%，"
        f"考核项折算{_fmt(value)}分{_GRADE_SUFFIX}",
    )


def _risk_info(
    task: Mapping[str, Any],
    is_mandatory: bool,
    mandatory_known: bool,
) -> tuple[float, str]:
    if is_mandatory:
        return 100.0, "用户明确标记必过，风险项按100计"

    if task.get("fallback"):
        return 20.0, "已确认有可接受的替代方案，风险降至20分"
    facts = task.get("facts")
    facts_map = facts if isinstance(facts, Mapping) else {}
    low_confidence = (facts_map.get("confidence") == "low" or facts_map.get("riskConfidence") == "low")
    mandatory_note = "" if mandatory_known else "必过标记未知，不视为必过；"
    raw_risk = facts_map.get("risk")
    risk = raw_risk.strip().lower() if isinstance(raw_risk, str) else ""
    if low_confidence:
        risk = ""

    if risk in _RISK_SCORES:
        score = _RISK_SCORES[risk]
        label = {"serious":"后果较重","exam":"考试","normal":"普通计分","optional":"自愿参与"}[risk]
        return score, f"{mandatory_note}按{label}估算风险为{_fmt(score)}分"
    if risk == "critical":
        return (
            90.0,
            f"{mandatory_note}模型提示较高风险，用户未确认必过，仅按90分估算，不视为必过",
        )

    kind = task.get("kind")
    is_exam = isinstance(kind, str) and kind.strip().lower() == "exam"
    reason_head = (
        f"{mandatory_note}风险置信度低，按未知处理，"
        if low_confidence
        else f"{mandatory_note}风险未知，"
    )
    if is_exam:
        return 75.0, reason_head + "考试类型按75分估算"
    return 40.0, reason_head + "非考试类型按40分估算"


def _credits_info(value: Any) -> tuple[float, str]:
    if _is_number(value):
        score = _CREDITS_SCORES.get(float(value))
        if score is not None:
            return score, f"学分为{_fmt(float(value))}，学分项按{_fmt(score)}分计"
    return 50.0, "学分未知或不在1~5分范围，学分项按50分计"


def rank(
    tasks: list[dict[str, Any]],
    weights: Any,
    strategy: str,
    now: datetime,
) -> list[dict[str, Any]]:
    """按五维百分制与策略权重排序，返回带 score、中文 reasons、factors 的新列表。"""
    if strategy not in _STRATEGY_WEIGHTS:
        raise ValueError(f"unknown strategy: {strategy!r}")
    weights_map = _STRATEGY_WEIGHTS[strategy]
    strategy_reason = _STRATEGY_REASONS[strategy]

    ranked: list[tuple[float, int, dict[str, Any]]] = []
    for index, task in enumerate(tasks):
        if not isinstance(task, Mapping):
            continue
        if task.get("done"):
            continue
        kind = task.get("kind")
        if (
            isinstance(kind, str)
            and kind.strip().lower() in ("lab", "change")
            and task.get("slot")
        ):
            continue

        deadline, date_only, deadline_text = _parse_deadline(task.get("deadline"))
        if date_only and task.get("requirements"):
            from reminders import effective_deadline

            effective = effective_deadline(task)
            if (
                effective
                and effective.time() == time.min
                and effective.date() == deadline.date()
            ):
                deadline = effective
                deadline_text += " 前提交（按该日开始保守提醒）"
                date_only = False
        time_score, delta_seconds, time_reason = _deadline_info(
            deadline, date_only, deadline_text, now
        )
        workload_score, workload_label, workload_reason = _workload_info(task)
        grade_score, grade_reason = _grade_info(
            weights,
            task.get("course"),
            task.get("category"),
            task.get("kind"),
        )
        mandatory_raw = task.get("mandatory")
        is_mandatory = mandatory_raw is True
        mandatory_known = isinstance(mandatory_raw, bool)
        risk_score, risk_reason = _risk_info(
            task, is_mandatory, mandatory_known
        )
        credits_score, credits_reason = _credits_info(task.get("credits"))

        factors = {
            "time": time_score,
            "workload": workload_score,
            "grade": grade_score,
            "risk": risk_score,
            "credits": credits_score,
        }
        raw_score = sum(weights_map[key] * factors[key] for key in _FACTOR_KEYS)
        in_48h = (
            is_mandatory
            and delta_seconds is not None
            and 0.0 <= delta_seconds <= 48 * 3600.0
        )
        if in_48h:
            raw_score = max(raw_score, 90.0)
        score = round(raw_score, 4)

        reasons = [
            strategy_reason,
            time_reason,
            workload_reason,
            grade_reason,
            risk_reason,
            credits_reason,
        ]
        if in_48h:
            reasons.append("必过任务且48小时内截止，总分保底90")
        if strategy == "graduate" and task.get("fallback") and not is_mandatory:
            score = 0.0
            reasons.append(
                "本人已确认有可接受的替代方案，毕业策略下仅保留提醒，暂不计优先分"
            )
        reasons.append("仅按规则排序，不预测成绩")

        item = dict(task)
        item["score"] = score
        item["reasons"] = reasons
        item["factors"] = factors
        item["workloadLabel"] = workload_label
        ranked.append((score, index, item))

    ranked.sort(key=lambda row: (-row[0], row[1]))
    return [item for _, _, item in ranked]
