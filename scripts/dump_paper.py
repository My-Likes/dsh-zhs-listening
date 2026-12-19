"""导出作业的题目、选项与音频地址，可选下载音频。

关键位置（实战踩过坑）：
- 材料音频在父题的 `listenData.url`，不是 `questionDatas`
- 问题音频在父题的 `questionDatas`
- 子题通常只有选项，没有自己的音频

用法：
    python dump_paper.py --name 第一章单元测试 [--out 目录] [--download]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))

from zhs_common import fetch_paper, find_paper, flatten, open_session, options_of  # noqa: E402


def collect_media(rows: list[dict]) -> list[dict]:
    """收集材料与问题音频，按 (label, kind, url) 去重。"""
    media, seen = [], set()

    def add(label: str, kind: str, url: str, name: str = "") -> None:
        if not url or (label, kind, url) in seen:
            return
        seen.add((label, kind, url))
        suffix = Path(urlsplit(url).path).suffix.lower()
        if not re.fullmatch(r"\.[a-z0-9]{1,8}", suffix):
            suffix = ".mp3"
        media.append({
            "label": label,
            "kind": kind,
            "url": url,
            "suffix": suffix,
            "file": hashlib.sha256(url.encode()).hexdigest()[:24] + suffix,
            "name": name,
        })

    for row in rows:
        parent, node, label = row["parent"], row["node"], row["label"]
        # 材料音频：父题 listenData
        if parent is not None:
            listen = parent.get("listenData") or {}
            add(label, "material", listen.get("url") or "", listen.get("name") or "")
        else:
            listen = node.get("listenData") or {}
            add(label, "material", listen.get("url") or "", listen.get("name") or "")
        # 问题音频：父题（或自身）questionDatas
        holder = parent if parent is not None else node
        for data in holder.get("questionDatas") or []:
            add(label, "question", data.get("url") or "", data.get("name") or "")
        if parent is not None:
            for data in node.get("questionDatas") or []:
                add(label, "question", data.get("url") or "", data.get("name") or "")
    return media


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--name", required=True, help="作业名称")
    parser.add_argument("--out", default="", help="导出目录，默认 ./exports/<作业名>")
    parser.add_argument("--download", action="store_true", help="下载音频文件")
    parser.add_argument("--course", type=int)
    parser.add_argument("--exam-id", default="")
    args = parser.parse_args()

    session, config = open_session()
    item, course = find_paper(session, config, args.name, args.course, args.exam_id)
    base = fetch_paper(session, item, course, session.exam_get_login_school_info())

    rows = flatten(base.get("workExamParts") or [])
    questions = [{
        "label": row["label"],
        "type": (row["node"].get("questionType") or {}).get("name"),
        "score": row["node"].get("questionScore"),
        "eid": row["node"].get("eid"),
        "qid": row["node"].get("id"),
        "options": options_of(row["node"]),
    } for row in rows]

    media = collect_media(rows)
    folder = re.sub(r'[<>:"/\\|?*]', "_", args.name).strip(". ") or str(item.exam_id)
    out_dir = Path(args.out) if args.out else Path("exports") / folder
    out_dir.mkdir(parents=True, exist_ok=True)

    payload = {
        "paper": item.exam_name,
        "courseId": course.course_id,
        "examId": item.exam_id,
        "stuExamId": item.id,
        "totalScore": item.total_score,
        "questions": questions,
        "media": media,
    }
    (out_dir / "questions.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    downloaded = reused = failed = 0
    files = {entry["file"]: entry["url"] for entry in media}
    if args.download and media:
        import httpx

        with httpx.Client(timeout=180, follow_redirects=True) as client:
            for name, url in files.items():
                target = out_dir / name
                if target.is_file() and target.stat().st_size > 0:
                    reused += 1
                    continue
                try:
                    resp = client.get(url)
                    resp.raise_for_status()
                    if not resp.content:
                        raise ValueError("音频为空")
                    temp = target.with_suffix(".part")
                    temp.write_bytes(resp.content)
                    temp.replace(target)
                    downloaded += 1
                except Exception as exc:
                    failed += 1
                    print(f"下载失败 {name} ({type(exc).__name__})", file=sys.stderr)

    print(json.dumps({
        "status": "error" if failed else "ok",
        "paper": item.exam_name,
        "questions": len(questions),
        "media": len(media),
        "downloaded": downloaded,
        "reused": reused,
        "failed": failed,
        "directory": str(out_dir),
    }, ensure_ascii=False, separators=(",", ":")))
    return int(bool(failed))


if __name__ == "__main__":
    raise SystemExit(main())
