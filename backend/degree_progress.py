"""从同一次教务查询生成可追溯的学业进度快照。"""
import re


def _table(tables, *columns):
    for rows in tables:
        if rows and set(columns).issubset(rows[0]):
            return rows
    raise ValueError("未找到表头")


def _rows(tables, *columns):
    header, *rows = _table(tables, *columns)
    return [dict(zip(header, row)) for row in rows if len(row) == len(header)]


def _number(text):
    if not re.fullmatch(r"\d+(?:\.\d+)?", text):
        raise ValueError("学分缺失")
    return float(text)


def _match(pattern, text):
    match = re.search(pattern, text)
    if not match:
        raise ValueError("缺少培养方案或学期信息")
    return match[1]


def _term_plan(curriculum, summary, semester):
    # 进度表的学期在每组首行，培养方案的学期在每组末行。
    terms = _table(summary, "学年学期1", "课程编号")
    labels = [r[0].split("学期")[0] for r in terms if r and re.match(r"\d{4}-\d{4}-\d学期", r[0])]
    current = labels.index(semester) + 1
    schedule = _table(curriculum, "课程编号", "课程名称", "学分", "备注")
    courses = []
    blocks = {}
    for row in schedule[1:]:
        if len(row) >= 5 and row[2] in ("必修", "选修", "任选"):
            courses.append(row)
        elif len(row) == 1 and "最低修读" in row[0]:
            n = int(_match(r"第\s*(\d+)\s*学期", row[0]))
            blocks[n] = (_number(_match(r"最低修读\s*([\d.]+)", row[0])), courses)
            courses = []
    if current not in blocks or sorted(blocks) != list(range(1, len(labels) + 1)):
        raise ValueError("学期无法对应")
    return current, blocks


def _selected(selection, execution, semester, schedule, warnings):
    enrolled = _rows(selection, "课程编码", "课程名称")
    plan = _rows(execution, "开课学期", "课程编号", "课程名称", "课程属性", "学分")
    plan = [r for r in plan if r["开课学期"] == semester]
    if not enrolled or not plan or len(enrolled) != len(_table(selection, "课程编码", "课程名称")) - 1:
        raise ValueError("选课或执行计划不完整")
    courses = []
    seen = set()
    for item in enrolled:
        code, name = item["课程编码"], item["课程名称"]
        if not code or not name or code in seen:
            raise ValueError("无法唯一识别选课")
        seen.add(code)
        matches = [r for r in plan if r["课程编号"] == code and r["课程名称"] == name]
        rows = [r for r in schedule if r[0] == code and r[1] == name]
        credits, kind, note = None, "", ""
        if len(matches) == len(rows) == 1:
            kind = matches[0]["课程属性"]
            value = _number(rows[0][3])
            note = rows[0][-1]
            if kind == rows[0][2] and (value == _number(matches[0]["学分"])
                                      or (value == 0 and "计成绩" in note)):
                credits = value
        if credits is None:
            warnings.append(f"《{name}》的选课、执行计划与教学进程未能唯一对应，本学期合计暂不计算。")
        courses.append(dict(code=code, name=name, kind=kind, credits=credits, note=note))
    return courses


def _requirements(curriculum):
    rows = _table(curriculum, "课程编号", "课程名称", "课程类别", "学分要求")
    rules, targets = {}, {}
    # 课程类别跨两列，文化素质和研学要求为整行合并说明。
    for row in rows[1:]:
        if len(row) == 9:
            name = row[1] if row[1] != "集中实践环节" else row[0] + " · " + row[1]
            rules[name] = row[-1]
        elif len(row) == 4:
            name = "课外研学" if row[0] == "课外研学" else row[1].removesuffix("学分")
            rules[name] = row[2]
            if re.fullmatch(r"[\d.]+学分", row[3]):
                targets[name] = _number(row[3].removesuffix("学分"))
    return rules, targets


def _passed(score):
    if re.fullmatch(r"\d+(\.\d+)?", score):
        return float(score) >= 60
    return score in ("及格", "中", "良", "优", "中等", "良好", "优秀", "合格", "通过", "免修")


def _earned(grades, warnings):
    rows = _rows(grades, "课程", "成绩", "学分", "课程属性", "课程性质", "获得学期")
    if not rows:
        raise ValueError("无有效成绩明细")
    earned = {}
    uncertain = False
    for row in rows:
        match = re.fullmatch(r"\[([^\]]+)\]\s*(.+)", row["课程"])
        if not match or not row["获得学期"] or not _passed(row["成绩"]):
            uncertain = True
            continue
        code, name = match.groups()
        value = (name, row["课程属性"], row["课程性质"], _number(row["学分"]))
        if code in earned:
            uncertain = True
            if earned[code] != value:
                earned[code] = None
        else:
            earned[code] = value
    if uncertain:
        warnings.append("成绩中有重复或无法确认取得学分的记录。相同编号只计一次，有冲突的暂不计入分类明细。")
    return earned


def _pending(courses, passed, curriculum, categories, warnings):
    rows = _table(curriculum, "课程编号", "课程名称", "课程类别", "学分要求")
    for course in courses:
        code, credits = course["code"], course["credits"]
        if code in passed:
            course["status"] = "earned" if passed[code] else "unknown"
        elif credits is None:
            course["status"] = "unknown"
        elif credits == 0:
            course["status"] = "deferred"
        else:
            course["status"] = "pending"
            names = {r[1] for r in rows if len(r) == 9 and r[2] == code and r[3] == course["name"]}
            category = "必修课" if course["kind"] == "必修" else next(iter(names)) if len(names) == 1 else ""
            if category in categories:
                course["category"] = category
                group = categories[category]
                group["pending"] = round(group["pending"] + credits, 3)
            else:
                warnings.append(f"《{course['name']}》已计入待获总量，具体类别尚需核对。")
    if any(c["status"] == "unknown" for c in courses):
        return None
    return round(sum(c["credits"] for c in courses if c["status"] == "pending"), 3)


def build_progress(*, semester, selection, execution, curriculum, text, summary, grades):
    warnings = []
    program = _match(r"([^\s]+专业本科培养方案)", text)
    graduation = _match(r"([^\n]*最低修满\s*[\d.]+\s*学分[^\n]*)", text).strip()
    minimum = _number(_match(r"最低修满\s*([\d.]+)", graduation))
    totals = _table(curriculum, "课程类别", "必修课", "选修课", "合计")[-1]
    if len(totals) < 6 or totals[0] != "合计" or _number(totals[5]) != minimum:
        raise ValueError("培养方案总分不一致")
    current, blocks = _term_plan(curriculum, summary, semester)
    suggested, schedule = blocks[current]
    courses = _selected(selection, execution, semester, schedule, warnings)
    taking = None if any(c["credits"] is None for c in courses) else round(sum(c["credits"] for c in courses), 3)

    rows = _table(summary, "类别", "毕业要求", "已修")[1:]
    official = {r[0]: _number(r[2]) for r in rows if len(r) == 3}
    if "总学分" not in official:
        raise ValueError("缺少已修总数")
    earned = official.pop("总学分")
    if round(sum(official.values()), 3) != earned:
        warnings.append("进度页各类学分之和与总数不同，总量按教务原值展示。")
    pending = next((r[-1] for r in rows if r and "未认定" in r[0]), "")
    if pending and not re.fullmatch(r"0(?:\.0+)?\s*分", pending):
        warnings.append(f"教务显示尚有未认定学分（{pending}），请查看认定结果。")

    passed = _earned(grades, warnings)
    rules, targets = _requirements(curriculum)
    targets["必修课"] = _number(totals[1])
    categories = {}
    for name, pattern in [
        ("必修课", None), ("专业选修课", r"总计\s*([\d.]+)\s*学分"),
        ("文化素质类", r"不少于\s*([\d.]+)\s*学分"), ("课外研学", r"不少于\s*([\d.]+)\s*学分"),
        ("思政类", r"选择性必修\s*([\d.]+)\s*学分"), ("外语类", r"限定选修\s*([\d.]+)\s*学分"),
    ]:
        if pattern and name not in rules:
            continue
        match = re.search(pattern, rules[name]) if pattern else None
        target = _number(match[1]) if match else targets.get(name)
        categories[name] = dict(target=target, credits=0, pending=0, items=[])
    pending_credits = _pending(courses, passed, curriculum, categories, warnings)
    passed = {code: row for code, row in passed.items() if row}
    for name, kind, nature, credits in passed.values():
        category = "必修课" if kind == "必修" else nature
        if category not in categories:
            warnings.append(f"《{name}》的课程性质为{nature}，请核实适用类别。")
            continue
        group = categories[category]
        group["credits"] = round(group["credits"] + credits, 3)
        group["items"].append(f"{name} · {credits:g}")
    research = _rows(summary, "研学类别", "学分")
    if "课外研学" in categories:
        group = categories["课外研学"]
        for row in research:
            credits = _number(row["学分"])
            group["items"].append(f'{row["研学类别"]} · {credits:g}')
            group["credits"] = round(group["credits"] + credits, 3)
        if "课外研学" in official and group["credits"] != official["课外研学"]:
            warnings.append("课外研学明细与教务汇总不符，按汇总计分，明细请核对。")
            group["credits"] = official["课外研学"]
    if round(sum(g["credits"] for g in categories.values()), 3) != earned:
        warnings.append("明细与教务已修总数未完全对应。请核对替代、免修或认定记录，分类差额仅供参考。")
    if round(sum(g["target"] or 0 for g in categories.values()), 3) != minimum:
        warnings.append("部分培养要求无法自动拆分，请在「培养要求」核对原文。")
    # 跨学期课按最后一次计分学期判断，零学分环节仍保留在培养要求中。
    required = {r[0]: (n, r[1]) for n, (_, block) in blocks.items() for r in block
                if r[2] == "必修" and _number(r[3]) > 0}
    enrolled = {c["code"] for c in courses}
    overdue = [name for code, (n, name) in required.items()
               if n <= current and code not in passed and code not in enrolled]
    return dict(semester=semester, program=program, graduation=graduation, minimum=minimum,
                earned=earned, official=official, categories=categories, rules=rules,
                term=current, suggested=suggested, taking=taking, pending=pending_credits, courses=courses,
                overdue=overdue, warnings=warnings)
