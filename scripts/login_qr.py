"""知到登录入口。保留 login_qr.py 文件名和原有扫码调用方式。

--method qr        扫码登录（默认）
--method session   仅校验本地会话
--method auto      本地会话缺失或失效时改为扫码
--method password  使用本机配置，单次登录

输出仅含状态、固定错误标识和二维码路径。凭据不经命令行或事件传递。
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


def check_session(config) -> str:
    from zhs.api.session_auth import SessionStatus, verify_session
    from zhs.cli.bootstrap import try_restore_cookies

    # 验证使用独立 session，扫码时不携带失效的旧 Cookie。
    session = ZhsSession(config)
    if not try_restore_cookies(session, config):
        return "session_missing"
    status = verify_session(session)
    if status is SessionStatus.OK:
        return "restored"
    if status is SessionStatus.EXPIRED:
        return "session_expired"
    return "session_unavailable"


def password_credentials(config, from_stdin):
    from zhs.login import SecretPassword

    # 不能把环境变量中的账号与配置文件中另一个账号的密码混用。
    if from_stdin:
        try:
            pair = json.load(sys.stdin)
        except ValueError:
            return None
        if not isinstance(pair, dict):
            return None
        account, password = pair.get("account"), pair.get("password")
    else:
        account, password = config.login.account, config.login.password
    if not isinstance(account, str) or not account.strip() or not isinstance(password, str) or not password:
        return None
    return account.strip(), SecretPassword(password)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--method", choices=["qr", "session", "auto", "password"], default="qr")
    parser.add_argument("--credentials-stdin", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--image-path", default="login-qr.png", help="二维码 PNG 保存路径")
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

    manager_config = ConfigManager()
    config = manager_config.load()
    if not config.save_cookies:
        emit({"event": "error", "reason": "save_disabled"})
        return 1
    if args.method in ("session", "auto"):
        try:
            status = check_session(config)
        except Exception:
            status = "session_unavailable"
        if status == "restored":
            emit({"event": "restored"})
            return 0
        if args.method == "session" or status == "session_unavailable":
            emit({"event": "error", "reason": status})
            return 1

    credentials = None
    if args.method == "password":
        credentials = password_credentials(config, args.credentials_stdin)
        if credentials is None:
            emit({"event": "error", "reason": "credentials_missing"})
            return 1
    else:
        image_path.parent.mkdir(parents=True, exist_ok=True)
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
        if credentials is not None:
            return manager.login_with_password(*credentials)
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
        if args.method == "password":
            emit({"event": "error", "reason": "password_failed"})
            return 1
        message = str(exc)
        if "过期" in message or "expired" in message.lower():
            emit({"event": "expired"})
        elif "超时" in message or "timeout" in message.lower():
            emit({"event": "timeout"})
        else:
            emit({"event": "error"})
        return 1
    except Exception:  # pragma: no cover
        reason = "password_failed" if args.method == "password" else "login_failed"
        emit({"event": "error", "reason": reason})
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
