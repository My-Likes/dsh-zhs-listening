"""知到作业工具链：读题、保存、判分、重做。

这些脚本由 DSH 插件调用，也可以单独在运行目录里执行。
与 zhs 后端的关系：只依赖它的 session 与 API 封装，不复制业务逻辑。

设计要点（来自实战）：
- 选项顺序每次都会变，所以一律按「选项文本」匹配，不按 id 或序号
- 题目树里复合题按 父序号.子序号 编号，如 1.1 / 1.2
- 材料音频在父题的 listenData，问题音频在父题的 questionDatas
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

TAG = re.compile(r"<[^>]*>")
SCHOOL_ID = "5901"


def plain(html: str | None) -> str:
    """去掉 HTML 标签与多余空白，得到可比较的纯文本。"""
    text = TAG.sub(" ", html or "").replace("&nbsp;", " ")
    return re.sub(r"\s+", " ", text).strip()


def squash(text: str | None) -> str:
    """去掉全部空白并小写，用于容忍平台把单词拆成 "T hey" 这类情况。"""
    return re.sub(r"\s+", "", text or "").lower()


def load_backend() -> None:
    """把 zhs 加入 sys.path。优先本地源码，其次已安装的包。"""
    for candidate in (
        Path(__file__).resolve().parent.parent / "zhs" / "src",
        Path.cwd() / "zhs" / "src",
    ):
        if candidate.is_dir():
            sys.path.insert(0, str(candidate))


def open_session():
    """恢复 cookie 并完成 SSO，返回 (session, config)。"""
    load_backend()
    from zhs.cli.bootstrap import try_restore_cookies
    from zhs.config import ConfigManager
    from zhs.session import ZhsSession

    config = ConfigManager().load()
    session = ZhsSession(config)
    if not try_restore_cookies(session, config):
        raise RuntimeError("未登录，请先运行 zhs login 或调用 zhs_login 工具。")
    session.exam_sso_login()
    return session, config


def flatten(parts: list) -> list[dict[str, Any]]:
    """把题目树摊平成 [{label, node, parent}]，复合题编号为 1.1 / 1.2。"""
    rows: list[dict[str, Any]] = []
    index = 0
    for part in parts or []:
        for group in part.get("questionDtos") or []:
            index += 1
            children = group.get("questionChildrens") or []
            if children:
                for i, child in enumerate(children, 1):
                    rows.append({"label": f"{index}.{i}", "node": child, "parent": group})
            else:
                rows.append({"label": str(index), "node": group, "parent": None})
    return rows


def options_of(node: dict) -> list[dict[str, str]]:
    """返回 [{id, text}]。"""
    return [
        {"id": str(o.get("id")), "text": plain(o.get("content"))}
        for o in (node.get("questionOptions") or [])
    ]


def pick_option(node: dict, want_text: str) -> dict[str, str] | None:
    """按文本唯一匹配选项；命中 0 个或多个都返回 None。"""
    target = squash(want_text)
    hits = [o for o in options_of(node) if squash(o["text"]) == target]
    return hits[0] if len(hits) == 1 else None


def find_paper(session, config, name: str, course_index: int = 0):
    """按作业名找到列表项。"""
    from zhs.zhidao.course import ZhidaoCourseManager
    from zhs.zhidao.homework.scanner import HomeworkScanner

    course = ZhidaoCourseManager(session).get_course_list()[course_index]
    items = HomeworkScanner(session, config).scan_homework(str(course.recruit_id), int(course.course_id))
    for item in items:
        if item.exam_name == name:
            return item, course
    raise RuntimeError(f"找不到作业：{name}")


def fetch_paper(session, item, course) -> dict:
    """取题。已提交的卷子需要先 redo 才能 doHomework。"""
    detail = session.homework_do(
        recruit_id=str(course.recruit_id),
        student_exam_id=item.id,
        exam_id=item.exam_id,
        school_id=SCHOOL_ID,
        course_id=int(course.course_id),
    )
    return (detail.get("rt") or {}).get("examBase") or {}


def read_grades(session, item, course, base: dict) -> dict[str, Any]:
    """读逐题判分。getStuAnswerInfo 是唯一能拿到分数的接口。"""
    rows = flatten(base.get("workExamParts") or [])
    qids = [int(r["node"]["id"]) for r in rows if r["node"].get("id")]
    info = session.homework_get_answer(
        str(course.recruit_id), item.id, item.exam_id,
        SCHOOL_ID, int(course.course_id), qids,
    )
    answers = info.get("rt") or {}

    result = []
    total = got = 0.0
    for row in rows:
        node = row["node"]
        record = answers.get(str(node.get("id"))) or {}
        full = float(node.get("questionScore") or 0)
        score = float(record.get("score") or 0)
        total += full
        got += score
        opts = options_of(node)
        submitted_id = str(record.get("answer") or "")
        result.append({
            "label": row["label"],
            "full": full,
            "got": score,
            "correct": full > 0 and score >= full,
            "submitted": next((o["text"] for o in opts if o["id"] == submitted_id), ""),
            "options": [o["text"] for o in opts],
        })
    return {"total": total, "got": got, "rows": result}
