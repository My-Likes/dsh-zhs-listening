"""通过实际命令入口验证登录分支，使用模拟的后端和临时目录。"""

import io
import json
import runpy
import sys
from enum import Enum, auto
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest


class Status(Enum):
    OK = auto()
    EXPIRED = auto()
    UNAVAILABLE = auto()


class Password(str):
    pass


@pytest.fixture
def backend(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)
    config = NS(save_cookies=True, login=NS(account="local", password="local-secret"))
    config_manager = Mock(config_path=tmp_path / "config.toml")
    config_manager.load.return_value = config
    api = NS(login=Mock(), restore=Mock(return_value=True), verify=Mock(return_value=Status.OK),
             save=Mock(), session=Mock(side_effect=lambda _: object()))
    success = NS(success=True, cookies=["private"])
    api.login.login_with_password.return_value = success

    def qr(callback, *, image_path, on_scanned):
        callback(b"png")
        on_scanned()
        return success

    api.login.login_with_qr.side_effect = qr
    modules = {
        "zhs.cli.bootstrap": NS(save_login_cookies=api.save, try_restore_cookies=api.restore),
        "zhs.api.session_auth": NS(SessionStatus=Status, verify_session=api.verify),
        "zhs.config": NS(ConfigManager=lambda: config_manager),
        "zhs.exceptions": NS(LoginFailed=RuntimeError),
        "zhs.login": NS(LoginManager=lambda *_: api.login, SecretPassword=Password),
        "zhs.session": NS(ZhsSession=api.session),
    }
    for name, module in modules.items():
        monkeypatch.setitem(sys.modules, name, module)
    main = runpy.run_path(str(Path(__file__).with_name("login_qr.py")))["main"]

    def call(method, pair=None):
        args = ["login", "--method", method]
        if pair is not None:
            args.append("--credentials-stdin")
            monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(pair)))
        monkeypatch.setattr(sys, "argv", args)
        code = main()
        out = capsys.readouterr()
        assert all(word not in out.out + out.err for word in ("secret", "private"))
        return code, [json.loads(line) for line in out.out.splitlines()]

    api.call = call
    return api


@pytest.mark.parametrize("method", ["session", "auto"])
def test_reuse_valid_session(backend, method):
    assert backend.call(method) == (0, [{"event": "restored"}])
    backend.verify.assert_called_once()
    backend.login.login_with_qr.assert_not_called()
    backend.login.login_with_password.assert_not_called()
    backend.save.assert_not_called()


@pytest.mark.parametrize("missing", [True, False])
def test_session_only_never_starts_login(backend, missing):
    backend.restore.return_value = not missing
    backend.verify.return_value = Status.EXPIRED
    reason = "session_missing" if missing else "session_expired"
    assert backend.call("session") == (1, [{"event": "error", "reason": reason}])
    backend.login.login_with_qr.assert_not_called()
    backend.login.login_with_password.assert_not_called()
    backend.save.assert_not_called()


@pytest.mark.parametrize("missing", [True, False])
def test_auto_falls_back_to_new_qr_session(backend, missing):
    backend.restore.return_value = not missing
    backend.verify.return_value = Status.EXPIRED
    code, events = backend.call("auto")
    assert code == 0
    assert [e["event"] for e in events] == ["qr", "scanned", "ok"]
    assert backend.session.call_count == 2
    backend.login.login_with_password.assert_not_called()
    backend.save.assert_called_once()


def test_outage_does_not_replace_session(backend):
    backend.verify.return_value = Status.UNAVAILABLE
    assert backend.call("auto") == (1, [{"event": "error", "reason": "session_unavailable"}])
    backend.login.login_with_qr.assert_not_called()
    backend.login.login_with_password.assert_not_called()
    backend.save.assert_not_called()


@pytest.mark.parametrize("environment", [True, False])
def test_password_source(backend, environment):
    source = "env" if environment else "local"
    pair = {"account": source, "password": source + "-secret"} if environment else None
    assert backend.call("password", pair) == (0, [{"event": "ok"}])
    backend.login.login_with_password.assert_called_once_with(source, source + "-secret")
    assert isinstance(backend.login.login_with_password.call_args.args[1], Password)
    backend.save.assert_called_once()


def test_incomplete_env_does_not_mix_credentials(backend):
    assert backend.call("password", {"account": "another"}) == (1, [{"event": "error", "reason": "credentials_missing"}])
    backend.login.login_with_password.assert_not_called()
    backend.save.assert_not_called()


def test_password_failure_is_private_and_not_retried(backend):
    backend.login.login_with_password.side_effect = RuntimeError("secret")
    assert backend.call("password") == (1, [{"event": "error", "reason": "password_failed"}])
    backend.login.login_with_password.assert_called_once()
    backend.login.login_with_qr.assert_not_called()
    backend.save.assert_not_called()
