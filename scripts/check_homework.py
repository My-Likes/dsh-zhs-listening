"""读一份作业的逐题判分，输出 JSON。

用法：
    python check_homework.py --url <作业链接>
    python check_homework.py --name 第三章单元测试
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))

from zhs_common import find_paper, open_session, read_grades  # noqa: E402

HOST = "onlineexamh5new.zhihuishu.com"


def parse_url(url: str) -> dict[str, str]:
    """从答题页链接里取出五个 ID。"""
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.netloc.lower() != HOST or parts.path != "/stuExamWeb.html":
        raise ValueError("请传入从浏览器复制的知到作业答题页链接。")
    segments = [s for s in parts.fragment.split("/") if s]
    try:
        index = segments.index("dohomework")
    except ValueError as exc:
        raise ValueError("链接里找不到 dohomework 参数。") from exc
    tail = segments[index + 1:]
    if len(tail) < 5:
        raise ValueError("链接参数不完整，需要 recruitId/stuExamId/examId/courseId/schoolId。")
    recruit, stu, exam, course, school = (unquote(x) for x in tail[:5])
    return {
        "recruit_id": recruit,
        "stu_exam_id": stu,
        "exam_id": exam,
        "course_id": course,
        "school_id": school,
    }


def remaining_redos(session, config, course, exam_id, item) -> int:
    """剩余重做次数 = backNum - isMarking。"""
    back = getattr(item, "back_num", None)
    mark = getattr(item, "is_marking", None)
    if back is not None:
        return max(0, int(back) - int(mark or 0))
    try:
        from zhs.zhidao.homework.scanner import HomeworkScanner

        for it in HomeworkScanner(session, config).scan_homework(
            str(course.recruit_id), int(course.course_id)
        ):
            if str(it.exam_id) == str(exam_id):
                return max(0, int(it.back_num) - int(it.is_marking))
    except Exception:
        pass
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="", help="作业答题页链接")
    parser.add_argument("--name", default="", help="作业名称（与 --url 二选一）")
    parser.add_argument("--course", type=int)
    parser.add_argument("--exam-id", default="")
    parser.add_argument("--wrong-only", action="store_true", help="保留整卷总分，仅输出错题明细")
    args = parser.parse_args()

    if not args.url and not args.name:
        print(json.dumps({"status": "error", "detail": "请提供 --url 或 --name。"}, ensure_ascii=False))
        return 1

    try:
        session, config = open_session()
    except Exception as exc:
        print(json.dumps({"status": "error", "detail": str(exc)}, ensure_ascii=False))
        return 1

    try:
        if args.url:
            params = parse_url(args.url)
            item = type("Item", (), {
                "id": params["stu_exam_id"],
                "exam_id": params["exam_id"],
                "exam_name": args.url,
            })()
            course = type("Course", (), {
                "recruit_id": params["recruit_id"],
                "course_id": int(params["course_id"]),
            })()
            school = params["school_id"]
        else:
            item, course = find_paper(session, config, args.name, args.course, args.exam_id)
            school = session.exam_get_login_school_info()

        detail = session.homework_look(
            recruit_id=str(course.recruit_id), student_exam_id=item.id,
            exam_id=item.exam_id, school_id=school, course_id=int(course.course_id),
        )
        base = (detail.get("rt") or {}).get("examBase") or {}
        grades = read_grades(session, item, course, base, school, wrong_only=args.wrong_only)
        remaining = remaining_redos(session, config, course, item.exam_id, item)
    except Exception as exc:
        print(json.dumps({"status": "error", "detail": f"读取判分失败: {exc}"}, ensure_ascii=False))
        return 1

    title = base.get("name") or args.name
    print(json.dumps({
        "status": "ok",
        "title": title,
        "total": grades["total"],
        "got": grades["got"],
        "perfect": grades["total"] > 0 and grades["got"] >= grades["total"],
        "remainingRedos": remaining,
        "questions": grades["rows"],
    }, ensure_ascii=False, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
