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
from concurrent.futures import Future
from pathlib import Path
from threading import Thread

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
except ImportError:  # pragma: no cover
    print(json.dumps({"event": "error", "detail": "无法导入 zhs"}, ensure_ascii=False), flush=True)
    raise SystemExit(1)


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--image-path", required=True, help="二维码 PNG 保存路径")
    parser.add_argument("--workdir", default="", help="运行目录（含 .zhs/），为空则用当前目录")
    parser.add_argument("--timeout", type=int, default=None, help="独立运行时的登录超时秒数，插件由宿主管理超时")
    args = parser.parse_args()
    if args.timeout is not None and args.timeout <= 0:
        parser.error("--timeout 必须为正整数")

    if args.workdir:
        workdir = Path(args.workdir).expanduser()
        workdir.mkdir(parents=True, exist_ok=True)
        os.chdir(workdir)

    image_path = Path(args.image_path)
    image_path.parent.mkdir(parents=True, exist_ok=True)

    manager_config = ConfigManager()
    config = manager_config.load()
    if not config.save_cookies:
        emit({"event": "error", "reason": "save_disabled"})
        return 1
    if not manager_config.config_path.exists():
        manager_config.save(config)
    session = ZhsSession(config)
    manager = LoginManager(session, config)

    def on_qr(img_bytes: bytes) -> None:
        image_path.write_bytes(img_bytes)
        emit({"event": "qr", "path": str(image_path)})

    def on_scanned() -> None:
        emit({"event": "scanned"})

    def login():
        return manager.login_with_qr(on_qr, image_path=str(image_path), on_scanned=on_scanned)

    try:
        if args.timeout is None:
            result = login()
        else:
            pending = Future()

            def poll():
                try:
                    pending.set_result(login())
                except Exception as exc:
                    pending.set_exception(exc)

            Thread(target=poll, daemon=True).start()
            result = pending.result(timeout=args.timeout)
    except TimeoutError:
        emit({"event": "timeout"})
        return 1
    except LoginFailed as exc:
        message = str(exc)
        if "过期" in message or "expired" in message.lower():
            emit({"event": "expired"})
        elif "超时" in message or "timeout" in message.lower():
            emit({"event": "timeout"})
        else:
            emit({"event": "error"})
        return 1
    except Exception:  # pragma: no cover
        emit({"event": "error", "detail": "登录失败"})
        return 1

    if not result.success:
        emit({"event": "error", "detail": "登录未成功"})
        return 1

    # 只通过事件报告结果。凭据始终留在后端的数据目录。
    try:
        if not result.cookies:
            raise ValueError("empty cookies")
        save_login_cookies(config, result.cookies)
    except Exception:
        emit({"event": "error", "reason": "save_failed"})
        return 1
    emit({"event": "ok"})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
