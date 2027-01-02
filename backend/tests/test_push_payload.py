"""Canonical case table for build_push_payload (Phase 3, Task 4).

Deliberately MIRRORS the `buildSessionNotification` block in
frontend/src/utils/sessionNotifications.test.js, case for case — the two
implementations are twins and this pair of tables is the only thing stopping
them from silently drifting apart (Risk R-9).
"""
import json

import pytest

from app.push_payload import MAX_BODY_LENGTH, MAX_PART_LENGTH, build_push_payload


def test_tag_is_the_session_key_so_one_session_never_stacks_two_notifications():
    assert build_push_payload("meu-projeto::claude")["tag"] == "meu-projeto::claude"


def test_identifies_agent_and_project_when_there_is_no_custom_name():
    payload = build_push_payload("meu-projeto::claude", {"display_name": None})
    assert payload["title"] == "claude terminou"
    assert payload["body"] == "Projeto meu-projeto"


def test_prefers_the_custom_name_and_still_says_which_agent_project_finished():
    payload = build_push_payload("meu-projeto::claude-work", {"display_name": "Bugfix urgente"})
    assert payload["title"] == "Bugfix urgente terminou"
    assert payload["body"] == "Projeto meu-projeto · claude-work"


def test_ignores_the_random_suffix_of_a_second_chat_of_the_same_agent():
    payload = build_push_payload("meu-projeto::claude::x7f2ab")
    assert payload["title"] == "claude terminou"
    assert payload["body"] == "Projeto meu-projeto"


def test_keeps_sub_project_paths_intact_in_the_body():
    assert build_push_payload("cliente/site::claude")["body"] == "Projeto cliente/site"


def test_a_key_without_a_separator_falls_back_to_the_whole_key():
    # Matches the JS twin's behaviour exactly: destructuring there leaves
    # agentId undefined, so the label IS the whole key and the location is
    # also the whole key.
    payload = build_push_payload("sem-separador")
    assert payload["title"] == "sem-separador terminou"
    assert payload["body"] == "Projeto sem-separador"


def test_a_blank_custom_name_is_treated_as_no_custom_name():
    payload = build_push_payload("meu-projeto::claude", {"display_name": "   "})
    assert payload["title"] == "claude terminou"
    assert payload["body"] == "Projeto meu-projeto"


def test_missing_meta_is_tolerated():
    assert build_push_payload("meu-projeto::claude")["title"] == "claude terminou"


# ─── Kind texts (card 95) ───────────────────────────────────────────────────
# Same rows, in the same order, as the "kind texts" block of
# frontend/src/utils/sessionNotifications.test.js.

KIND_TABLE = [
    ("finished", "meu-projeto::claude", None, "claude terminou", "Projeto meu-projeto"),
    ("question", "meu-projeto::claude", None, "claude aguarda sua resposta", "Projeto meu-projeto"),
    ("finished", "meu-projeto::claude-work", "Bugfix urgente", "Bugfix urgente terminou",
     "Projeto meu-projeto · claude-work"),
    ("question", "meu-projeto::claude-work", "Bugfix urgente", "Bugfix urgente aguarda sua resposta",
     "Projeto meu-projeto · claude-work"),
    ("question", "meu-projeto::claude::x7f2ab", None, "claude aguarda sua resposta", "Projeto meu-projeto"),
]


@pytest.mark.parametrize("kind,key,display_name,title,body", KIND_TABLE)
def test_kind_texts(kind, key, display_name, title, body):
    payload = build_push_payload(key, {"display_name": display_name}, kind=kind)
    assert payload["title"] == title
    assert payload["body"] == body
    assert payload["tag"] == key


def test_the_default_kind_is_finished():
    assert build_push_payload("meu-projeto::claude")["title"] == "claude terminou"


def test_an_unknown_kind_falls_back_to_finished():
    assert build_push_payload("meu-projeto::claude", kind="bogus")["title"] == "claude terminou"


# ─── Push-specific fields (no JS counterpart) ──────────────────────────────


def test_data_carries_the_session_key_for_the_deep_link():
    payload = build_push_payload("meu-projeto::claude")
    assert payload["data"] == {"session_key": "meu-projeto::claude"}


@pytest.mark.parametrize("kind, sent", [("finished", "finished"), ("question", "question"), ("bogus", "finished")])
def test_the_pieces_of_the_text_go_next_to_it(kind, sent):
    payload = build_push_payload("cliente/site::claude", {"display_name": "Bugfix"}, kind=kind)
    assert (payload["kind"], payload["label"], payload["location"]) == (sent, "Bugfix", "cliente/site · claude")


def test_the_whole_payload_fits_the_push_services_with_long_chinese_names():
    """They refuse ~4KB, encryption included. Measured in bytes, as `_send_one` writes it."""
    name = "漢" * 5000
    payload = build_push_payload(f"{'客' * 120}::{'a' * 64}::x7f2ab", {"display_name": name}, kind="question")
    assert len(payload["label"]) == MAX_PART_LENGTH and payload["label"].endswith("…")
    assert len(payload["location"]) == MAX_PART_LENGTH
    assert len(json.dumps(payload, ensure_ascii=False).encode("utf-8")) <= 3500


def test_an_absurdly_long_custom_name_is_truncated_instead_of_blowing_the_payload():
    payload = build_push_payload("p::a", {"display_name": "x" * 5000})
    assert len(payload["title"]) == MAX_BODY_LENGTH
    assert payload["title"].endswith("…")
