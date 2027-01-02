"""Stable codes for the refusals the screens show.

The server keeps writing its messages (`detail`, `error`, `str(exc)`), which the agents and the V2 read and which never
change for the sake of a screen. Next to them go a `code` and its `params`: the V3 writes the sentence in the language of
the device (`frontend/src/i18n/serverErrors.js`) and falls back to the message when it does not know the code.

The chat, the automations and the board files have errors and lists of codes of their own; the codes below are the ones of
every other route.
"""
from __future__ import annotations

from typing import Any, Mapping

from fastapi import FastAPI, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

# Every code and the names of its params. Closed on purpose: a test of the backend refuses a code that is not here (or comes
# with other params) and `serverCodes.test.js` demands a text for each one, in every language.
# The params are data (a name, a number), never a sentence; a number that decides the plural is called `count`.
ERROR_PARAMS: dict[str, tuple[str, ...]] = {
    # 422 of a request body. `field` is the technical name of the field: for the screen to decide, not to show.
    "invalid_input": ("field",),
    "field_required": ("field",),
    "value_too_long": ("field", "max"),
    "value_too_small": ("field", "min"),
    "value_too_big": ("field", "max"),
    "theme_mode_invalid": ("field",),
    "time_of_day_invalid": ("field",),
    "push_key_empty": ("field",),
    "push_endpoint_malformed": ("field",),
    "push_endpoint_not_https": ("field",),
    "push_endpoint_unknown": ("field",),
    # Push
    "push_device_limit": ("max",),
    # Cards. `card_not_found` is a code of the automations too: one text, no params. The codes in Portuguese are the
    # `reason` the board already had.
    "card_not_found": (),
    "card_parent_not_found": ("card_id",),
    "card_parent_is_subcard": ("card_id",),
    "card_project_required": (),
    "card_project_empty": (),
    "subcard_follows_parent": (),
    "coluna_inexistente": ("column", "valid"),
    "card_position_stale": (),
    "card_question_not_found": (),
    "task_not_found": (),
    # Columns of the board
    "column_name_empty": (),
    "column_name_in_use": ("label",),
    "column_order_stale": (),
    "board_column_not_found": ("slug",),
    "coluna_concluida": (),
    "ultima_coluna": (),
    "coluna_com_cards": ("count",),
    # Images and files of a card
    "card_image_not_found": (),
    "card_image_too_large": ("max_mb",),
    "card_image_invalid": (),
    "card_image_limit": ("card_id", "max"),
    "card_attachment_not_found": (),
    "card_attachment_too_large": ("max_mb",),
    "card_attachment_limit": ("card_id", "max"),
    "card_attachment_name_refused": (),
    # Registry of projects and folders. `adopt_conflict` is the one of a folder; the ones of a project keep it in
    # `detail.code` and tell themselves apart at the top of the body.
    "workspace_not_found": (),
    "workspace_project_not_found": (),
    "workspace_archived": (),
    "primary_locked": (),
    "adopt_conflict": (),
    "adopt_workspace_archived": (),
    "adopt_workspace_exists": (),
    "adopt_workspace_unknown": (),
    # Files, viewer and artifacts
    "path_required": (),
    "path_character_invalid": (),
    "path_separator_invalid": (),
    "path_outside_project": (),
    "file_protected": (),
    "file_not_found": ("path",),
    "path_is_folder": ("path",),
    "file_unreadable": ("path",),
    "file_project_not_found": ("project_id",),
    "session_project_not_found": ("project_id",),
    "viewer_item_not_found": (),
    "artifact_not_found": (),
    "artifact_kind_unsupported": (),
    "artifact_project_required": (),
    "artifact_paths_required": (),
    "artifact_import_limit": ("max",),
    "artifact_kind_filter_invalid": (),
    "artifact_order_invalid": (),
    "artifact_window_invalid": ("max",),
    "artifact_title_required": (),
    "request_body_invalid": (),
    # Terminal: what goes in the `spawn_failed` frame and in the `provisioning_failed` of `/paste` and `/continue`.
    # An error of the system itself (the executable is not there) has no code: its own message says more.
    "terminal_key_reserved": (),
    "terminal_owned_by_chat": (),
    "project_folder_unavailable": ("project_id",),
    "terminal_agent_unavailable": ("agent_id", "project_id"),
    "agent_chat_command_missing": (),
    "agent_chat_timeout": ("seconds", "command"),
    "agent_chat_failed": ("command", "exit_code", "output"),
    "agent_chat_id_missing": ("command", "output"),
    "agent_chat_no_output": ("command",),
}

# The same for `problems[]`, what the registry says about each folder typed: a list of its own, because these codes are
# short words ("empty", "not_found") that other areas could use for something else.
FOLDER_PROBLEM_PARAMS: dict[str, tuple[str, ...]] = {
    "empty": (),
    "not_a_string": (),
    "nul_char": (),
    "too_long": ("max",),
    "not_absolute": (),
    "unc_or_device": (),
    "drive_root": (),
    "projects_root_or_ancestor": (),
    "system_folder": (),
    "home_root": (),
    "sensitive_folder": (),
    "not_found": (),
    "not_a_directory": (),
    "duplicate_in_project": (),
    "too_many_folders": ("max", "additional"),
    "invalid_name": ("max",),
    "no_folders": (),
    "multiple_primary": (),
    "empty_name": (),
    "invalid_folder": (),
    "invalid_key": (),
    "workspace_mismatch": (),
}


class CodedError(Exception):
    """An error with a code. Its message is the one argument of the exception, so `str(exc)` is the plain message whatever
    the builtin class it is mixed with."""

    def __init__(self, message: str, code: str, params: Mapping[str, Any] | None = None):
        super().__init__(message)
        self.code = code
        self.params = dict(params or {})


class CodedValueError(CodedError, ValueError):
    pass


class CodedOSError(CodedError, OSError):
    pass


class CodedLookupError(CodedError, LookupError):
    pass


def code_fields(exc: BaseException) -> dict:
    """`{"code", "params"}` of an error that has a code, else `{}`: what goes next to its message."""
    if isinstance(exc, CodedError):
        return {"code": exc.code, "params": exc.params}
    return {}


class CodedHTTPException(HTTPException):
    """An HTTPException whose body also carries `code` and `params`, next to the same `detail`."""

    def __init__(
        self, status_code: int, detail: Any, code: str, params: Mapping[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ):
        super().__init__(status_code=status_code, detail=detail, headers=headers)
        self.code = code
        self.params = dict(params or {})


def http_error_from(exc: Exception, status_code: int) -> HTTPException:
    """The refusal of a domain error, with its message as `detail` and its code when it has one."""
    if isinstance(exc, CodedError):
        return CodedHTTPException(status_code, str(exc), exc.code, exc.params)
    return HTTPException(status_code=status_code, detail=str(exc))


# pydantic's error type -> (our code, {our param: the name pydantic gives it in `ctx`}).
_VALIDATION_CODES = {
    "missing": ("field_required", {}),
    "string_too_long": ("value_too_long", {"max": "max_length"}),
    "too_long": ("value_too_long", {"max": "max_length"}),
    "greater_than_equal": ("value_too_small", {"min": "ge"}),
    "less_than_equal": ("value_too_big", {"max": "le"}),
}


def _validation_code(error: dict) -> tuple[str, dict]:
    # `loc` starts with where the value came from ("body", "query"); an index of a list names no field.
    names = [part for part in error.get("loc", ())[1:] if isinstance(part, str)]
    params = {"field": ".".join(names)}
    context = error.get("ctx") or {}
    refusal = context.get("error")
    if isinstance(refusal, CodedError):
        return refusal.code, {**params, **refusal.params}
    code, renamed = _VALIDATION_CODES.get(error.get("type"), ("invalid_input", {}))
    return code, {**params, **{ours: context.get(theirs) for ours, theirs in renamed.items()}}


def _plain_context(error: dict) -> dict:
    """FastAPI prints an exception in `ctx` as its attributes: a plain ValueError is `{}`, and a coded one must be too."""
    if not isinstance((error.get("ctx") or {}).get("error"), CodedError):
        return error
    return {**error, "ctx": {**error["ctx"], "error": {}}}


async def _coded_http_exception(_request: Request, exc: CodedHTTPException) -> JSONResponse:
    return JSONResponse(
        {"detail": exc.detail, "code": exc.code, "params": exc.params},
        status_code=exc.status_code, headers=exc.headers,
    )


async def _invalid_request(_request: Request, exc: RequestValidationError) -> JSONResponse:
    """The 422 of FastAPI, with the code of its first problem."""
    errors = list(exc.errors())
    code, params = _validation_code(errors[0]) if errors else ("invalid_input", {"field": ""})
    return JSONResponse(
        {"detail": jsonable_encoder([_plain_context(error) for error in errors]), "code": code, "params": params},
        status_code=422,
    )


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(CodedHTTPException, _coded_http_exception)
    app.add_exception_handler(RequestValidationError, _invalid_request)
