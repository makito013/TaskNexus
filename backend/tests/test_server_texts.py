"""The texts of the V3 for what the server sends (card 440, RF05): the codes each area can answer are in its closed list, and
the Portuguese catalog says what the server already said, so that giving an error a code changes no screen in Portuguese.
`frontend/src/i18n/checks/serverCodes.test.js` checks the same lists from the other side: a text per code, per language."""
import ast
import json
import re
from pathlib import Path

import pytest

import app
from app import api_errors, folder_validation
from app.automation import catalog, errors as automation_errors
from app.card_file_retention import BOARD_FILES_CODES
from app.chat import api as chat_api, errors as chat_errors
from app.chat.store import SEED_COMMAND_DESCRIPTIONS
from app.file_access import OutsideProjectError, ProtectedFileError

APP_DIR = Path(app.__path__[0])
LOCALE = APP_DIR.parents[1] / "frontend" / "src" / "i18n" / "locales" / "pt-BR"


def _texts(namespace: str) -> dict:
    return json.loads((LOCALE / f"{namespace}.json").read_text(encoding="utf-8"))


def _trees(folder: Path, pattern: str = "*.py"):
    for path in sorted(folder.glob(pattern)):
        yield path, ast.parse(path.read_text(encoding="utf-8"))


def _name(call: ast.Call) -> str | None:
    return getattr(call.func, "id", getattr(call.func, "attr", None))


def _strings(node: ast.AST) -> set[str]:
    return {item.value for item in ast.walk(node) if isinstance(item, ast.Constant) and isinstance(item.value, str)}


# -- the closed lists ---------------------------------------------------------------------------------------------------


def _codes_raised(folder: Path, pattern: str, positions: dict[str, int]) -> dict[str, str]:
    """`{code: file:line}` of every code written in a call of `positions`: the position of the code in each constructor or
    helper. An argument that is `a if x else b` gives both; a name gives the strings assigned to it in its module."""
    found = {}
    for path, tree in _trees(folder, pattern):
        assigned: dict[str, set[str]] = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.Assign) and isinstance(node.value, (ast.Constant, ast.IfExp)):
                for target in node.targets:
                    if isinstance(target, ast.Name):
                        assigned.setdefault(target.id, set()).update(_codes_of(node.value))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or _name(node) not in positions:
                continue
            position = positions[_name(node)]
            if len(node.args) <= position:
                continue
            argument = node.args[position]
            codes = assigned.get(argument.id, set()) if isinstance(argument, ast.Name) else _codes_of(argument)
            found.update({code: f"{path.name}:{node.lineno}" for code in codes})
    return found


def _codes_of(node: ast.AST) -> set[str]:
    if isinstance(node, ast.IfExp):
        return _codes_of(node.body) | _codes_of(node.orelse)
    return {node.value} if isinstance(node, ast.Constant) and isinstance(node.value, str) else set()


def _outside(found: dict[str, str], codes) -> dict[str, str]:
    return {code: where for code, where in found.items() if code not in codes}


def test_every_code_of_the_chat_is_in_its_list():
    found = _codes_raised(APP_DIR / "chat", "*.py", {"ChatError": 0, "ChatCommandError": 0})
    assert len(found) > 25
    assert _outside(found, chat_errors.REQUEST_CODES) == {}
    assert set(chat_api.HTTP_STATUS) <= set(chat_errors.REQUEST_CODES)


def test_every_code_of_the_automations_is_in_its_list():
    positions = {"AutomationError": 0, "PreflightError": 0, "LayoutPanelLimit": 0, "_in_range": 3}
    found = _codes_raised(APP_DIR / "automation", "**/*.py", positions)
    found.update(_codes_raised(APP_DIR / "automation", "schedule_rules.py", {"_error": 0}))
    assert {"param_value_required", "schedule_time_invalid", "max_duration_out_of_range", "too_many_panels"} <= set(found)
    assert _outside(found, automation_errors.REQUEST_CODES) == {}
    assert set(automation_errors.HTTP_STATUS) <= set(automation_errors.REQUEST_CODES)


def test_every_code_of_the_files_of_the_board_is_in_its_list():
    found = _codes_raised(APP_DIR, "card_file_retention.py", {"BoardFilesError": 0})
    assert set(found) == set(BOARD_FILES_CODES)


@pytest.mark.parametrize("codes", [
    chat_errors.REQUEST_CODES, automation_errors.REQUEST_CODES, BOARD_FILES_CODES,
])
def test_a_list_has_no_repeated_code(codes):
    assert len(set(codes)) == len(codes)


# -- the texts in Portuguese --------------------------------------------------------------------------------------------

# The code whose message was in English (a 404 nobody translated), where the catalog brings the first text in Portuguese.
ENGLISH_MESSAGES = {
    "card_not_found", "card_image_not_found", "card_question_not_found", "task_not_found", "workspace_not_found",
    "workspace_project_not_found", "terminal_key_reserved", "terminal_owned_by_chat", "project_folder_unavailable",
}
# Texts that differ on purpose, and why.
OTHER_WORDS = {
    "card_position_stale",  # several sentences about ids of cards, for the log: one that says what to do
    "coluna_com_cards",  # "1 card(s)" is a real plural now
    "confirmation_required",  # shared with the chat; the screen of the files opens its own dialog for it
    "theme_mode_invalid",  # named the field of the request
}
# (code, where): the same refusal is written twice by the server, and the catalog follows the other one.
SECOND_WORDING = {("board_column_not_found", "card_store.py"), ("card_attachment_not_found", "main.py")}


def _template(node: ast.AST, constants: dict[str, str]) -> str | None:
    """The message as a text with `{}` in place of each value, or None when it is not written in the call."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.Name):
        return constants.get(node.id)
    if isinstance(node, ast.JoinedStr):
        return "".join(part.value if isinstance(part, ast.Constant) else "{}" for part in node.values)
    if isinstance(node, ast.Call) and _name(node) == "format" and isinstance(node.func.value, ast.Constant):
        return node.func.value.value.replace("{0}", "{}")
    return None


def _coded_messages():
    """(file, code, template) of the errors whose message and code are both written in the call."""
    positions = {  # the position of the message and of the code
        "CodedValueError": (0, 1), "CodedOSError": (0, 1), "CodedLookupError": (0, 1), "CodedHTTPException": (1, 2),
        "UnknownColumnError": (0, 1), "RegistryNotFoundError": (0, 1), "InvalidPathError": (0, 1),
        "SessionProvisioningError": (0, 1), "TooManySubscriptionsError": (0, 1), "ViewerOpenError": (0, 2),
        "ArtifactError": (0, 2), "_workspace_adopt_conflict": (1, 0), "BoardFilesError": (1, 0),
    }
    for path, tree in _trees(APP_DIR):
        constants = {
            target.id: _template(node.value, {})
            for node in tree.body if isinstance(node, ast.Assign)
            for target in node.targets if isinstance(target, ast.Name)
        }
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or _name(node) not in positions:
                continue
            message_at, code_at = positions[_name(node)]
            if len(node.args) <= max(message_at, code_at):
                continue
            template, codes = _template(node.args[message_at], constants), _codes_of(node.args[code_at])
            if template is not None and codes:
                yield path.name, codes.pop(), template


def _blank(text: str) -> str:
    """A text of the catalog with `{}` in place of each variable, with no regard for the case of the first letter."""
    text = re.sub(r"\{\{\w+\}\}", "{}", text)
    return text[:1].lower() + text[1:]


def test_the_catalog_in_portuguese_says_what_the_server_says():
    codes = _texts("serverErrors")["codes"]
    compared, different = set(), []
    for where, code, message in _coded_messages():
        if code in ENGLISH_MESSAGES or code in OTHER_WORDS or (code, where) in SECOND_WORDING:
            continue
        compared.add(code)
        # A number the message writes by hand ("limite de 5 imagens") is a variable of the text.
        expected, text = _blank(message), _blank(codes[code])
        if text != expected and not re.fullmatch(re.escape(text).replace(r"\{\}", r"(?:\d+|\{\})"), expected):
            different.append((where, code, message, codes[code]))
    assert different == []
    assert len(compared) > 40


@pytest.mark.parametrize("error", [OutsideProjectError(), ProtectedFileError()])
def test_the_errors_with_a_message_of_their_own_say_the_same_in_portuguese(error):
    assert _texts("serverErrors")["codes"][error.code] == str(error)


def test_the_folder_problems_in_portuguese_are_the_ones_of_the_server():
    texts = _texts("serverErrors")["folderProblems"]
    for code, message in folder_validation.MESSAGES.items():
        written = texts[code]
        for name, value in folder_validation.PARAMS.get(code, {}).items():
            written = written.replace(f"{{{{{name}}}}}", str(value))
        assert written == message


def test_the_conflicts_of_the_registry_in_portuguese_are_the_ones_of_the_server():
    from app.workspaces_api import CONFLICT_MESSAGES

    codes = _texts("serverErrors")["codes"]
    assert {code: codes[code] for code in CONFLICT_MESSAGES} == CONFLICT_MESSAGES
    assert set(CONFLICT_MESSAGES) <= set(api_errors.ERROR_PARAMS)


def test_the_lists_in_portuguese_are_the_ones_of_the_server():
    texts = _texts("serverCatalogs")
    assert texts["tools"] == {tool["name"]: tool["label"] for tool in catalog.tools()}
    assert texts["variables"] == {variable["name"]: variable["label"] for variable in catalog.variables()}
    assert texts["commands"] == SEED_COMMAND_DESCRIPTIONS
