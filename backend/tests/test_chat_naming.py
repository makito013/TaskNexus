"""Card 413: the names derived from a request and the reader of the transcript of the claude CLI."""
from __future__ import annotations

import json
import uuid
from types import SimpleNamespace

import pytest

# Bound at import: the suite-wide guard of conftest replaces the module attribute.
from app.chat.naming import (
    CLIP_MAX,
    TranscriptNames,
    claude_config_dir,
    clean_title,
    clip_name,
    first_name,
    read_transcript,
)

SESSION = str(uuid.uuid4())


@pytest.mark.parametrize("text,name", [
    ("adicionar login com Google", "adicionar login com Google"),
    ("/orquestrador adicionar login", "adicionar login"),
    ("/superpowers:brainstorming\nnovo filtro", "novo filtro"),
    ("/clear", None),
    ("  /compact  ", None),
    ("/home/x/a.py quebrou", "/home/x/a.py quebrou"),
    ("<command-message>orq</command-message>\n<command-name>/orq</command-name>\n"
     "<command-args>arrumar o menu</command-args>", "arrumar o menu"),
    ("<command-name>/clear</command-name>\n<command-message>clear</command-message>", None),
    ("<local-command-stdout>done</local-command-stdout>", None),
    ("<system-reminder>secret context</system-reminder>corrigir o rodapé", "corrigir o rodapé"),
    ('<pasted_content id="1">erro na tela</pasted_content>', "erro na tela"),
    ("## **corrigir**\n\ttestes", "corrigir** testes"),
    ("a\u202eb\u2066c\x00d", "abcd"),
    ("publicar 🚀 hoje", "publicar 🚀 hoje"),
    ("🚀🔥 !!!", None),
    ("", None),
])
def test_clip_name(text, name):
    assert clip_name(text) == name


def test_a_long_request_is_cut_between_words():
    name = clip_name("revisar a tela de configurações e ajustar o espaçamento dos botões")

    assert name == "revisar a tela de configurações e…"
    assert len(name) <= CLIP_MAX


def test_a_single_long_word_is_cut_at_the_limit():
    assert clip_name("x" * 100) == "x" * (CLIP_MAX - 1) + "…"


def test_first_name_skips_what_yields_nothing_and_says_whether_it_was_a_command():
    assert first_name(["/clear", "ajustar o menu"]) == ("ajustar o menu", False)
    assert first_name(["/orq ajustar o menu"]) == ("ajustar o menu", True)
    assert first_name(["/clear", "  "]) is None


def test_a_title_keeps_commands_and_tags_but_is_one_safe_line():
    assert clean_title("  /review <b>\n  now\u202e ", 60) == "/review <b> now"
    assert clean_title("palavra " * 20, 20) == "palavra palavra…"
    assert clean_title(" \n ", 60) is None


def test_the_config_dir_of_the_agent_wins_over_the_process_and_the_home(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "process"))
    agent = SimpleNamespace(env={"CLAUDE_CONFIG_DIR": str(tmp_path / "agent")})

    assert claude_config_dir(agent) == tmp_path / "agent"
    assert claude_config_dir(SimpleNamespace(env={})) == tmp_path / "process"
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", "")
    assert claude_config_dir(None).name == ".claude"


def _write(config_dir, lines, session_id=SESSION):
    path = config_dir / "projects" / "D--work" / f"{session_id}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(line if isinstance(line, str) else json.dumps(line) for line in lines), encoding="utf-8")


def _title(title, session_id=SESSION):
    return {"type": "ai-title", "aiTitle": title, "sessionId": session_id}


def _user(content, **extra):
    return {"type": "user", "message": {"role": "user", "content": content}, **extra}


def test_reads_the_title_and_the_user_texts(tmp_path):
    _write(tmp_path, [
        _user("meta", isMeta=True),
        _user([{"type": "tool_result", "content": "out"}]),
        _user("[Request interrupted by user]"),
        _user("primeiro pedido"),
        _title("Old title"),
        _user([{"type": "text", "text": "segundo pedido"}]),
        _title("Latest title"),
        '{"type": "ai-title", "aiTitle": "cut',
    ])

    assert read_transcript(SESSION, tmp_path) == TranscriptNames("Latest title", ("primeiro pedido", "segundo pedido"))


def test_only_a_title_line_of_this_session_counts(tmp_path):
    _write(tmp_path, [
        _title("Another session", str(uuid.uuid4())),
        _user('the transcript says "type":"ai-title","aiTitle":"Quoted"'),
    ])

    assert read_transcript(SESSION, tmp_path).ai_title is None


@pytest.mark.parametrize("after", [100_000, 3_000_000])
def test_finds_a_title_far_from_both_ends_or_at_the_end_of_a_big_file(tmp_path, after):
    filler = {"type": "assistant", "text": "y" * 1000}
    before = [filler] * 200
    if after > 2_000_000:
        _write(tmp_path, before + [filler] * 3000 + [_title("At the end")])
        expected = "At the end"
    else:
        _write(tmp_path, before + [_title("In the middle")] + [filler] * 100)
        expected = "In the middle"

    assert read_transcript(SESSION, tmp_path).ai_title == expected


def test_a_missing_file_or_a_bad_id_reads_as_empty(tmp_path):
    assert read_transcript(SESSION, tmp_path) == TranscriptNames()
    assert read_transcript("../../etc/passwd", tmp_path) == TranscriptNames()
    assert read_transcript(None, tmp_path) == TranscriptNames()
