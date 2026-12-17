"""扫码登录：生成二维码、等待确认、保存 cookie。

由插件以子进程方式调用，输出 JSON 事件到 stdout（每行一个），便于宿主实时读取进度。

注意：zhs 后端把数据目录写成相对路径 `.zhs`（见 zhs/utils/path.py），
所以必须在运行目录里执行，否则 cookie 会存到错误位置。脚本用 --workdir 显式切换。

用法：
    python login_qr.py --image-path <二维码保存路径> --workdir <运行目录> [--timeout 180]

输出（逐行 JSON）：
    {"event": "qr", "path": "..."}        二维码已生成
    {"event": "scanned"}                  已扫码，等待确认
    {"event": "ok"}                       登录成功，cookie 已保存
    {"event": "expired"}                  二维码过期
    {"event": "timeout"}                  等待超时
    {"event": "error", "detail": "..."}   出错
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

for candidate in (
    Path(__file__).resolve().parent.parent / "zhs" / "src",
    Path.cwd() / "zhs" / "src",
):
    if candidate.is_dir():
        sys.path.insert(0, str(candidate))

try:
    from zhs.cli.bootstrap import save_login_cookies
    from zhs.config import ConfigManager
    from zhs.exceptions import LoginFailed
    from zhs.login import LoginManager
    from zhs.session import ZhsSession
except ImportError as exc:  # pragma: no cover
    print(json.dumps({"event": "error", "detail": f"无法导入 zhs：{exc}"}, ensure_ascii=False), flush=True)
    raise SystemExit(1)


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--image-path", required=True, help="二维码 PNG 保存路径")
    parser.add_argument("--workdir", default="", help="运行目录（含 .zhs/），为空则用当前目录")
    parser.add_argument("--timeout", type=int, default=180, help="等待扫码的秒数")
    args = parser.parse_args()

    if args.workdir:
        workdir = Path(args.workdir).expanduser()
        workdir.mkdir(parents=True, exist_ok=True)
        os.chdir(workdir)

    image_path = Path(args.image_path)
    image_path.parent.mkdir(parents=True, exist_ok=True)

    config = ConfigManager().load()
    session = ZhsSession(config)
    manager = LoginManager(session, config)

    state = {"emitted": False}

    def on_qr(img_bytes: bytes) -> None:
        image_path.write_bytes(img_bytes)
        state["emitted"] = True
        emit({"event": "qr", "path": str(image_path)})

    def on_scanned() -> None:
        emit({"event": "scanned"})

    try:
        result = manager.login_with_qr(
            on_qr,
            image_path=str(image_path),
            on_scanned=on_scanned,
        )
    except LoginFailed as exc:
        message = str(exc)
        if "过期" in message or "expired" in message.lower():
            emit({"event": "expired", "detail": message})
        elif "超时" in message or "timeout" in message.lower():
            emit({"event": "timeout", "detail": message})
        else:
            emit({"event": "error", "detail": message})
        return 1
    except Exception as exc:  # pragma: no cover
        emit({"event": "error", "detail": f"{type(exc).__name__}: {exc}"})
        return 1

    if not result.success:
        emit({"event": "error", "detail": "登录未成功"})
        return 1

    # 登录已成功，cookie 必须落盘，否则等于白扫。
    # 子进程可能无权写运行目录，此时把 cookie 序列化后回传，由调用方（宿主）写入。
    try:
        from zhs.utils.cookie import cookies_to_list
        serialized = cookies_to_list(result.cookies)
    except Exception:
        serialized = None

    # 顺手把 IRisk 设备指纹（cookie gdxidpyhxdE）交回，供自动过码使用
    fp = ""
    try:
        from urllib.parse import unquote
        for item in serialized or []:
            if item.get("name") == "gdxidpyhxdE":
                fp = unquote(item.get("value") or "")
                break
    except Exception:
        pass

    try:
        save_login_cookies(config, result.cookies)
        emit({"event": "ok", "image": str(image_path), "fp": fp})
    except Exception as exc:
        emit({
            "event": "ok",
            "image": str(image_path),
            "saveError": f"{type(exc).__name__}: {exc}",
            "cookies": serialized,
            "fp": fp,
        })
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
