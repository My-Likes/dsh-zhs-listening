"""离线回归测试。所有平台、网络和登录调用都使用模拟对象。"""

import json
import runpy
import sys
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest

import check_homework
import dump_paper
import reuse_answers
import save_answers
import zhs_common


@pytest.fixture
def homework(monkeypatch, tmp_path):
    session = Mock()
    session.exam_get_login_school_info.return_value = "987"
    item = NS(exam_name="第一章", exam_id="exam", id="student", total_score=2)
    course = NS(course_id=55, recruit_id=66)
    base = {"workExamParts": [{"questionDtos": [
        {"id": i, "eid": f"e{i}", "questionScore": 1,
         "questionOptions": [{"id": i * 10, "content": "对"}]} for i in (1, 2)
    ]}]}
    session.homework_do.return_value = {"rt": {"examBase": base}}
    session.homework_look.return_value = {"rt": {"examBase": base}}
    session.homework_submit.return_value = {"rt": {"score": 2}}
    for mod in (save_answers, check_homework, dump_paper):
        monkeypatch.setattr(mod, "open_session", lambda: (session, None))
        monkeypatch.setattr(mod, "find_paper", lambda *_: (item, course))

    def run(answers, *flags):
        path = tmp_path / "answers.json"
        path.write_text(json.dumps({"第一章": answers}), encoding="utf-8")
        monkeypatch.setattr(sys, "argv", ["save", "--answers", str(path), *flags])
        return save_answers.main()

    return session, base, run


@pytest.mark.parametrize("answers", [{"1": "对"}, {"1": "对", "2": "错"}, {}, {"3": "对"}])
def test_incomplete_answers_stop_before_reset_or_submit(homework, answers):
    session, _, run = homework
    assert run(answers, "--submit") != 0
    assert run(answers, "--submit", "--redo") != 0
    session.homework_redo.assert_not_called()
    session.homework_save_answer.assert_not_called()
    session.homework_submit.assert_not_called()


def test_failures_abort_submission(homework):
    session, _, run = homework
    answers = {"1": "对", "2": "对"}
    session.homework_redo.side_effect = RuntimeError("reset failed")
    assert run(answers, "--redo", "--submit") != 0
    session.homework_do.assert_not_called()
    session.homework_save_answer.side_effect = [{}, RuntimeError("save failed")]
    assert run(answers, "--submit") != 0
    session.homework_submit.assert_not_called()


def test_draft_and_complete_paper(homework):
    session, _, run = homework
    assert run({"1": "对"}) == 0
    session.homework_submit.assert_not_called()
    assert run({"1": "对", "2": "对"}, "--submit") == 0
    session.homework_submit.assert_called_once_with("66", "exam", "student", 2)
    assert session.homework_do.call_args.kwargs["school_id"] == "987"
    assert session.homework_save_answer.call_args.args[0]["schoolId"] == "987"


def test_exact_name_only(homework):
    session, _, run = homework
    assert run({"1": "对"}, "--only", "第一") != 0
    session.homework_save_answer.assert_not_called()


def test_grading_uses_school_from_url(homework, monkeypatch, capsys):
    session, _, _ = homework
    session.homework_get_answer.return_value = {"rt": {"1": {"score": 1}}}
    url = "https://onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/66/student/exam/55/777/0"
    monkeypatch.setattr(sys, "argv", ["check", "--url", url])
    assert check_homework.main() == 0
    assert json.loads(capsys.readouterr().out)["got"] == 1
    assert session.homework_look.call_args.kwargs["school_id"] == "777"
    assert session.homework_get_answer.call_args.args[3] == "777"


def test_course_resolution(monkeypatch):
    manager = Mock()
    courses = [NS(course_id=1, recruit_id=1), NS(course_id=0, recruit_id=2)]
    for c in courses:
        c.model_copy = lambda update, c=c: NS(course_id=update["course_id"], recruit_id=c.recruit_id)
    manager.get_course_list.return_value = courses
    scanner = Mock()
    scanner.scan_homework.side_effect = lambda _, cid: [
        NS(exam_name="同名", exam_id=str(cid)), NS(exam_name=f"章节{cid}", exam_id=str(cid + 10))
    ]
    monkeypatch.setitem(sys.modules, "zhs.zhidao.course", NS(ZhidaoCourseManager=lambda _: manager))
    monkeypatch.setitem(sys.modules, "zhs.zhidao.homework.scanner", NS(HomeworkScanner=lambda *_: scanner))
    monkeypatch.setitem(sys.modules, "zhs.zhidao.models", NS(extract_course_id=lambda c: c.course_id or 2))
    find = zhs_common.find_paper
    assert find(None, None, "章节2")[1].course_id == 2
    with pytest.raises(RuntimeError, match="同名"):
        find(None, None, "同名")
    assert find(None, None, "同名", course_id=2)[0].exam_id == "2"
    assert find(None, None, "同名", exam_id="1")[1].course_id == 1
    with pytest.raises(RuntimeError, match="找不到"):
        find(None, None, "同名", course_id=2, exam_id="1")


def test_media_files_and_counts(homework, monkeypatch, tmp_path, capsys):
    _, base, _ = homework
    questions = base["workExamParts"][0]["questionDtos"]
    questions[:] = [{"questionChildrens": questions.copy(), "questionDatas": [
        {"url": "https://example.org/1.mp3?a=1"}, {"url": "https://example.org/2.mp3?a=2"},
    ]}]
    client = Mock()
    client.get.side_effect = lambda url: Mock(content=url.encode())
    factory = Mock()
    factory.return_value.__enter__ = Mock(return_value=client)
    factory.return_value.__exit__ = Mock(return_value=False)
    monkeypatch.setitem(sys.modules, "httpx", NS(Client=factory))
    monkeypatch.setattr(sys, "argv", ["dump", "--name", "第一章", "--download", "--out", str(tmp_path)])
    assert dump_paper.main() == 0
    assert json.loads(capsys.readouterr().out)["downloaded"] == 2
    media = json.loads((tmp_path / "questions.json").read_text(encoding="utf-8"))["media"]
    assert len(media) == 4
    for entry in media:
        assert (tmp_path / entry["file"]).read_bytes() == entry["url"].encode()
        assert entry["file"].endswith(".mp3")
    assert dump_paper.main() == 0
    result = json.loads(capsys.readouterr().out)
    assert result["reused"] == 2 and result["downloaded"] == 0
    assert client.get.call_count == 2


def test_reuse_creates_parent_and_ignores_ambiguous_options(monkeypatch, tmp_path):
    old, papers, out = tmp_path / "old", tmp_path / "papers", tmp_path / "new" / "file"
    old.write_text(json.dumps({"A": {"1": "yes", "2": "no"}}))
    papers.write_text(json.dumps({"A": {"questions": [
        {"label": "1", "options": ["yes", "YES"]}, {"label": "2", "options": ["no"]},
    ]}}))
    monkeypatch.setattr(sys, "argv", ["reuse", "--answers", str(old), "--papers", str(papers), "--out", str(out)])
    assert reuse_answers.main() == 0
    assert json.loads(out.read_text()) == {"A": {"2": "no"}}


def test_login_cookie_write_error_is_private(monkeypatch, tmp_path, capsys):
    manager = Mock()
    manager.config_path = tmp_path / "config.toml"
    manager.load.return_value = NS(save_cookies=True)
    login = Mock()
    login.login_with_qr.return_value = NS(success=True, cookies=["secret"])
    modules = {
        "zhs.cli.bootstrap": NS(save_login_cookies=Mock(side_effect=OSError("secret"))),
        "zhs.config": NS(ConfigManager=lambda: manager),
        "zhs.exceptions": NS(LoginFailed=RuntimeError),
        "zhs.login": NS(LoginManager=lambda *_: login),
        "zhs.session": NS(ZhsSession=lambda _: None),
    }
    for name, mod in modules.items():
        monkeypatch.setitem(sys.modules, name, mod)
    monkeypatch.setattr(sys, "argv", ["login", "--image-path", str(tmp_path / "qr.png")])
    module = runpy.run_path(str(Path(__file__).with_name("login_qr.py")))
    assert module["main"]() != 0
    assert json.loads(capsys.readouterr().out) == {"event": "error", "reason": "save_failed"}


def test_unsuccessful_write_result_stops_submission(homework):
    session, _, run = homework
    session.homework_save_answer.return_value = {"status": "200", "rt": False}
    assert run({"1": "对", "2": "对"}, "--submit") != 0
    session.homework_submit.assert_not_called()


def test_submission_failure_returns_nonzero(homework):
    session, _, run = homework
    session.homework_submit.side_effect = RuntimeError("submit failed")
    assert run({"1": "对", "2": "对"}, "--submit") != 0
    session.homework_submit.assert_called_once()


@pytest.mark.parametrize("scores", [(1, 1), (1, 0), (0, 0)])
def test_wrong_only_keeps_totals_and_wrong_options(homework, monkeypatch, capsys, scores):
    session, _, _ = homework
    session.homework_get_answer.return_value = {
        "rt": {str(i): {"score": score, "answer": i * 10} for i, score in enumerate(scores, 1)}
    }
    monkeypatch.setattr(sys, "argv", ["check", "--name", "第一章"])
    assert check_homework.main() == 0
    expected = json.loads(capsys.readouterr().out)
    expected["questions"] = [q for q in expected["questions"] if not q["correct"]]
    monkeypatch.setattr(sys, "argv", ["check", "--name", "第一章", "--wrong-only"])
    assert check_homework.main() == 0
    assert json.loads(capsys.readouterr().out) == expected
