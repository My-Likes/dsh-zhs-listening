"""比对两份作业的题目，把旧答案映射到新账号，按选项文本匹配。

换账号或重做后复用已验证答案时使用。选项顺序会变，所以只按文本比较。

用法：
    python reuse_answers.py --answers old.json --papers papers.json [--out reuse.json]

old.json   ：{作业名: [[题号, 答案, 置信度, 依据], ...]} 或 {作业名: {题号: 答案}}
papers.json：dump_paper.py 的输出列表，或 {作业名: {"questions": [...]}} 映射
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from zhs_common import squash  # noqa: E402


def normalize_old(data: dict) -> dict[tuple[str, str], str]:
    """把两种旧格式统一成 (作业名, 题号) -> 答案文本。"""
    index: dict[tuple[str, str], str] = {}
    for paper, entries in data.items():
        if isinstance(entries, dict):
            for label, value in entries.items():
                text = value if isinstance(value, str) else (value or {}).get("answer")
                if isinstance(text, str) and text.strip():
                    index[(paper, str(label))] = text.strip()
        elif isinstance(entries, list):
            for row in entries:
                if isinstance(row, list) and len(row) >= 2:
                    index[(paper, str(row[0]))] = str(row[1]).strip()
    return index


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--answers", required=True, help="旧答案 JSON")
    parser.add_argument("--papers", required=True, help="题目 JSON")
    parser.add_argument("--out", default="", help="输出路径，默认打印到 stdout")
    args = parser.parse_args()

    old = normalize_old(json.loads(Path(args.answers).read_text(encoding="utf-8-sig")))
    raw = json.loads(Path(args.papers).read_text(encoding="utf-8-sig"))

    papers: list[dict]
    if isinstance(raw, list):
        papers = raw
    elif "questions" in raw:
        papers = [raw]
    else:
        papers = [{"paper": k, **v} for k, v in raw.items() if isinstance(v, dict)]

    result: dict[str, dict[str, str]] = {}
    missing: list[dict] = []
    for paper in papers:
        name = paper.get("paper") or paper.get("name") or ""
        answers: dict[str, str] = {}
        for question in paper.get("questions") or []:
            label = str(question.get("label"))
            prev = old.get((name, label))
            if not prev:
                missing.append({"paper": name, "label": label, "reason": "旧答案没有这题"})
                continue
            options = [
                o.get("text") if isinstance(o, dict) else str(o)
                for o in (question.get("options") or [])
            ]
            target = squash(prev)
            hits = [o for o in options if squash(o) == target]
            if len(hits) != 1:
                missing.append({
                    "paper": name,
                    "label": label,
                    "reason": "选项对不上",
                    "oldAnswer": prev,
                    "options": options,
                })
                continue
            answers[label] = hits[0]
        result[name] = answers

    payload = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(payload, encoding="utf-8")

    total = sum(len(v) for v in result.values())
    print(json.dumps({
        "status": "ok",
        "papers": len(result),
        "reusable": total,
        "missing": missing,
    }, ensure_ascii=False, separators=(",", ":")), file=sys.stderr)

    if not args.out:
        print(payload)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
