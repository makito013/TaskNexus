"""Adaptador MCP standalone: ponte entre as tools de card expostas ao `claude`
CLI (via --mcp-config) — `criar_card`, `mover_card`, `editar_card`,
`excluir_card`, `ver_card`, `listar_cards`, `anexar_arquivo_card`,
`perguntar_card` — e o backend FastAPI do Escritório (endpoints POST
/api/hooks/cards/{create,move,update,delete,get,list,attach,questions}).

Roda como PROCESSO FILHO do `claude` CLI (subprocess separado do backend
FastAPI, spawnado pelo próprio CLI a partir do comando/args em
_build_mcp_config_json em app/main.py), não como parte do app FastAPI.
Por isso é stdlib puro, sem NENHUM import do resto de `app/` — não pode
depender de nada que só exista dentro do processo do backend. Mesmo esqueleto
de `mcp_task_adapter.py` (JSON-RPC 2.0 line-delimited sobre stdio, leitura de
ESCRITORIO_CLAUDE_SESSION_ID via env var).

Protocolo: JSON-RPC 2.0 line-delimited sobre stdio (uma mensagem JSON por
linha em stdin, uma resposta JSON por linha em stdout, com flush() explícito
— o `claude` CLI lê stdout linha a linha).

Diferença deliberada em relação a `mcp_task_adapter.py`: aquele adapter é
fire-and-forget silencioso (a tool sempre responde "tarefa criada", mesmo se
o POST falhar). Aqui NÃO — 05-ARQUITETO.md seção 3 exige que uma violação de
regra de negócio (permissão negada, pai inexistente, etc.) seja comunicada de
volta ao agente como texto legível, porque o backend processou a requisição e
a rejeitou por uma razão real, não porque a sessão sumiu. Por isso o adapter
lê e repassa o corpo da resposta HTTP (`{success, error}` / `{success,
card_id}`) em vez de ignorá-lo. Só uma falha genuína de conectividade (POST
que nem completa) continua tolerante — não trava esperando retry, mas também
não finge sucesso: retorna um erro genérico de conectividade como resultado
da tool. Uma resposta HTTP de erro (422, 500, ...) NÃO é falha de
conectividade e volta ao agente com o status e o `detail` do backend; e
argumentos fora do inputSchema são barrados antes do POST
(`_validate_arguments`), com a lista dos parâmetros aceitos.

Compatibilidade: ambiente roda Python 3.9.6 — sem match/case, sem `X | Y` em
anotação de runtime (só sob `from __future__ import annotations`, que está
declarado abaixo e cobre isso).
"""

from __future__ import annotations

import json
import os
import socket
import ssl
import sys
import urllib.error
import urllib.request

# Sobrescrevíveis via env var — o backend (main.py, _build_mcp_config_json)
# injeta as URLs corretas com base na porta/esquema reais do deploy. O
# fallback localhost:8000 existe só para rodar o adapter manualmente em dev
# (sem deploy.ps1), e é intencionalmente diferente da porta de produção para
# falhar cedo se as env vars não estiverem configuradas.
HOOK_CREATE_URL = os.environ.get(
    "ESCRITORIO_HOOK_CREATE_URL", "http://localhost:8000/api/hooks/cards/create"
)
HOOK_MOVE_URL = os.environ.get(
    "ESCRITORIO_HOOK_MOVE_URL", "http://localhost:8000/api/hooks/cards/move"
)
HOOK_UPDATE_URL = os.environ.get(
    "ESCRITORIO_HOOK_UPDATE_URL", "http://localhost:8000/api/hooks/cards/update"
)
HOOK_DELETE_URL = os.environ.get(
    "ESCRITORIO_HOOK_DELETE_URL", "http://localhost:8000/api/hooks/cards/delete"
)
HOOK_GET_URL = os.environ.get(
    "ESCRITORIO_HOOK_GET_URL", "http://localhost:8000/api/hooks/cards/get"
)
HOOK_LIST_URL = os.environ.get(
    "ESCRITORIO_HOOK_LIST_URL", "http://localhost:8000/api/hooks/cards/list"
)
HOOK_ATTACH_URL = os.environ.get(
    "ESCRITORIO_HOOK_ATTACH_URL", "http://localhost:8000/api/hooks/cards/attach"
)
HOOK_ASK_URL = os.environ.get(
    "ESCRITORIO_HOOK_ASK_URL", "http://localhost:8000/api/hooks/cards/questions"
)

# Contexto SSL que não valida certificado — seguro aqui porque a conexão é
# estritamente loopback (127.0.0.1). Necessário quando o deploy usa TLS: o
# cert é emitido para o hostname do Tailscale, não para 127.0.0.1.
_SSL_CTX = ssl.create_default_context()
_SSL_CTX.check_hostname = False
_SSL_CTX.verify_mode = ssl.CERT_NONE

_CONNECTIVITY_ERROR_TEXT = (
    "Não foi possível conectar ao backend do Escritório para processar esta ação."
)

# Seconds each hook request may take. It used to be a fixed 3 s, and a board
# poll hydrating every card was enough to push a create past it (card #213).
# Read once at import, like the URLs; invalid or <= 0 falls back to default.
DEFAULT_HOOK_TIMEOUT_SECONDS = 30.0


def _read_hook_timeout() -> float:
    try:
        value = float(os.environ.get("ESCRITORIO_HOOK_TIMEOUT", ""))
    except ValueError:
        return DEFAULT_HOOK_TIMEOUT_SECONDS
    if value != value or value <= 0:  # NaN or non-positive
        return DEFAULT_HOOK_TIMEOUT_SECONDS
    return value


HOOK_TIMEOUT_SECONDS = _read_hook_timeout()

# Returned by `_post_json` when the request was sent but no answer came back
# in time. Distinct from None (no connection at all): the backend may have
# applied the action, so a write tool must not tell the agent it failed.
TIMED_OUT = object()

_WRITE_TIMEOUT_TEXT = (
    "O backend do Escritório não respondeu a tempo. A ação PODE ter sido "
    "aplicada. Confira com listar_cards ou ver_card antes de repetir."
)
_READ_TIMEOUT_TEXT = (
    "O backend do Escritório demorou para responder. Tente de novo."
)

# Manual copy of models.CARD_TIPOS: the literal list of valid tipo values
# announced in the inputSchema. This adapter is pure-stdlib Python 3.9 and runs
# as a child process of the `claude` CLI, so it cannot import from `app/` —
# hence the copy. When a 4th tipo is added, update models.CARD_TIPOS, this
# _TIPO_ENUM, and both assertions in test_mcp_card_adapter.py (criar_card and
# editar_card) together: a value forgotten here fails silently (the agent
# never gets it). Defined up here because TOOL_CRIAR_CARD already references it.
_TIPO_ENUM = ["bug", "hotfix", "historia"]

# Manual copy of models.CARD_PRIORIDADES, same reasoning (and same "update
# together" rule, including test_mcp_card_adapter.py) as _TIPO_ENUM above.
_PRIORIDADE_ENUM = ["muito_baixa", "baixa", "media", "alta", "muito_alta"]

_PRIORIDADE_PROPERTY = {
    "type": "string",
    "enum": _PRIORIDADE_ENUM,
    "description": (
        "Prioridade do card, da menor para a maior: muito_baixa, baixa, "
        "media, alta, muito_alta."
    ),
}

TOOL_CRIAR_CARD = {
    "name": "criar_card",
    "description": (
        "Cria um card de tarefa no board do Escritório para o projeto atual. "
        "Use para registrar trabalho a fazer que o usuário deve acompanhar "
        "fora do chat. NÃO cria diretamente na coluna marcada como concluída "
        "— o backend rejeita. Pode opcionalmente ser criado como subtarefa de "
        "um card existente via parent_id."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {
            "titulo": {"type": "string"},
            # No `enum`: as colunas do board são criadas/renomeadas/excluídas
            # pelo usuário em tempo de execução, então um enum estático no
            # schema da tool ficaria errado no minuto seguinte. A validação é
            # SERVER-SIDE (main._validate_card_status), e a mensagem de erro
            # lista os slugs válidos — é ela que faz as vezes de descoberta.
            "status": {
                "type": "string",
                "description": (
                    "Slug da coluna de destino. Se omitido, usa o slug legado "
                    "'a_fazer' — que NÃO é garantido: se essa coluna tiver "
                    "sido excluída, a criação é rejeitada como qualquer outro "
                    "slug inexistente. Toda rejeição traz a lista de slugs "
                    "válidos na mensagem de erro."
                ),
            },
            "descricao": {"type": "string"},
            "tipo": {
                "type": "string",
                "enum": _TIPO_ENUM,
                "description": (
                    "Campo informativo (bug/hotfix/historia). Não altera o "
                    "fluxo do agente."
                ),
            },
            "prioridade": _PRIORIDADE_PROPERTY,
            "parent_id": {"type": "integer"},
            "projeto_id": {
                "type": "string",
                "description": (
                    "ID do sub-projeto do mesmo cliente onde deve ser criado, "
                    "se diferente do projeto da conversa atual. Se omitido, usa "
                    "o projeto da conversa atual."
                ),
            },
        },
        "required": ["titulo"],
    },
}

TOOL_MOVER_CARD = {
    "name": "mover_card",
    "description": (
        "Move um card para outra coluna do board, inclusive para a coluna "
        "concluída. Qualquer agente pode mover qualquer card — não importa "
        "quem o criou — desde que o card pertença ao mesmo cliente da conversa "
        "atual. Cards de outro cliente não podem ser movidos."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {
            "card_id": {"type": "integer"},
            # Sem `enum` pelo mesmo motivo de criar_card acima.
            "novo_status": {
                "type": "string",
                "description": (
                    "Slug da coluna de destino. Um slug inexistente é "
                    "rejeitado com a lista de slugs válidos na mensagem de "
                    "erro."
                ),
            },
        },
        "required": ["card_id", "novo_status"],
    },
}

TOOL_EDITAR_CARD = {
    "name": "editar_card",
    "description": (
        "Edita o conteúdo de um card existente: título, descrição, status, "
        "tipo e/ou prioridade. Campos omitidos ficam inalterados; `tipo` ou "
        "`prioridade` com string vazia limpa o campo. Use para corrigir ou completar o texto de um "
        "card já criado. Só é possível editar cards do mesmo cliente da "
        "conversa atual — cards de outro cliente não podem ser editados."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {
            "card_id": {"type": "integer"},
            "titulo": {"type": "string"},
            "descricao": {"type": "string"},
            # Sem `enum` pelo mesmo motivo de criar_card/mover_card acima.
            "status": {
                "type": "string",
                "description": (
                    "Slug da coluna de destino. Um slug inexistente é "
                    "rejeitado com a lista de slugs válidos na mensagem de "
                    "erro."
                ),
            },
            "tipo": {
                "type": "string",
                "enum": _TIPO_ENUM,
                "description": (
                    "Campo informativo (bug/hotfix/historia). Não altera o "
                    "fluxo do agente."
                ),
            },
            "prioridade": _PRIORIDADE_PROPERTY,
        },
        "required": ["card_id"],
    },
}

TOOL_EXCLUIR_CARD = {
    "name": "excluir_card",
    "description": (
        "Exclui um card do board. Excluir um card de topo exclui junto os "
        "subcards dele. Só é possível excluir cards do mesmo cliente da "
        "conversa atual — cards de outro cliente não podem ser excluídos."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {"card_id": {"type": "integer"}},
        "required": ["card_id"],
    },
}

TOOL_VER_CARD = {
    "name": "ver_card",
    "description": (
        "Mostra os dados de um card específico pelo id (título, descrição, "
        "status, projeto, origem, datas, anexos e perguntas). Use antes de "
        "editar para revisar o conteúdo atual. O campo `questions` traz as "
        "perguntas feitas com perguntar_card: `answer` é a resposta do usuário "
        "(null = ainda sem resposta). Quando o usuário mandar seguir com um "
        "card em que você deixou perguntas, chame ver_card e leia as respostas "
        "em vez de perguntar de novo no chat. O campo `automation_runs` traz "
        "as últimas execuções de automação deste card, inclusive as puladas "
        "(status `skipped`, motivo em `failure_kind`) (`runs`: status, gatilho, "
        "erro/aviso, resultado e datas; `total`: quantas existem); leia antes "
        "de continuar um trabalho iniciado por uma automação, pois o chat da "
        "execução pode já ter sido apagado. Só é possível consultar cards do "
        "mesmo cliente da conversa atual."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {"card_id": {"type": "integer"}},
        "required": ["card_id"],
    },
}

TOOL_LISTAR_CARDS = {
    "name": "listar_cards",
    "description": (
        "Lista os cards do board com seus ids, para descobrir o id de um card "
        "antes de vê-lo, editá-lo, movê-lo ou excluí-lo. Sem argumentos, "
        "lista os cards de TODOS os projetos do cliente da conversa atual; "
        "com projeto_id, lista só aquele projeto. Sempre restrito ao mesmo "
        "cliente da conversa atual — cards de outro cliente nunca aparecem."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {
            "projeto_id": {
                "type": "string",
                "description": (
                    "ID do projeto do mesmo cliente cujos cards devem ser "
                    "listados. Se omitido, lista os cards de todos os "
                    "projetos do cliente."
                ),
            },
        },
        "required": [],
    },
}

TOOL_ANEXAR_ARQUIVO_CARD = {
    "name": "anexar_arquivo_card",
    "description": (
        "Anexa um arquivo do projeto atual a um card do board (qualquer tipo; "
        ".md, .pdf e .html abrem direto no visualizador do card, os demais "
        "ficam para download). O arquivo é COPIADO: alterações posteriores no "
        "projeto não mudam o anexo — para atualizar, anexe de novo. Limites: "
        "10 anexos por card e 25 MB por arquivo. Só para cards do mesmo "
        "cliente da conversa atual. Use ver_card para ver o que já está anexado."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {
            "card_id": {"type": "integer"},
            "caminho": {
                "type": "string",
                "description": (
                    "Caminho do arquivo, relativo à raiz do projeto atual (ex.: "
                    "docs/plano.md) ou absoluto dentro dele."
                ),
            },
        },
        "required": ["card_id", "caminho"],
    },
}

TOOL_PERGUNTAR_CARD = {
    "name": "perguntar_card",
    "description": (
        "Registra uma ou mais perguntas num card do board para o usuário "
        "responder direto no card (seção \"Perguntas do agente\" do modal). "
        "Use quando precisar de decisões ou informações do usuário para seguir "
        "com o card: faça todas as perguntas de uma vez, avise no chat que "
        "elas estão no card e pare. Quando o usuário mandar seguir, chame "
        "ver_card e leia as respostas no campo `questions`. Limite de 30 "
        "perguntas sem resposta por card (as já respondidas não contam). Só para cards do mesmo cliente da conversa atual."
    ),
    "inputSchema": {
        "type": "object",
        "properties": {
            "card_id": {"type": "integer"},
            "perguntas": {
                "type": "array",
                "items": {"type": "string"},
                "minItems": 1,
                "description": (
                    "Lista de perguntas, uma por item, cada uma autoexplicativa "
                    "(o usuário lê no card, fora do contexto do chat)."
                ),
            },
        },
        "required": ["card_id", "perguntas"],
    },
}

TOOLS = [
    TOOL_CRIAR_CARD,
    TOOL_MOVER_CARD,
    TOOL_EDITAR_CARD,
    TOOL_EXCLUIR_CARD,
    TOOL_VER_CARD,
    TOOL_LISTAR_CARDS,
    TOOL_ANEXAR_ARQUIVO_CARD,
    TOOL_PERGUNTAR_CARD,
]

_TOOLS_BY_NAME = {tool["name"]: tool for tool in TOOLS}

# Tipos JSON Schema usados nos inputSchema acima -> nome legível na mensagem.
_SCHEMA_TYPE_LABEL = {"integer": "inteiro", "string": "texto", "array": "lista de textos"}


def _validate_arguments(tool: dict, arguments: dict):
    """Confere `arguments` contra o inputSchema da tool ANTES do POST.

    Retorna `(argumentos, None)` quando válidos, ou `(None, mensagem)`. O
    `claude` CLI não garante que o agente respeite o schema: já houve
    `mover_card({"id": "133", "coluna": "feito"})`, que chegava ao backend
    como `card_id: null` e voltava como erro de conectividade. A mensagem lista
    os parâmetros aceitos para o agente conseguir se corrigir sozinho.

    Parâmetro desconhecido é rejeitado, não ignorado: em `editar_card`, um
    `coluna` no lugar de `status` seria descartado em silêncio e a tool
    responderia "editado com sucesso" sem ter mudado nada.

    Inteiro enviado como string só de dígitos ("133") é convertido em vez de
    rejeitado — o backend (Pydantic) já aceitaria, e é o deslize mais comum.
    """
    schema = tool["inputSchema"]
    properties = schema.get("properties", {})
    problems = []

    unknown = sorted(name for name in arguments if name not in properties)
    if unknown:
        problems.append("parâmetro(s) desconhecido(s): " + ", ".join(unknown))

    missing = [name for name in schema.get("required", []) if arguments.get(name) is None]
    if missing:
        problems.append("parâmetro(s) obrigatório(s) ausente(s): " + ", ".join(missing))

    validated = dict(arguments)
    for name, value in arguments.items():
        expected = properties.get(name, {}).get("type")
        if value is None or expected is None:
            continue
        if expected == "integer":
            if isinstance(value, str) and value.strip().isdigit():
                validated[name] = int(value)
            elif isinstance(value, bool) or not isinstance(value, int):
                problems.append("{0} deve ser inteiro (recebido: {1})".format(
                    name, json.dumps(value, ensure_ascii=False)))
        elif expected == "string" and not isinstance(value, str):
            problems.append("{0} deve ser texto (recebido: {1})".format(
                name, json.dumps(value, ensure_ascii=False)))
        elif expected == "array":
            # Only arrays of strings exist in these schemas (perguntar_card).
            # A bare string is the most common slip: accept it as one item.
            if isinstance(value, str):
                validated[name] = [value]
            elif not isinstance(value, list) or not all(isinstance(v, str) for v in value):
                problems.append("{0} deve ser uma lista de textos (recebido: {1})".format(
                    name, json.dumps(value, ensure_ascii=False)))

    if not problems:
        return validated, None

    required = set(schema.get("required", []))
    accepted = ", ".join(
        "{0} ({1}{2})".format(
            name,
            _SCHEMA_TYPE_LABEL.get(prop.get("type"), prop.get("type")),
            ", obrigatório" if name in required else "",
        )
        for name, prop in properties.items()
    )
    return None, "Argumentos inválidos para {0}: {1}. Parâmetros aceitos: {2}.".format(
        tool["name"], "; ".join(problems), accepted or "nenhum"
    )


def _write_message(message: dict) -> None:
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def _success_response(request_id, result: dict) -> dict:
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def _error_response(request_id, code: int, message: str) -> dict:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def _handle_initialize(request: dict) -> dict:
    params = request.get("params") or {}
    protocol_version = params.get("protocolVersion", "2024-11-05")
    return _success_response(
        request.get("id"),
        {
            "protocolVersion": protocol_version,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "escritorio-cards", "version": "1.0.0"},
        },
    )


def _handle_tools_list(request: dict) -> dict:
    return _success_response(request.get("id"), {"tools": TOOLS})


def _post_json(url: str, body: dict):
    """POST JSON via urllib e retorna o corpo da resposta já desserializado.

    Diferente do `_post_task` fire-and-forget de mcp_task_adapter.py: aqui o
    chamador PRECISA do corpo da resposta (`{success, error}` /
    `{success, card_id}`) para decidir o que reportar ao agente.

    Failure results, never a silent success:
    - TIMED_OUT: no answer within HOOK_TIMEOUT_SECONDS. The backend may still
      have applied the action, so `_format_result` words it per tool kind.
    - None: no connection at all (refused, DNS, ...). Nothing was applied.
    - `{"success": False, ...}`: the backend answered with an HTTP error or
      with a body that is not JSON.
    """
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        ctx = _SSL_CTX if url.startswith("https://") else None
        with urllib.request.urlopen(
            req, timeout=HOOK_TIMEOUT_SECONDS, context=ctx
        ) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        # O backend RESPONDEU (422 de validação do Pydantic, 500, ...): não é
        # falha de conectividade. Reportar como tal faz o agente concluir que
        # o backend caiu e repetir a mesma chamada inválida em vez de
        # corrigi-la. Precisa vir antes do `except URLError` porque
        # HTTPError é subclasse de URLError.
        return {"success": False, "error": _http_error_text(exc)}
    except urllib.error.URLError as exc:
        # urllib wraps errors raised while SENDING (connect included) in
        # URLError; a timeout there still means "no answer in time".
        if isinstance(exc.reason, (socket.timeout, TimeoutError)):
            return TIMED_OUT
        return None
    except (socket.timeout, TimeoutError):
        # Raised bare while waiting for / reading the response: the request
        # was sent, so the backend may well have applied it.
        return TIMED_OUT
    except Exception:
        return None
    try:
        return json.loads(raw)
    except ValueError:
        return {
            "success": False,
            "error": "O backend do Escritório devolveu uma resposta inválida.",
        }


def _http_error_text(exc) -> str:
    """Monta a mensagem de um HTTPError a partir do corpo da resposta. O
    formato de 422 do FastAPI é `{"detail": [{"loc": [...], "msg": ...}]}`;
    qualquer outro corpo (texto, JSON sem `detail`) vira só o status."""
    detail = None
    try:
        detail = json.loads(exc.read()).get("detail")
    except Exception:
        pass
    if isinstance(detail, list):
        parts = []
        for item in detail:
            if not isinstance(item, dict):
                continue
            loc = [str(p) for p in item.get("loc") or [] if p != "body"]
            msg = item.get("msg") or "inválido"
            parts.append("{0}: {1}".format(".".join(loc), msg) if loc else msg)
        detail = "; ".join(parts)
    text = "O backend do Escritório rejeitou a requisição (HTTP {0}).".format(exc.code)
    if detail:
        text += " {0}".format(detail)
    return text


def _format_result(result, success_text: str, read_only: bool = False) -> str:
    """Traduz o corpo JSON de qualquer /api/hooks/cards/* para o texto que a
    tool devolve ao agente. `success: False` -> texto de erro de negócio
    (regra violada, permissão negada); `success: True` -> `success_text`;
    ausência da chave `success` (resposta {"status": "ok"} do no-op
    silencioso quando claude_session_id não resolve para uma session_key,
    mesmo padrão de hook_task/hook_stop) -> mensagem informativa, já que
    nenhum card foi de fato criado/alterado/consultado.

    Nas tools de consulta (ver_card/listar_cards) e no excluir_card, o
    `success_text` NÃO é uma frase fixa: o chamador o monta a partir do
    próprio payload (o card, a lista, a contagem de subcards) — é o payload
    que interessa ao agente, não a confirmação.

    `read_only` only changes the timeout text: a query is safe to repeat,
    while a write that timed out may already have been applied."""
    if result is TIMED_OUT:
        return _READ_TIMEOUT_TEXT if read_only else _WRITE_TIMEOUT_TEXT
    if result is None:
        return _CONNECTIVITY_ERROR_TEXT
    if result.get("success") is False:
        return result.get("error") or "Erro desconhecido ao processar o card."
    if result.get("success") is True:
        return success_text
    return "Não foi possível processar: sessão não encontrada."


def _handle_criar_card(arguments: dict) -> str:
    body = {
        "claude_session_id": os.environ.get("ESCRITORIO_CLAUDE_SESSION_ID", ""),
        "titulo": arguments.get("titulo"),
        "status": arguments.get("status", "a_fazer"),
        "descricao": arguments.get("descricao"),
        "tipo": arguments.get("tipo"),
        "prioridade": arguments.get("prioridade"),
        "parent_id": arguments.get("parent_id"),
        # Opcional (Tarefa 6): sub-projeto do mesmo cliente. Só entra no corpo
        # quando o agente informa — omitido -> backend usa o projeto da
        # conversa atual (derivado da session_key).
        "projeto_id": arguments.get("projeto_id"),
    }
    result = _post_json(HOOK_CREATE_URL, body)
    card_id = result.get("card_id") if isinstance(result, dict) else None
    if isinstance(result, dict) and result.get("deduplicated"):
        # The backend found this conversation's card with the same title made
        # moments ago (usually a retry after a timeout) and returned it.
        success_text = (
            "Este card já tinha sido criado há pouco nesta conversa (id {0}); "
            "nenhum card novo foi criado."
        ).format(card_id)
    elif card_id is not None:
        success_text = "Card criado com sucesso (id {0}).".format(card_id)
    else:
        success_text = "Card criado com sucesso."
    return _format_result(result, success_text)


def _handle_mover_card(arguments: dict) -> str:
    body = {
        "claude_session_id": os.environ.get("ESCRITORIO_CLAUDE_SESSION_ID", ""),
        "card_id": arguments.get("card_id"),
        "novo_status": arguments.get("novo_status"),
    }
    result = _post_json(HOOK_MOVE_URL, body)
    return _format_result(result, "Card movido com sucesso.")


def _handle_editar_card(arguments: dict) -> str:
    body = {
        "claude_session_id": os.environ.get("ESCRITORIO_CLAUDE_SESSION_ID", ""),
        "card_id": arguments.get("card_id"),
        "titulo": arguments.get("titulo"),
        "descricao": arguments.get("descricao"),
        "status": arguments.get("status"),
        "tipo": arguments.get("tipo"),
        "prioridade": arguments.get("prioridade"),
    }
    result = _post_json(HOOK_UPDATE_URL, body)
    return _format_result(result, "Card editado com sucesso.")


def _handle_excluir_card(arguments: dict) -> str:
    body = {
        "claude_session_id": os.environ.get("ESCRITORIO_CLAUDE_SESSION_ID", ""),
        "card_id": arguments.get("card_id"),
    }
    result = _post_json(HOOK_DELETE_URL, body)
    subcards = result.get("subcards_afetados") if isinstance(result, dict) else None
    success_text = "Card excluído com sucesso."
    if subcards:
        success_text += " {0} subcard(s) excluído(s) junto.".format(subcards)
    return _format_result(result, success_text)


def _handle_ver_card(arguments: dict) -> str:
    body = {
        "claude_session_id": os.environ.get("ESCRITORIO_CLAUDE_SESSION_ID", ""),
        "card_id": arguments.get("card_id"),
    }
    result = _post_json(HOOK_GET_URL, body)
    card = result.get("card") if isinstance(result, dict) else None
    # O próprio payload é a resposta útil da tool — serializado como JSON
    # legível em vez de uma frase fixa de sucesso.
    success_text = (
        json.dumps(card, ensure_ascii=False, indent=2)
        if card is not None
        else "Card não encontrado."
    )
    return _format_result(result, success_text, read_only=True)


def _handle_listar_cards(arguments: dict) -> str:
    body = {
        "claude_session_id": os.environ.get("ESCRITORIO_CLAUDE_SESSION_ID", ""),
    }
    # Só entra no corpo quando o agente informa de fato: mandar "" faria o
    # backend cair no ramo "usa o projeto da conversa atual" em vez de listar
    # o cliente inteiro (ver hook_cards_list).
    projeto_id = arguments.get("projeto_id")
    if projeto_id:
        body["projeto_id"] = projeto_id

    result = _post_json(HOOK_LIST_URL, body)
    cards = result.get("cards") if isinstance(result, dict) else None
    if cards:
        success_text = "{0} card(s) encontrado(s):\n{1}".format(
            len(cards), json.dumps(cards, ensure_ascii=False, indent=2)
        )
    else:
        # Lista vazia continua sendo sucesso (o backend devolve success=True
        # com cards=[]); _format_result só chega aqui nesse caso.
        success_text = "Nenhum card encontrado."
    return _format_result(result, success_text, read_only=True)


def _handle_anexar_arquivo_card(arguments: dict) -> str:
    body = {
        "claude_session_id": os.environ.get("ESCRITORIO_CLAUDE_SESSION_ID", ""),
        "card_id": arguments.get("card_id"),
        "caminho": arguments.get("caminho"),
    }
    result = _post_json(HOOK_ATTACH_URL, body)
    attachment = result.get("attachment") if isinstance(result, dict) else None
    if attachment:
        success_text = "Arquivo {0} anexado ao card {1} (anexo id {2}).".format(
            attachment.get("filename"), attachment.get("card_id"), attachment.get("id")
        )
    else:
        success_text = "Arquivo anexado ao card."
    return _format_result(result, success_text)


def _handle_perguntar_card(arguments: dict) -> str:
    body = {
        "claude_session_id": os.environ.get("ESCRITORIO_CLAUDE_SESSION_ID", ""),
        "card_id": arguments.get("card_id"),
        "perguntas": arguments.get("perguntas"),
    }
    result = _post_json(HOOK_ASK_URL, body)
    questions = result.get("questions") if isinstance(result, dict) else None
    count = len(questions) if questions else 0
    success_text = (
        "{0} pergunta(s) registrada(s) no card {1}. Avise o usuário que elas "
        "estão no card e aguarde; depois leia as respostas com ver_card."
    ).format(count, arguments.get("card_id"))
    return _format_result(result, success_text)


def _handle_tools_call(request: dict) -> dict:
    params = request.get("params") or {}
    tool_name = params.get("name")
    arguments = params.get("arguments") or {}

    tool = _TOOLS_BY_NAME.get(tool_name)
    error_text = None
    if tool is not None:
        arguments, error_text = _validate_arguments(tool, arguments)

    if error_text is not None:
        text = error_text
    elif tool_name == TOOL_CRIAR_CARD["name"]:
        text = _handle_criar_card(arguments)
    elif tool_name == TOOL_MOVER_CARD["name"]:
        text = _handle_mover_card(arguments)
    elif tool_name == TOOL_EDITAR_CARD["name"]:
        text = _handle_editar_card(arguments)
    elif tool_name == TOOL_EXCLUIR_CARD["name"]:
        text = _handle_excluir_card(arguments)
    elif tool_name == TOOL_VER_CARD["name"]:
        text = _handle_ver_card(arguments)
    elif tool_name == TOOL_LISTAR_CARDS["name"]:
        text = _handle_listar_cards(arguments)
    elif tool_name == TOOL_ANEXAR_ARQUIVO_CARD["name"]:
        text = _handle_anexar_arquivo_card(arguments)
    elif tool_name == TOOL_PERGUNTAR_CARD["name"]:
        text = _handle_perguntar_card(arguments)
    else:
        text = "Tool desconhecida: {0}".format(tool_name)

    return _success_response(
        request.get("id"),
        {"content": [{"type": "text", "text": text}]},
    )


def _handle_request(request: dict):
    method = request.get("method")
    has_id = "id" in request

    if method == "initialize":
        return _handle_initialize(request)
    if method == "notifications/initialized":
        return None
    if method == "tools/list":
        return _handle_tools_list(request)
    if method == "tools/call":
        return _handle_tools_call(request)

    if has_id:
        return _error_response(request.get("id"), -32601, "Method not found: {0}".format(method))
    return None


def main() -> None:
    # Python 3.9 on Windows decodes stdin/stdout with locale.getpreferredencoding()
    # (cp1252/cp850) instead of UTF-8 when the stream is a pipe (not a real
    # console) — which is exactly how the `claude` CLI spawns this adapter.
    # Must be the very first statement in main(): reconfigure() raises
    # io.UnsupportedOperation once any byte has already been consumed from the
    # stream. errors="replace" on stdin is load-bearing, not cosmetic — the
    # decode happens in the `for line in sys.stdin:` loop below, outside the
    # try/except around json.loads(); without it, a single invalid byte raises
    # UnicodeDecodeError there and kills the adapter process silently for the
    # rest of the session.
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            continue
        try:
            response = _handle_request(request)
        except Exception as exc:
            response = _error_response(request.get("id"), -32603, "Internal error: {0}".format(exc))
        if response is not None:
            _write_message(response)


if __name__ == "__main__":
    main()
