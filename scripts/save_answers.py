"""按选项文本保存答案，可选提交。

用法：
    python save_answers.py --answers answers.json [--submit] [--redo] [--only 第三章]

answers.json 格式：
    {"第三章单元测试": {"1.1": "选项文本", "2": "对"}}
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from zhs_common import fetch_paper, find_paper, flatten, open_session, pick_option


def plan_answers(base, want, require_complete):
    rows = flatten(base.get("workExamParts") or [])
    if not rows:
        raise ValueError("试卷没有题目，已停止")
    unknown = set(want) - {row["label"] for row in rows}
    if unknown:
        raise ValueError("答案含未知题号：" + "、".join(sorted(unknown)))

    plan, skipped = [], []
    seen = set()
    for row in rows:
        label, node = row["label"], row["node"]
        target = want.get(label)
        if not isinstance(target, str) or not target.strip():
            if require_complete or label in want:
                skipped.append({"label": label, "reason": "缺少答案"})
            continue
        option = pick_option(node, target)
        eid = node.get("eid")
        if not eid or eid in seen:
            skipped.append({"label": label, "reason": "题目标识缺失或重复"})
        elif option is None:
            skipped.append({"label": label, "reason": "选项无法唯一匹配"})
        else:
            plan.append((label, node, option))
            seen.add(eid)
    if not plan and not skipped:
        raise ValueError("没有可保存的答案")
    return plan, skipped


def check_write(result):
    # 固定后端会对失败状态抛异常，同时兼容直接返回失败标志的后端。
    if result is False or (isinstance(result, dict) and (
        result.get("success") is False or result.get("rt") is False
        or str(result.get("status", "200")) != "200"
    )):
        raise RuntimeError("平台未确认写入成功")


def save_paper(session, item, course, school, want, args, entry):
    if not isinstance(want, dict) or not want:
        raise ValueError("答案不能为空，且须按题号提供")
    recruit = str(course.recruit_id)
    cid = int(course.course_id)
    if args.redo:
        # 先用已提交卷核对题目，避免在缺题、错卷时消耗重做次数。
        detail = session.homework_look(
            recruit_id=recruit, student_exam_id=item.id, exam_id=item.exam_id,
            school_id=school, course_id=cid,
        )
        old = (detail.get("rt") or {}).get("examBase") or {}
        _, entry["skipped"] = plan_answers(old, want, True)
        if entry["skipped"]:
            return
        check_write(session.homework_redo(recruit, item.exam_id, cid))
        entry["reset"] = True

    # 重置后选项 ID 及顺序可能改变，必须用新卷重新匹配。
    base = fetch_paper(session, item, course, school)
    plan, entry["skipped"] = plan_answers(base, want, args.submit or args.redo)
    if entry["skipped"]:
        return

    for label, node, option in plan:
        answer_item = {
            "examId": item.exam_id, "recruitId": recruit, "stuExamId": item.id,
            "eid": node["eid"], "schoolId": school, "deviceId": "", "examType": "",
            "fromType": 3, "answer": option["id"], "dataIds": "",
            "questionType": (node.get("questionType") or {}).get("id"),
        }
        try:
            check_write(session.homework_save_answer(answer_item, recruit))
        except Exception as exc:
            entry["skipped"].append({"label": label, "reason": f"保存失败 {exc}"})
            return
        entry["saved"] += 1

    if args.submit:
        result = session.homework_submit(recruit, item.exam_id, item.id, entry["saved"])
        check_write(result)
        entry["submitted"] = True
        entry["score"] = (result.get("rt") or {}).get("score")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--answers", required=True, help="答案 JSON 路径")
    parser.add_argument("--submit", action="store_true", help="保存后提交")
    parser.add_argument("--redo", action="store_true", help="提交前先重置（重做）")
    parser.add_argument("--only", default="", help="只处理名称完全相同的作业")
    parser.add_argument("--course", type=int)
    parser.add_argument("--exam-id", default="")
    args = parser.parse_args()
    answers = json.loads(Path(args.answers).read_text(encoding="utf-8-sig"))
    if not isinstance(answers, dict) or not answers or (args.only and args.only not in answers):
        print("未找到指定作业的答案，已停止。", file=sys.stderr)
        return 1
    if args.only:
        answers = {args.only: answers[args.only]}

    session, config = open_session()
    school = session.exam_get_login_school_info()
    report = []
    for name, want in answers.items():
        entry = {"paper": name, "saved": 0, "skipped": []}
        report.append(entry)
        try:
            item, course = find_paper(session, config, name, args.course, args.exam_id)
            save_paper(session, item, course, school, want, args, entry)
        except Exception as exc:
            entry["error"] = str(exc) or type(exc).__name__
        if "error" in entry or entry["skipped"]:
            print(f"{name} 处理失败，已停止后续操作。", file=sys.stderr)
            break

    print(json.dumps(report, ensure_ascii=False, separators=(",", ":")))
    return int(any("error" in entry or entry["skipped"] for entry in report))


if __name__ == "__main__":
    raise SystemExit(main())
