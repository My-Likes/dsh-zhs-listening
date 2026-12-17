"""zhs_common 的纯逻辑测试：题目编号、选项匹配、文本归一化。"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

from zhs_common import flatten, options_of, pick_option, plain, squash  # noqa: E402


def test_plain_strips_html_and_collapses_space():
    assert plain('<span style="x">By dividing</span>  them.') == "By dividing them."
    assert plain("Money&nbsp;can buy") == "Money can buy"
    assert plain(None) == ""


def test_squash_tolerates_split_words():
    # 平台有时把 "They" 拆成 "T hey"
    assert squash("T hey improved") == squash("They improved")
    assert squash("  A  B ") == "ab"


def test_flatten_numbers_composite_questions():
    parts = [{
        "questionDtos": [
            {"id": 1, "questionChildrens": [{"id": 11}, {"id": 12}]},
            {"id": 2},
        ]
    }]
    rows = flatten(parts)
    assert [r["label"] for r in rows] == ["1.1", "1.2", "2"]
    assert rows[0]["parent"]["id"] == 1
    assert rows[2]["parent"] is None


def test_flatten_handles_empty():
    assert flatten([]) == []
    assert flatten([{"questionDtos": []}]) == []


def test_options_of_returns_id_and_text():
    node = {"questionOptions": [
        {"id": 100, "content": "<p>Emailing.</p>"},
        {"id": 200, "content": "Texting."},
    ]}
    assert options_of(node) == [
        {"id": "100", "text": "Emailing."},
        {"id": "200", "text": "Texting."},
    ]
    assert options_of({}) == []


def test_pick_option_matches_by_text_not_id():
    node = {"questionOptions": [
        {"id": 1, "content": "When he graduated from the film school."},
        {"id": 2, "content": "When he boarded a flight to the US."},
    ]}
    hit = pick_option(node, "When he graduated from the film school.")
    assert hit == {"id": "1", "text": "When he graduated from the film school."}


def test_pick_option_tolerates_html_and_spacing():
    node = {"questionOptions": [
        {"id": 7, "content": '<span style="color:red">T hey improved</span> the pipes.'},
    ]}
    assert pick_option(node, "They improved the pipes.") is not None


def test_pick_option_returns_none_when_ambiguous_or_missing():
    dup = {"questionOptions": [
        {"id": 1, "content": "对"},
        {"id": 2, "content": "对"},
    ]}
    assert pick_option(dup, "对") is None
    assert pick_option({"questionOptions": []}, "对") is None
    assert pick_option({"questionOptions": [{"id": 1, "content": "A"}]}, "B") is None


def test_pick_option_handles_judgement_questions():
    node = {"questionOptions": [{"id": 1, "content": "对"}, {"id": 2, "content": "错"}]}
    assert pick_option(node, "对")["id"] == "1"
    assert pick_option(node, "错")["id"] == "2"
