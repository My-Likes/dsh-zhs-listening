"""把验证码自动求解写进 .zhs/config.toml。

fp（IRisk 设备指纹）只能从浏览器 cookie `gdxidpyhxdE` 采集后手动传入。
本脚本负责把 fp 与识图模型配置写进 TOML，并处理反斜杠转义。

用法：
    python enable_captcha.py --workdir <运行目录> --fp <指纹> [--api-key K] [--base-url U] [--model M]
    python enable_captcha.py --workdir <运行目录> --from-cookies <cookies.json>
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import unquote

FP_COOKIE = "gdxidpyhxdE"


def validate_fp(fp: str) -> list[str]:
    """与后端 zhs.captcha.fp 相同的校验规则。"""
    import re

    problems = []
    if not fp:
        return ["fp 为空"]
    if not (150 <= len(fp) <= 260):
        problems.append(f"长度异常: {len(fp)}（预期约 190）")
    if not re.search(r":\d{13}$", fp):
        problems.append("尾段不是 :13位毫秒时间戳")
    if "%" in fp:
        problems.append("疑似未做 decodeURIComponent（含 %xx）")
    return problems


def fp_from_cookies(path: Path) -> str:
    data = json.loads(path.read_text(encoding="utf-8"))
    items = data if isinstance(data, list) else data.get("cookies") or []
    for item in items:
        if item.get("name") == FP_COOKIE:
            return unquote(item.get("value") or "")
    return ""


def read_section(lines: list[str], name: str) -> tuple[int, int]:
    """返回 [start, end) 行区间；不存在时 start 为 -1。"""
    start = -1
    for i, line in enumerate(lines):
        if line.strip() == f"[{name}]":
            start = i
            continue
        if start >= 0 and line.strip().startswith("[") and line.strip().endswith("]"):
            return start, i
    return (start, len(lines)) if start >= 0 else (-1, -1)


def upsert(lines: list[str], name: str, values: dict[str, str]) -> list[str]:
    start, end = read_section(lines, name)
    body = [f"{k} = {v}" for k, v in values.items()]
    if start < 0:
        if lines and lines[-1].strip():
            lines.append("")
        lines.append(f"[{name}]")
        lines.extend(body)
        return lines

    # 已有段落：逐键替换，缺的补在段末
    existing = {}
    for i in range(start + 1, end):
        stripped = lines[i].strip()
        if "=" in stripped and not stripped.startswith("#"):
            key = stripped.split("=", 1)[0].strip()
            existing[key] = i
    insert_at = end
    for key, rendered in zip(values, body):
        if key in existing:
            lines[existing[key]] = rendered
        else:
            lines.insert(insert_at, rendered)
            insert_at += 1
    return lines


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workdir", required=True)
    parser.add_argument("--fp", default="")
    parser.add_argument("--from-cookies", default="")
    parser.add_argument("--api-key", default="")
    parser.add_argument("--base-url", default="")
    parser.add_argument("--model", default="")
    parser.add_argument("--disable", action="store_true")
    args = parser.parse_args()

    workdir = Path(args.workdir).expanduser()
    config = workdir / ".zhs" / "config.toml"
    if not config.exists():
        print(json.dumps({"status": "error", "detail": f"找不到 {config}"}, ensure_ascii=False))
        return 1

    if args.disable:
        lines = config.read_text(encoding="utf-8").splitlines()
        lines = upsert(lines, "captcha", {"enabled": "false"})
        config.write_text("\n".join(lines) + "\n", encoding="utf-8")
        print(json.dumps({"status": "ok", "detail": "已关闭验证码自动求解"}, ensure_ascii=False))
        return 0

    fp = args.fp.strip()
    if not fp and args.from_cookies:
        fp = fp_from_cookies(Path(args.from_cookies).expanduser())
    if not fp:
        print(json.dumps({
            "status": "error",
            "detail": f"没有 fp。请从浏览器 cookie `{FP_COOKIE}` 取值（需 decodeURIComponent）后传入。",
        }, ensure_ascii=False))
        return 1

    problems = validate_fp(fp)
    if problems:
        print(json.dumps({"status": "error", "detail": "fp 格式不合法", "problems": problems}, ensure_ascii=False))
        return 1

    # fp 用单引号字面量，避免反斜杠被 TOML 转义
    values = {"enabled": "true", "fp": f"'{fp}'"}
    if args.api_key:
        values["api_key"] = f"'{args.api_key}'"
    if args.base_url:
        values["base_url"] = json.dumps(args.base_url, ensure_ascii=False)
    if args.model:
        values["model"] = f"'{args.model}'"

    lines = config.read_text(encoding="utf-8").splitlines()
    lines = upsert(lines, "captcha", values)
    config.write_text("\n".join(lines) + "\n", encoding="utf-8")

    print(json.dumps({
        "status": "ok",
        "fpLength": len(fp),
        "path": str(config),
        "detail": "已启用验证码自动求解。滑块只需 OpenCV；点选还需 api_key 与支持图片输入的 model。",
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
