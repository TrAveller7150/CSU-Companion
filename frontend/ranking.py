"""学业任务排序（纯函数，仅标准库）。

rank(tasks, weights, strategy, now) 返回新列表，不修改输入：
- 过滤已完成任务，以及已有 slot 的 lab/change 任务；
- 截止支持 YYYY-MM-DD（按当天末）和 YYYY-MM-DD HH:MM，now 为北京时间 naive；
- 紧急度 = 0.85 * 截止紧急度 + 0.15 * 工时压力；
  截止紧急度 = 1 / (1 + max(距截止天数, 0))，逾期取 1；
  工时压力 = min(1, 剩余分钟 / 240)，未知取中性值 0.5；
- 策略权重（紧急度, 考核类别占比, 必过标记）：
  balanced=(0.80, 0.10, 0.10)，research=(0.80, 0.16, 0.04)，
  graduate=(0.80, 0.03, 0.17)；
- 占比只表示课程考核结构权重，不等同单项得分，也不预测成绩。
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
    "balanced": (0.80, 0.10, 0.10),
    "research": (0.80, 0.16, 0.04),
    "graduate": (0.80, 0.03, 0.17),
}
_STRATEGY_REASONS = {
    "balanced": "策略「均衡」：兼顾紧急度、工时、考核占比与必过标记",
    "research": "策略「保研」：提高考核类别占比权重",
    "graduate": "策略「毕业」：提高必过标记权重",
}
_CATEGORY_SUFFIX = "（仅课程考核结构占比，不等同单项得分）"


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
) -> tuple[float, str]:
    if deadline is None:
        return 0.0, "截止时间未知或格式无效，紧急度项按0处理"
    delta = (deadline - now).total_seconds()
    if delta < 0:
        return 1.0, f"已过截止时间（{text}），按最高紧急度处理"
    urgency = 1.0 / (1.0 + delta / 86400.0)
    if date_only:
        return urgency, f"截止 {text}（按当天末计），{_remaining_text(delta)}"
    return urgency, f"截止 {text}，{_remaining_text(delta)}"


def _workload_info(minutes: Any) -> tuple[float, str]:
    if isinstance(minutes, int) and not isinstance(minutes, bool) and minutes >= 0:
        return min(1.0, minutes / 240.0), f"预计剩余{minutes}分钟，工时越多越需提前安排"
    return 0.5, "估计剩余分钟未知，工时项按中性值处理"


def _is_number(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(float(value))
    )


def _fmt(value: float) -> str:
    return f"{value:g}"


def _category_info(weights: Any, course: Any, category: Any) -> tuple[float, str]:
    cat = category.strip() if isinstance(category, str) else ""
    course_name = course.strip() if isinstance(course, str) else ""
    if not cat:
        return 0.0, f"考核类别未知，占比项按0处理{_CATEGORY_SUFFIX}"
    if not course_name:
        return 0.0, f"课程未知，考核类别「{cat}」占比未知，按0处理{_CATEGORY_SUFFIX}"
    if not isinstance(weights, Mapping):
        return (
            0.0,
            f"课程「{course_name}」考核类别「{cat}」占比未知或未配置，按0处理{_CATEGORY_SUFFIX}",
        )
    entries = weights.get(course_name)
    if not isinstance(entries, (list, tuple)):
        return (
            0.0,
            f"课程「{course_name}」考核类别「{cat}」占比未知或未配置，按0处理{_CATEGORY_SUFFIX}",
        )

    matched = False
    invalid = False
    total = 0.0
    for entry in entries:
        if not isinstance(entry, Mapping):
            continue
        name = entry.get("name")
        if not isinstance(name, str) or name.strip() != cat:
            continue
        matched = True
        raw = entry.get("weight")
        if _is_number(raw) and 0.0 <= float(raw) <= 100.0:
            total += float(raw)
        else:
            invalid = True

    if not matched:
        return (
            0.0,
            f"课程「{course_name}」考核类别「{cat}」占比未知或未配置，按0处理{_CATEGORY_SUFFIX}",
        )
    if invalid:
        return (
            0.0,
            f"课程「{course_name}」考核类别「{cat}」占比未知（配置无效），按0处理{_CATEGORY_SUFFIX}",
        )
    if total > 100.0:
        return (
            1.0,
            f"课程「{course_name}」考核类别「{cat}」占比合计{_fmt(total)}%，按100%封顶{_CATEGORY_SUFFIX}",
        )
    return (
        total / 100.0,
        f"课程「{course_name}」考核类别「{cat}」占比{_fmt(total)}%{_CATEGORY_SUFFIX}",
    )


def _mandatory_info(value: Any) -> tuple[float, str]:
    if isinstance(value, bool):
        if value:
            return 1.0, "必过任务，按策略提高必过权重"
        return 0.0, "非必过任务"
    return 0.0, "必过标记未知，按非必过处理"


def rank(
    tasks: list[dict[str, Any]],
    weights: Any,
    strategy: str,
    now: datetime,
) -> list[dict[str, Any]]:
    """按紧急度与策略偏好排序，返回带 score 和中文 reasons 的新任务列表。"""
    if strategy not in _STRATEGY_WEIGHTS:
        raise ValueError(f"unknown strategy: {strategy!r}")
    urgency_weight, category_weight, mandatory_weight = _STRATEGY_WEIGHTS[strategy]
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
        if date_only and task.get('requirements'):
            from reminders import effective_deadline
            effective = effective_deadline(task)
            if effective and effective.time() == time.min and effective.date() == deadline.date():
                deadline = effective
                deadline_text += " 前提交（按该日开始保守提醒）"
                date_only = False
        deadline_urgency, deadline_reason = _deadline_info(
            deadline, date_only, deadline_text, now
        )
        workload_pressure, workload_reason = _workload_info(task.get("minutes"))
        urgency = 0.85 * deadline_urgency + 0.15 * workload_pressure

        category_ratio, category_reason = _category_info(
            weights, task.get("course"), task.get("category")
        )
        mandatory, mandatory_reason = _mandatory_info(task.get("mandatory"))

        score = round(
            100.0
            * (
                urgency_weight * urgency
                + category_weight * category_ratio
                + mandatory_weight * mandatory
            ),
            4,
        )
        if strategy == 'graduate' and task.get('fallback') and not mandatory:
            score = 0.0
            mandatory_reason = '本人已确认有可接受的替代方案，毕业策略下仅保留提醒，暂不计优先分'
        item = dict(task)
        item["score"] = score
        item["reasons"] = [
            strategy_reason,
            deadline_reason,
            workload_reason,
            category_reason,
            mandatory_reason,
            "仅按规则排序，不预测成绩",
        ]
        ranked.append((score, index, item))

    ranked.sort(key=lambda row: (-row[0], row[1]))
    return [item for _, _, item in ranked]
