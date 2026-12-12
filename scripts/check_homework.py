"""判分核对助手：调用知到接口读取一份作业的逐题得分。

由 DSH 插件以子进程方式调用，输出 JSON 到 stdout。

用法：
    python check_homework.py --url <作业链接> [--tried <json>]

输出：
    {
      "status": "ok",
      "title": "...",
      "total": 15, "got": 13,
      "remainingRedos": 2,
      "questions": [
        {"label": "1.1", "score": 1, "full": 1, "correct": true,
         "submitted": "选项内容", "options": ["...", "..."]}
      ]
    }
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

# 允许从 zhs 源码或已安装包导入
for candidate in (
    Path(__file__).resolve().parent / "zhs" / "src",
    Path.cwd() / "zhs" / "src",
):
    if candidate.is_dir():
        sys.path.insert(0, str(candidate))

try:
    from zhs.cli.bootstrap import try_restore_cookies
    from zhs.config import ConfigManager
    from zhs.session import ZhsSession
except ImportError as exc:  # pragma: no cover
    print(json.dumps({"status": "error", "detail": f"无法导入 zhs：{exc}"}, ensure_ascii=False))
    raise SystemExit(1)

HOST = "onlineexamh5new.zhihuishu.com"
ROUTE = re.compile(r"dohomework/([^/]+)/([^/]+)/([^/]+)/([^/]+)/([^/]+)")
TAG = re.compile(r"<[^>]*>")


def plain(html: str | None) -> str:
    text = TAG.sub(" ", html or "")
    text = text.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
    return re.sub(r"\s+", " ", text).strip()


def parse_url(url: str) -> dict[str, str]:
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.netloc.lower() != HOST or parts.path != "/stuExamWeb.html":
        raise ValueError("请传入从浏览器复制的知到作业答题页链接。")
    match = ROUTE.search(parts.fragment)
    if not match:
        raise ValueError("链接里找不到 dohomework 参数。")
    recruit, stu, exam, course, school = (unquote(g) for g in match.groups())
    return {
        "recruit_id": recruit,
        "stu_exam_id": stu,
        "exam_id": exam,
        "course_id": course,
        "school_id": school,
    }


def collect(parts: list) -> list[dict]:
    out: list[dict] = []
    index = 0
    for part in parts:
        for group in part.get("questionDtos") or []:
            index += 1
            children = group.get("questionChildrens") or []
            if children:
                for i, child in enumerate(children, 1):
                    out.append({"label": f"{index}.{i}", "node": child})
            else:
                out.append({"label": str(index), "node": group})
    return out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True)
    args = parser.parse_args()

    try:
        params = parse_url(args.url)
    except ValueError as exc:
        print(json.dumps({"status": "error", "detail": str(exc)}, ensure_ascii=False))
        return 1

    config = ConfigManager().load()
    session = ZhsSession(config)
    if not try_restore_cookies(session, config):
        print(json.dumps({"status": "error", "detail": "未登录，请先运行 zhs login。"}, ensure_ascii=False))
        return 1

    try:
        session.exam_sso_login()
    except Exception as exc:
        print(json.dumps({"status": "error", "detail": f"SSO 认证失败：{exc}"}, ensure_ascii=False))
        return 1

    try:
        detail = session.homework_look(
            recruit_id=params["recruit_id"],
            student_exam_id=params["stu_exam_id"],
            exam_id=params["exam_id"],
            school_id=params["school_id"],
            course_id=params["course_id"],
        )
    except Exception as exc:
        print(json.dumps({"status": "error", "detail": f"读取作业失败：{exc}"}, ensure_ascii=False))
        return 1

    rt = detail.get("rt") or {}
    base = rt.get("examBase") or {}
    rows = collect(base.get("workExamParts") or [])
    ids = [int(r["node"]["id"]) for r in rows if r["node"].get("id")]
    if not ids:
        print(json.dumps({"status": "error", "detail": "作业未返回题目 ID。"}, ensure_ascii=False))
        return 1

    try:
        info = session.homework_get_answer(
            params["recruit_id"], params["stu_exam_id"], params["exam_id"],
            params["school_id"], params["course_id"], ids,
        )
    except Exception as exc:
        print(json.dumps({"status": "error", "detail": f"读取判分失败：{exc}"}, ensure_ascii=False))
        return 1

    answers = info.get("rt") or {}
    questions = []
    got = total = 0.0
    for row in rows:
        node = row["node"]
        record = answers.get(str(node.get("id"))) or {}
        full = float(node.get("questionScore") or 0)
        score = float(record.get("score") or 0)
        total += full
        got += score
        options = [
            {"id": str(o.get("id")), "text": plain(o.get("content"))}
            for o in (node.get("questionOptions") or [])
        ]
        submitted_id = str(record.get("answer") or "")
        submitted = next((o["text"] for o in options if o["id"] == submitted_id), "")
        questions.append({
            "label": row["label"],
            "score": score,
            "full": full,
            "correct": full > 0 and score >= full,
            "submitted": submitted,
            "options": [o["text"] for o in options],
        })

    # 重做额度需要查作业列表
    remaining = None
    try:
        listing = session.homework_query(
            f"{session.urls.homework}/studentExam/gateway/t/v1/student/getStudentHomework",
            {
                "recruitId": params["recruit_id"],
                "courseId": int(params["course_id"]),
                "flag": 2,
                "pageSize": 100,
                "pageNum": 0,
            },
        )
        for item in (listing.get("rt") or {}).get("studentHomeworkList") or []:
            if str(item.get("examId")) == params["exam_id"]:
                back = int(item.get("backNum") or 0)
                mark = int(item.get("isMarking") or 0)
                remaining = max(0, back - mark)
                break
    except Exception:
        pass

    print(json.dumps({
        "status": "ok",
        "title": plain(base.get("name")),
        "total": total,
        "got": got,
        "remainingRedos": remaining,
        "questions": questions,
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
