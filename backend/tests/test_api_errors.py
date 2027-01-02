"""The `code` and the `params` next to the refusals the screens show (card 440, RF05)."""
import ast
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app import api_errors, folder_validation
from app.api_errors import (
    ERROR_PARAMS, FOLDER_PROBLEM_PARAMS, CodedHTTPException, CodedLookupError, CodedOSError, CodedValueError, code_fields, http_error_from,
    install_error_handlers,
)
from app.models import (
    AppearanceUpdateRequest, BoardSettingsUpdateRequest, NotificationSettingsUpdateRequest, PushSubscriptionRequest,
    WorkspaceCreateRequest,
)

APP_DIR = Path(api_errors.__file__).parent


# -- the closed list ------------------------------------------------------------------------------------------------

def _keyword_or_position(call: ast.Call, name: str, position: int):
    for keyword in call.keywords:
        if keyword.arg == name:
            return keyword.value
    return call.args[position] if len(call.args) > position else None


def _coded_calls():
    """(file:line, code, names of the params) of every error built with a literal code outside the chat and the
    automations. The position of `code` in each constructor, or helper, is written here."""
    code_position = {
        "CodedValueError": 1, "CodedOSError": 1, "CodedLookupError": 1, "CodedHTTPException": 2,
        "UnknownColumnError": 1, "InvalidPathError": 1, "OutsideProjectError": 1, "ProtectedFileError": 1,
        "SessionProvisioningError": 1, "ViewerOpenError": 2, "ArtifactError": 2, "TooManySubscriptionsError": 1,
        "RegistryNotFoundError": 1, "_workspace_adopt_conflict": 0,
    }
    for path in sorted(APP_DIR.rglob("*.py")):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not isinstance(node, ast.Call):
                continue
            name = getattr(node.func, "id", getattr(node.func, "attr", None))
            if name not in code_position:
                continue
            code = _keyword_or_position(node, "code", code_position[name])
            if not (isinstance(code, ast.Constant) and isinstance(code.value, str)):
                continue
            params = _keyword_or_position(node, "params", code_position[name] + 1)
            names = tuple(key.value for key in params.keys) if isinstance(params, ast.Dict) else ()
            yield f"{path.name}:{node.lineno}", code.value, names


def test_every_code_in_the_source_is_in_the_list_with_its_params():
    calls = list(_coded_calls())
    assert len(calls) > 5
    unknown = [call for call in calls if call[1] not in ERROR_PARAMS]
    assert unknown == []
    # The validators of the models do not know the name of their field: the handler of the 422 adds it.
    wrong = [
        call for call in calls
        if set(call[2]) != set(ERROR_PARAMS[call[1]]) - ({"field"} if call[0].startswith("models.py") else set())
    ]
    assert wrong == []


def test_every_code_of_the_list_exists_in_the_source():
    written = {
        node.value
        for path in APP_DIR.rglob("*.py")
        for tree in [ast.parse(path.read_text(encoding="utf-8"))]
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in _keys_of_the_list(tree)
    }
    assert sorted(set(ERROR_PARAMS) - written) == []


def _keys_of_the_list(tree: ast.Module) -> set[int]:
    for node in tree.body:
        if isinstance(node, ast.AnnAssign) and getattr(node.target, "id", None) == "ERROR_PARAMS":
            return {id(key) for key in node.value.keys}
    return set()


def test_every_folder_problem_is_in_its_list_with_its_params():
    store = ast.parse((APP_DIR / "workspace_store.py").read_text(encoding="utf-8"))
    from_store = [
        {key.value: value for key, value in zip(node.keys, node.values) if isinstance(key, ast.Constant)}
        for node in ast.walk(store) if isinstance(node, ast.Dict)
    ]
    problems = {
        entry["code"].value: tuple(key.value for key in entry["params"].keys) if "params" in entry else ()
        for entry in from_store if {"code", "message"} <= set(entry)
    }
    assert problems
    for code in folder_validation.MESSAGES:
        params = tuple(folder_validation.PARAMS.get(code, {}))
        assert problems.get(code, params) == params
        problems[code] = params
    assert problems == FOLDER_PROBLEM_PARAMS


# -- the errors -----------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("coded, builtin", [
    (CodedValueError, ValueError), (CodedOSError, OSError), (CodedLookupError, LookupError),
])
def test_a_coded_error_reads_as_the_plain_one(coded, builtin):
    error = coded("Já existe uma coluna chamada 'X'", "column_name_in_use", {"label": "X"})
    assert isinstance(error, builtin)
    assert str(error) == str(builtin("Já existe uma coluna chamada 'X'"))
    assert error.args == ("Já existe uma coluna chamada 'X'",)
    assert code_fields(error) == {"code": "column_name_in_use", "params": {"label": "X"}}


def test_an_error_without_a_code_stays_a_plain_refusal():
    refusal = http_error_from(ValueError("sem código"), 400)
    assert type(refusal) is HTTPException
    assert (refusal.status_code, refusal.detail) == (400, "sem código")
    assert code_fields(ValueError("sem código")) == {}


def _app(with_codes: bool) -> TestClient:
    app = FastAPI()
    if with_codes:
        install_error_handlers(app)

    @app.get("/coded")
    async def coded():
        raise CodedHTTPException(409, "Já existe", "in_use", {"label": "X"}, headers={"Retry-After": "5"})

    @app.get("/plain")
    async def plain():
        raise HTTPException(status_code=404, detail="Não existe")

    # The annotations are the classes themselves: this module does not postpone them.
    @app.put("/appearance")
    async def appearance(body: AppearanceUpdateRequest):
        return body

    @app.put("/notifications")
    async def notifications(body: NotificationSettingsUpdateRequest):
        return body

    @app.put("/push")
    async def push(body: PushSubscriptionRequest):
        return body

    @app.put("/board")
    async def board(body: BoardSettingsUpdateRequest):
        return body

    @app.put("/workspace")
    async def workspace(body: WorkspaceCreateRequest):
        return body

    return TestClient(app)


def test_the_code_goes_to_the_top_of_the_body_next_to_the_detail():
    response = _app(True).get("/coded")
    assert response.status_code == 409
    assert response.headers["retry-after"] == "5"
    assert response.json() == {"detail": "Já existe", "code": "in_use", "params": {"label": "X"}}


def test_a_refusal_without_a_code_is_the_one_of_fastapi():
    assert _app(True).get("/plain").json() == {"detail": "Não existe"}


_KEYS = {"p256dh": "a", "auth": "b"}


@pytest.mark.parametrize("path, body, code, params", [
    ("/notifications", {"quiet_hours_start": "25:00"}, "time_of_day_invalid", {"field": "quiet_hours_start"}),
    ("/notifications", {"quiet_hours_enabled": "nope"}, "invalid_input", {"field": "quiet_hours_enabled"}),
    ("/appearance", {"theme_mode": "blue"}, "theme_mode_invalid", {"field": "theme_mode"}),
    ("/appearance", {"layout_version": "v9"}, "invalid_input", {"field": "layout_version"}),
    ("/push", {"endpoint": "https://fcm.googleapis.com/x"}, "field_required", {"field": "keys"}),
    ("/push", {"endpoint": "https://fcm.googleapis.com/x", "keys": {"p256dh": " ", "auth": "b"}},
     "push_key_empty", {"field": "keys.p256dh"}),
    ("/push", {"endpoint": "https://[::1", "keys": _KEYS}, "push_endpoint_malformed", {"field": "endpoint"}),
    ("/push", {"endpoint": "http://fcm.googleapis.com/x", "keys": _KEYS}, "push_endpoint_not_https", {"field": "endpoint"}),
    ("/push", {"endpoint": "https://evil.example/x", "keys": _KEYS}, "push_endpoint_unknown", {"field": "endpoint"}),
    ("/board", {"done_files_retention_days": -1}, "value_too_small", {"field": "done_files_retention_days", "min": 0}),
    ("/board", {"done_files_retention_days": 9999}, "value_too_big", {"field": "done_files_retention_days", "max": 3650}),
    ("/workspace", {"name": "x" * 321}, "value_too_long", {"field": "name", "max": 320}),
    ("/workspace", ["not", "an", "object"], "invalid_input", {"field": ""}),
])
def test_a_422_gains_a_code_and_keeps_its_detail(path, body, code, params):
    """`detail` is compared with what an app without our handlers answers: the agents and the V2 read it."""
    answer = _app(True).put(path, json=body)
    plain = _app(False).put(path, json=body)
    assert answer.status_code == plain.status_code == 422
    assert answer.json()["code"] == code
    assert answer.json()["params"] == params
    assert set(params) == set(ERROR_PARAMS[code])
    assert isinstance(answer.json()["detail"], list)
    assert _without_our_attributes(plain.json()["detail"]) == answer.json()["detail"]


def _without_our_attributes(detail: list) -> list:
    """Without the handler FastAPI prints the attributes of the exception in `ctx.error`; a plain ValueError printed {}."""
    return [
        {**error, "ctx": {**error["ctx"], "error": {}}} if "error" in error.get("ctx", {}) else error for error in detail
    ]


def test_the_422_of_a_broken_body_has_a_code_too():
    response = _app(True).put("/board", content="{", headers={"Content-Type": "application/json"})
    assert response.status_code == 422
    assert response.json()["code"] == "invalid_input"
    assert response.json()["detail"][0]["type"] == "json_invalid"


def test_the_message_of_a_validator_is_the_one_of_always():
    detail = _app(True).put("/notifications", json={"quiet_hours_start": "25:00"}).json()["detail"]
    assert detail == [{
        "type": "value_error",
        "loc": ["body", "quiet_hours_start"],
        "msg": "Value error, horário deve estar no formato HH:MM (24h)",
        "input": "25:00",
        "ctx": {"error": {}},
    }]
