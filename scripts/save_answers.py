"""按选项文本保存答案，可选提交。

选项顺序每次都会变，所以只按文本匹配，不依赖 id 或序号。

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

sys.path.insert(0, str(Path(__file__).resolve().parent))

from zhs_common import (  # noqa: E402
    SCHOOL_ID, fetch_paper, find_paper, flatten, open_session, pick_option,
)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--answers", required=True, help="答案 JSON 路径")
    parser.add_argument("--submit", action="store_true", help="保存后提交")
    parser.add_argument("--redo", action="store_true", help="提交前先重置（重做）")
    parser.add_argument("--only", default="", help="只处理名称包含该字符串的作业")
    args = parser.parse_args()

    answers = json.loads(Path(args.answers).read_text(encoding="utf-8-sig"))
    session, config = open_session()

    report = []
    for paper_name, want in answers.items():
        if args.only and args.only not in paper_name:
            continue

        try:
            item, course = find_paper(session, config, paper_name)
        except RuntimeError as exc:
            report.append({"paper": paper_name, "error": str(exc)})
            print(f"{paper_name}: {exc}", file=sys.stderr)
            continue

        if args.redo:
            try:
                session.homework_redo(str(course.recruit_id), item.exam_id, int(course.course_id))
                print(f"{paper_name}: 已重置", file=sys.stderr)
            except Exception as exc:
                print(f"{paper_name}: 重置失败 {exc}", file=sys.stderr)

        try:
            base = fetch_paper(session, item, course)
        except Exception as exc:
            report.append({"paper": paper_name, "error": f"取题失败: {exc}"})
            print(f"{paper_name}: 取题失败 {exc}", file=sys.stderr)
            continue

        saved, skipped = [], []
        for row in flatten(base.get("workExamParts") or []):
            label = row["label"]
            target = want.get(label)
            if not target:
                continue
            node = row["node"]
            option = pick_option(node, target)
            if option is None:
                skipped.append({"label": label, "reason": "选项无法唯一匹配", "want": target[:50]})
                continue

            answer_item = {
                "examId": item.exam_id,
                "recruitId": str(course.recruit_id),
                "stuExamId": item.id,
                "eid": node.get("eid"),
                "schoolId": SCHOOL_ID,
                "deviceId": "",
                "examType": "",
                "fromType": 3,
                "answer": option["id"],
                "dataIds": "",
                "questionType": (node.get("questionType") or {}).get("id"),
            }
            try:
                session.homework_save_answer(answer_item, str(course.recruit_id))
                saved.append({"label": label, "option": option["text"][:60]})
            except Exception as exc:
                skipped.append({"label": label, "reason": f"保存失败 {exc}"})

        entry = {"paper": paper_name, "saved": len(saved), "skipped": skipped}
        # 有题没保存上就不要提交，避免交上去一份残缺的卷子
        if args.submit and saved and not skipped:
            try:
                res = session.homework_submit(
                    str(course.recruit_id), item.exam_id, item.id, len(saved),
                )
                entry["submit"] = res
                score = ((res.get("rt") or {}).get("score"))
                print(f"{paper_name}: 保存 {len(saved)} 题，提交得分 {score}", file=sys.stderr)
            except Exception as exc:
                entry["submitError"] = str(exc)
                print(f"{paper_name}: 提交失败 {exc}", file=sys.stderr)
        else:
            print(f"{paper_name}: 保存 {len(saved)} 题", file=sys.stderr)

        for sk in skipped:
            print(f"   跳过 {sk['label']}: {sk['reason']}", file=sys.stderr)
        report.append(entry)

    print(json.dumps(report, ensure_ascii=False, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
