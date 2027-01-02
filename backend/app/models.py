"""Pydantic models for TaskNexus."""

from __future__ import annotations

import math
import re
from typing import Annotated, Any, Literal, get_args
from urllib.parse import urlsplit

from pydantic import (
    BaseModel, BeforeValidator, ConfigDict, Field, StrictBool, StrictFloat, StrictInt, StringConstraints,
    field_validator,
)

from app.api_errors import CodedValueError


# Card tipo — an informational field (bug/hotfix/historia), kept in PT-BR by
# decision for consistency with the other domain fields already in PT-BR in the
# schema. The valid values are derived from CardTipo (via get_args, evaluated at
# import time — `from __future__ import annotations` only defers the ANNOTATION,
# not the RHS of an assignment), so the list is not repeated by hand.
CardTipo = Literal["bug", "hotfix", "historia"]
CARD_TIPOS = get_args(CardTipo)

# Card priority, lowest to highest. PT-BR values for the same reason as
# CardTipo: they are the persisted contract shared with the agents' MCP tools.
CardPrioridade = Literal["muito_baixa", "baixa", "media", "alta", "muito_alta"]
CARD_PRIORIDADES = get_args(CardPrioridade)


class Agent(BaseModel):
    """An agent that can be deployed in a project."""
    id: str
    nome: str
    papel: str
    # Tipo do agente. Deliberadamente `str` livre (sem Literal/Enum): o campo é
    # a chave de dispatch de main._build_agent_cmd, que tem ramo próprio para
    # "claude", "terminal", "cursor" e "antigravity"/"gemini"/"agy", e trata
    # qualquer outro valor pelo ramo genérico (--dangerously-skip-permissions/
    # --prompt-interactive). Ou seja: um valor novo é cadastrável pela UI e já
    # funciona, sem migração de schema. Valores em uso hoje:
    #   "claude"      -> contrato --session-id/--resume + hook Stop + MCP
    #   "codex"       -> OpenAI codex CLI: `resume --last` no resume + `-c`
    #                     overrides para approval/sandbox/trust + notify (fim de
    #                     turno) + os 2 MCP do Escritório (ver _build_codex_cmd)
    #   "antigravity"/"gemini"/"agy" -> --dangerously-skip-permissions +
    #                     --continue no resume (agy não aceita id externo,
    #                     ver docstring de _build_agent_cmd)
    #   "terminal"    -> shell puro, nenhuma flag acrescentada
    #   "cursor"      -> id de sessão provisionado por `cursor-agent create-chat`
    #                     (app/session_provisioner.py) e retomado com --resume
    ia: str
    cmd: list[str] = ["claude"]  # comando executado no PTY
    env: dict[str, str] = {}   # variáveis de ambiente extras aplicadas ao spawn do PTY
                               # (mescladas sobre os.environ, sem passar por shell — ver
                               # pty_manager.py). Valores suportam %VAR%/$VAR (os.path.expandvars).
    default: bool = False
    system_prompt: str | None = None


class Project(BaseModel):
    """A project containing agents and sub-projects."""
    id: str          # slug do path relativo ao root (ex: "podesubir", "podesubir/teste")
    nome: str
    path: str        # caminho absoluto da pasta do projeto
    agentes: list[Agent] = []
    sub_projetos: list[str] = []   # ids dos sub-projetos diretos
    # Campo aditivo — primeiro segmento de `id` antes da 1ª "/" (ver
    # agent_discovery.cliente_id_from_projeto_id). Para um cliente sem
    # subpasta ("podesubir") ou um projeto solto na raiz
    # ("projeto_2"), cliente_id == id (nenhum "/" no meio).
    cliente_id: str = ""
    # Campo aditivo — reflete se a pasta do projeto tem `.claude/`, `.gemini/`
    # OU `.codex/` (ver agent_discovery.scan_projects). Substitui o proxy
    # `agentes non-empty` para o frontend distinguir "projeto elegível para
    # chat" de "pasta-pai sem agente configurado" (usado por
    # listSubProjectsForClient no seletor de "Novo chat"). Default False:
    # pastas-pai sintéticas (missing_parents em scan_projects) nunca setam
    # este campo explicitamente e devem permanecer inelegíveis.
    elegivel: bool = False


class InitFrame(BaseModel):
    """First WebSocket frame on /ws/pty/{session_key}: spawns the PTY (D-04)."""
    type: str
    project_id: str
    agent_id: str | None = None
    cols: int = 80
    rows: int = 24

    @field_validator("cols", "rows")
    @classmethod
    def _bounds(cls, v: int) -> int:
        if not (1 <= v <= 65535):
            raise ValueError("cols and rows must be in range 1..65535")
        return v


class RenameFrame(BaseModel):
    """Body for PATCH /api/sessions/{session_key}/rename (D-08)."""
    display_name: str


class ResizeFrame(BaseModel):
    """Control frame dispatched to PTYProcess.resize() (D-05)."""
    type: str
    cols: int
    rows: int

    @field_validator("cols", "rows")
    @classmethod
    def _bounds(cls, v: int) -> int:
        if not (1 <= v <= 65535):
            raise ValueError("cols and rows must be in range 1..65535")
        return v


class TaskCreateRequest(BaseModel):
    """Body para POST /api/sessions/{session_key}/tasks — criação manual (UI)
    e também o corpo interno usado por POST /api/hooks/task (criação via
    tool MCP do agente)."""
    titulo: str
    descricao_markdown: str
    descricao_html: str | None = None
    # Criação manual (UI) pode vincular a tarefa a um sub-projeto específico.
    # Ação humana direta: NÃO passa pela validação "mesmo cliente"
    # (resolve_projeto_alvo) — essa regra só se aplica ao caminho do agente.
    projeto_id: str | None = None


class Task(BaseModel):
    """Tarefa de validação, escopada por session_key — some quando a sessão
    é limpa/resetada (ver TaskStore.clear_for_session)."""
    id: int
    session_key: str
    titulo: str
    descricao_markdown: str
    descricao_html: str | None = None
    status: str  # "pending" | "done"
    created_at: float
    completed_at: float | None = None
    # NULL = tarefa do próprio projeto da sessão (fallback via session_key na
    # leitura, ver GET /api/tasks/global).
    projeto_id: str | None = None


class HookTaskRequest(BaseModel):
    """Body para POST /api/hooks/task, chamado pelo adaptador MCP
    (mcp_task_adapter.py) rodando como processo filho do `claude` CLI —
    resolve session_key a partir do claude_session_id da CLI, mesmo padrão
    de HookStopRequest implícito em hook_stop."""
    claude_session_id: str
    titulo: str
    descricao_markdown: str
    descricao_html: str | None = None
    # Opcional: sub-projeto alvo do mesmo cliente (validado no backend via
    # resolve_projeto_alvo). Omitido -> projeto da conversa atual.
    projeto_id: str | None = None


class HookTaskDeleteRequest(BaseModel):
    """Body para POST /api/hooks/task/delete (tool `excluir_tarefa`)."""
    claude_session_id: str
    task_id: int


class CardImage(BaseModel):
    """Anexo de imagem de um card/subcard. `url` é o path servido
    estaticamente (ex: /board_uploads/{card_id}/{filename}) — não persistido
    como coluna própria no banco (evita duplicar a fonte de verdade do path,
    que é sempre card_id + filename); é responsabilidade do endpoint montar
    esse campo ao construir a resposta, não deste modelo."""
    id: int
    card_id: int
    filename: str
    url: str
    mime_type: str
    size_bytes: int
    criado_em: float


class CardAttachment(BaseModel):
    """File attached to a card/subcard (any type). Stored outside the static
    board_uploads/ mount and served only through
    /api/card-attachments/{id}/... (sandbox CSP, see file_serving), so there
    is no `url` field: the client builds it from `id` and `filename`."""
    id: int
    card_id: int
    filename: str
    mime_type: str
    size_bytes: int
    created_at: float


class CardQuestion(BaseModel):
    """A question an agent left on a card (MCP `perguntar_card`) for the user
    to answer in the card modal. `answer` None = not answered yet."""
    id: int
    card_id: int
    question: str
    answer: str | None = None
    asked_by: str  # "agente:{agent_id}"
    created_at: float
    answered_at: float | None = None


class CardOpenQuestions(BaseModel):
    """A card with questions still without an answer (GET /api/cards/open-questions),
    without their text. `since` is when the oldest of them was asked."""
    card_id: int
    parent_id: int | None = None
    titulo: str
    projeto_id: str
    count: int
    last_question_id: int
    since: float


class CardQuestionAnswerRequest(BaseModel):
    """Body of PATCH /api/cards/{card_id}/questions/{question_id}. An empty
    (or blank) answer clears it, putting the question back to pending."""
    answer: str = ""


class CardLastRun(BaseModel):
    """The one automation run the face of a card shows. `status` is free text so a status this version does not know
    never turns the board into a 500; `triage` is "done", "error" or None."""
    id: str
    automation_id: int
    automation_name: str
    status: str
    created_at: float
    started_at: float | None = None
    ended_at: float | None = None
    triage: str | None = None
    attention_at: float | None = None


class Card(BaseModel):
    """Card de board, persistente por projeto — DESACOPLADO de Task (tarefas
    de validação por sessão). `parent_id` NULL = card de topo. `subcards` e
    `subcards_resumo` só vêm populados quando este Card é retornado como card
    de TOPO por GET /api/cards — um subcard dentro do array `subcards` de um
    pai sempre tem `subcards=[]` (a regra de 1 nível garante isso por
    construção)."""
    id: int
    titulo: str
    projeto_id: str
    parent_id: int | None = None
    # Slug de uma coluna de `board_columns` — essa tabela é a fonte da verdade,
    # e o conjunto é DINÂMICO (o usuário cria, renomeia e exclui colunas). Não
    # há lista fixa para enumerar aqui: os quatro slugs históricos
    # (a_fazer/em_andamento/em_revisao/feito) são apenas a semeadura inicial e
    # qualquer um deles pode deixar de existir.
    status: str
    origem: str  # "bruno" | "agente:{agent_id}"
    ultima_atualizacao_por: str
    descricao: str | None = None
    session_key: str | None = None
    criado_em: float
    atualizado_em: float
    deleted_at: float | None = None
    # Free `str` on purpose: this is the RESPONSE model. Validating here would
    # turn an unexpected legacy value into a 500 — validation lives in the
    # REQUEST models (CardCreateRequest/CardUpdateRequest).
    tipo: str | None = None
    prazo: str | None = None
    prioridade: str | None = None
    # Manual ordering inside a board column. READ-ONLY in this contract: it is
    # never accepted on CardCreateRequest/CardUpdateRequest — the backend
    # assigns it (end of the destination column) and, from Phase 3 on, the
    # dedicated /move endpoint rewrites it. NULL on every subcard: subcards are
    # ordered by id inside their parent, they have no board position.
    board_position: float | None = None
    subcards: list["Card"] = []
    subcards_resumo: dict | None = None  # {"total": int, "feitos": int} ou None
    imagens: list[CardImage] = []
    attachments: list[CardAttachment] = []
    questions: list[CardQuestion] = []
    # Only GET /api/cards fills it, for the card itself: None elsewhere means "not read", not "no run".
    last_run: CardLastRun | None = None


# Necessário em Pydantic v2 quando o módulo usa `from __future__ import
# annotations`: a auto-referência `list["Card"]` fica como string não
# resolvida até este rebuild explícito ser chamado — sem ele, a primeira
# validação de um Card levanta PydanticUndefinedAnnotation.
Card.model_rebuild()


class CardCreateRequest(BaseModel):
    """Body de POST /api/cards — criação de card de TOPO por Bruno via UI.
    Não tem parent_id: subcards têm endpoint próprio aninhado para impedir
    criar um subcard fora do contexto visual/lógico do pai.

    `projeto_id` e `cliente_id` são mutuamente complementares: um card
    vinculado a um projeto específico envia `projeto_id`; um card
    "cliente-only" (vinculado só ao cliente-pai, sem projeto específico)
    envia `cliente_id` e omite `projeto_id` — o backend resolve
    `projeto_id = cliente_id` (ver CardStore.create, ramo 3). Exigir pelo
    menos um dos dois é responsabilidade de CardStore.create, que levanta
    ValueError se nenhum vier — não deste modelo."""
    titulo: str
    projeto_id: str | None = None
    cliente_id: str | None = None
    status: str = "a_fazer"
    descricao: str | None = None
    tipo: CardTipo | None = None
    prazo: str | None = None
    prioridade: CardPrioridade | None = None


class SubcardCreateRequest(BaseModel):
    """Body de POST /api/cards/{card_id}/subcards. projeto_id e parent_id
    nunca vêm do body — projeto_id é derivado do pai, parent_id é o
    {card_id} do path."""
    titulo: str
    status: str = "a_fazer"
    descricao: str | None = None
    tipo: CardTipo | None = None
    prioridade: CardPrioridade | None = None


class CardUpdateRequest(BaseModel):
    """Body de PATCH /api/cards/{card_id} — serve tanto card de topo quanto
    subcard, sem distinção."""
    titulo: str | None = None
    descricao: str | None = None
    status: str | None = None
    # "" is the "clear the tipo" sentinel on the UI path (becomes NULL in
    # CardStore.update). The Literal validates for real — an invalid value
    # becomes a 422, which on the PATCH /api/cards/{id} path (does not go
    # through the MCP adapter) is acceptable and pre-existing behavior.
    tipo: Literal["bug", "hotfix", "historia", ""] | None = None
    prazo: str | None = None
    # "" clears it, same sentinel as tipo/prazo.
    prioridade: Literal[
        "muito_baixa", "baixa", "media", "alta", "muito_alta", ""
    ] | None = None
    # Reassigns a TOP-LEVEL card to another client/project (a client-only
    # card sends the client id itself). Subcards follow the parent; sending
    # it for a subcard is a 400. UI path only: the agent hook
    # (HookCardUpdateRequest) deliberately does not expose it.
    projeto_id: str | None = None


class CardMoveRequest(BaseModel):
    """Body de POST /api/cards/{card_id}/move — reposicionamento fino por
    arrasto (task #43, fase 3).

    `after_id`/`before_id` são os VIZINHOS no ponto de soltura: o card que
    ficará logo acima e o que ficará logo abaixo. `after_id` nulo = topo da
    coluna, `before_id` nulo = fim, os dois nulos = coluna vazia.

    Não existe campo de posição numérica: `board_position` é calculado pelo
    backend e NUNCA aceito do cliente (mesma regra que já vale em
    CardCreateRequest/CardUpdateRequest — ver o campo em `Card`). Dois clientes
    mandando posições absolutas calculadas sobre leituras diferentes é
    exatamente o conflito que as âncoras evitam: um id obsoleto é detectável e
    vira 409, um float obsoleto é gravável e corrompe a ordem em silêncio."""
    status: str
    after_id: int | None = None
    before_id: int | None = None


class HookCardCreateRequest(BaseModel):
    """Body de POST /api/hooks/cards/create. `parent_id` é usado pelo agente
    para criar um subcard — diferente do caminho da UI, que usa
    /api/cards/{card_id}/subcards, o agente faz um POST plano (sem nesting
    de URL), então precisa vir no body."""
    claude_session_id: str
    titulo: str
    status: str = "a_fazer"
    descricao: str | None = None
    # No Literal on purpose (AD-2): a 422 here would turn into a "connectivity
    # error" for the agent (mcp_card_adapter._post_json swallows the 422).
    # Validation lives in the handler, returning {"success": False, "error": ...}.
    tipo: str | None = None
    # Same no-Literal rule as `tipo`; validated in the handler.
    prioridade: str | None = None
    parent_id: int | None = None
    # Opcional: sub-projeto alvo do mesmo cliente (validado no backend via
    # resolve_projeto_alvo). Omitido -> projeto da conversa atual. Ignorado
    # quando parent_id vem junto (o projeto do subcard é sempre o do pai).
    projeto_id: str | None = None


class HookCardMoveRequest(BaseModel):
    """Mover um subcard usa exatamente o mesmo contrato de mover um card de
    topo."""
    claude_session_id: str
    card_id: int
    novo_status: str


class HookCardUpdateRequest(BaseModel):
    """Body de POST /api/hooks/cards/update — equivalente de agente do PATCH
    /api/cards/{card_id} (CardUpdateRequest), com card_id no body em vez do
    path (o adapter MCP faz sempre um POST plano) e claude_session_id para o
    backend resolver a session_key. Campos omitidos/None não são alterados,
    mesma semântica de CardStore.update."""
    claude_session_id: str
    card_id: int
    titulo: str | None = None
    descricao: str | None = None
    status: str | None = None
    # No Literal on purpose (AD-2), same reason as HookCardCreateRequest.
    # "" clears the field; validated by hand in the handler.
    tipo: str | None = None
    prioridade: str | None = None


class HookCardDeleteRequest(BaseModel):
    """Body de POST /api/hooks/cards/delete. Soft delete — mesmo contrato
    mínimo de HookCardMoveRequest, só sem o campo de destino."""
    claude_session_id: str
    card_id: int


class HookCardGetRequest(BaseModel):
    """Body de POST /api/hooks/cards/get. Retorna os campos crus do card
    (CardStore.get), sem hidratar subcards/imagens."""
    claude_session_id: str
    card_id: int


class HookCardAttachRequest(BaseModel):
    """Body of POST /api/hooks/cards/attach (MCP tool `anexar_arquivo_card`).
    `caminho` is a file of the session's project: relative to its root, or
    absolute inside it. Same access rules as the file viewer (no escaping the
    project, no `.env`/keys/sqlite)."""
    claude_session_id: str
    card_id: int
    caminho: str


class HookCardAskRequest(BaseModel):
    """Body of POST /api/hooks/cards/questions (MCP tool `perguntar_card`).
    `perguntas` keeps the PT-BR name of the other agent-facing fields
    (`titulo`, `caminho`). Loosely typed on purpose (same AD-2 rule as `tipo`):
    a 422 would reach the agent as a connectivity error, so the handler
    validates it by hand."""
    claude_session_id: str
    card_id: int
    perguntas: Any = None


class HookCardListRequest(BaseModel):
    """Body de POST /api/hooks/cards/list. `projeto_id` omitido -> todos os
    cards de topo do CLIENTE da sessão atual; informado -> só aquele projeto
    (validado como sendo do mesmo cliente via resolve_projeto_alvo). Não
    existe parâmetro cliente_id de propósito: a regra "mesmo cliente" já
    restringe o resultado ao cliente da sessão, um cliente_id explícito seria
    redundante ou uma tentativa de acesso cross-tenant."""
    claude_session_id: str
    projeto_id: str | None = None


class BoardColumn(BaseModel):
    """Uma coluna do board. Escopo GLOBAL (não há coluna por projeto) e
    `slug` IMUTÁVEL: ele é o valor gravado em `cards.status`, então renomear
    uma coluna só troca o `label`. Exatamente uma coluna tem `is_done` — é
    ela que define "concluído" para o resumo de subcards, para o cálculo de
    prazo atrasado e para "limpar concluídos"."""
    slug: str
    label: str
    position: int
    is_done: bool


class BoardColumnCreateRequest(BaseModel):
    """Body de POST /api/board/columns. Só o label: o slug é derivado dele no
    backend (board_columns.slugify_column_label) e a position é sempre o fim
    da ordem."""
    label: str


class BoardColumnUpdateRequest(BaseModel):
    """Body de PATCH /api/board/columns/{slug} — renomeio. Não aceita slug,
    position nem is_done de propósito: cada um tem seu próprio caminho
    (imutável / POST reorder / POST done)."""
    label: str


class BoardColumnReorderRequest(BaseModel):
    """Body de POST /api/board/columns/reorder. `slugs` precisa ser uma
    permutação exata do conjunto atual de colunas — a lista INTEIRA na nova
    ordem, não um par de vizinhos trocados."""
    slugs: list[str]


class LimparConcluidosResult(BaseModel):
    """Resposta tanto do preview (GET) quanto da execução (POST) da limpeza
    de concluídos — mesmo formato, para o frontend reaproveitar o mesmo tipo
    sem duas modelagens paralelas. `imagens_com_falha` só é relevante na
    execução real (preview nunca toca em arquivo)."""
    cards: int
    imagens: int
    imagens_com_falha: int = 0


class AppearanceSettings(BaseModel):
    """Configuração global de aparência da aplicação (Milestone 1 do plano
    Layout v2, 05-TL.md) — linha única persistida por SettingsStore. Resposta
    de GET/PUT /api/settings/appearance."""
    layout_version: str
    theme_mode: str


class AppearanceUpdateRequest(BaseModel):
    """Body de PUT /api/settings/appearance — partial update: campos
    omitidos/None não alteram o valor persistido (ver SettingsStore.update)."""
    layout_version: str | None = None
    theme_mode: str | None = None

    @field_validator("layout_version")
    @classmethod
    def _valid_layout_version(cls, v: str | None) -> str | None:
        if v is not None and v != "v2":
            raise ValueError("layout_version deve ser 'v2'")
        return v

    @field_validator("theme_mode")
    @classmethod
    def _valid_theme_mode(cls, v: str | None) -> str | None:
        if v is not None and v not in ("dark", "light"):
            raise CodedValueError("theme_mode deve ser 'dark' ou 'light'", "theme_mode_invalid")
        return v


class NotificationSettings(BaseModel):
    """Response of GET/PUT /api/settings/notifications — end-of-chat
    notification settings (sound + Web Notification on the open tab).

    `server_utc_offset_minutes` and `quiet_hours_active` are NOT columns:
    both are derived from the server's clock on every read. The offset
    travels in the contract because the quiet-hours window is defined in the
    SERVER's timezone — without it, the frontend opened from a phone in
    another timezone (via Tailscale) would compute the window at the wrong
    time. `quiet_hours_active` is the same decision already resolved on the
    backend (app/quiet_hours.py), useful for the frontend to confirm that
    the JS mirror agrees.

    `notifications_enabled` (card 95) is the master switch of the push
    notifications: off, no push leaves at all (automations included); the
    quiet hours keep their own meaning underneath it."""
    notifications_enabled: bool
    quiet_hours_enabled: bool
    quiet_hours_start: str
    quiet_hours_end: str
    server_utc_offset_minutes: int
    quiet_hours_active: bool


class NotificationSettingsUpdateRequest(BaseModel):
    """Body of PUT /api/settings/notifications — partial update, same
    contract as AppearanceUpdateRequest: an omitted/None field doesn't
    change the persisted value."""
    notifications_enabled: bool | None = None
    quiet_hours_enabled: bool | None = None
    quiet_hours_start: str | None = None
    quiet_hours_end: str | None = None

    @field_validator("quiet_hours_start", "quiet_hours_end")
    @classmethod
    def _valid_time_of_day(cls, v: str | None) -> str | None:
        # Reject right at the edge instead of letting it into the database:
        # an invalid time would be treated as "never quiet" (fail-open of
        # quiet_hours.is_within_quiet_hours), and the user would never
        # discover that the window they configured is worthless.
        from .quiet_hours import parse_time_of_day

        if v is not None and parse_time_of_day(v) is None:
            raise CodedValueError("horário deve estar no formato HH:MM (24h)", "time_of_day_invalid")
        return v


class PushSubscriptionKeys(BaseModel):
    """The `keys` object the browser's PushSubscription hands back. Both
    values are base64url strings produced by the browser — the server never
    interprets them, it only forwards them to pywebpush, so the validation
    here is just "present and not blank"."""
    p256dh: str
    auth: str

    @field_validator("p256dh", "auth")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        if not v.strip():
            raise CodedValueError("chave de subscription não pode ser vazia", "push_key_empty")
        return v


# Hosts the browsers' real push services answer on. An endpoint whose host
# is not one of these is refused at registration, which is what keeps the
# server from being talked into delivering a "push" to an internal address —
# most pointedly the loopback hook listener this same feature binds on
# 127.0.0.1 (HOOK_LOOPBACK_PORT). Blocking by allowlist rather than by
# "is this IP private?" needs no address parsing and fails closed: loopback,
# RFC1918, link-local and metadata addresses are all simply not in the list.
#
# Source: https://github.com/pushpad/known-push-services (whitelist compiled
# from ~200M real web push subscriptions):
#   fcm.googleapis.com                 Chrome, Chromium Edge off Windows,
#                                      Opera, Brave, Samsung, Firefox Android
#   android.googleapis.com             legacy GCM, still emitted by old Chrome
#   updates.push.services.mozilla.com  Firefox desktop
#   notify.windows.com                 Edge on Windows (WNS), which subscribes
#                                      through wns2-<region>.notify.windows.com
#   push.apple.com                     Safari desktop and iOS 16.4+ PWAs,
#                                      today web.push.apple.com
# Mozilla's stage/dev autopush hosts and the long-dead jmt17.google.com are
# deliberately left out: no shipping browser subscribes through them.
#
# ⚠️ Known limitation (accepted): `requests`, under pywebpush, follows HTTP
# redirects by default, so an allowlisted host that answers a delivery with a
# 302 to an internal address would still be followed at SEND time. Validating
# here is therefore partial mitigation — combined with the https-only rule —
# not a complete SSRF fix. Closing it properly means disabling redirects in
# pywebpush's HTTP client, which its public API does not expose.
PUSH_SERVICE_HOSTS = (
    "fcm.googleapis.com",
    "android.googleapis.com",
    "updates.push.services.mozilla.com",
    "notify.windows.com",
    "push.apple.com",
)


# Every host in PUSH_SERVICE_HOSTS — and every real subdomain browsers
# subscribe through, `wns2-bl2p.notify.windows.com` included — is plain ASCII
# letters, digits, dots and hyphens. Anything outside that set is a delimiter
# some other URL parser may read differently than `urlsplit` does; see
# _is_known_push_host for why that divergence is exploitable here.
_ALLOWED_HOST_CHARS = re.compile(r"[a-z0-9.\-]+")


def _is_known_push_host(host: str) -> bool:
    """Exact host or a subdomain of one of the allowed hosts.

    Expects an ALREADY-LOWERCASED host: the charset gate below is
    lowercase-only, so an uppercase host would simply be refused (fail
    closed), never wrongly accepted.

    The charset gate has to run BEFORE the suffix match, because `urlsplit`
    and the HTTP client that later delivers the push do not agree on where a
    hostname ends. `urlsplit("https://127.0.0.1\\.fcm.googleapis.com/x")`
    returns the whole `127.0.0.1\\.fcm.googleapis.com` as one hostname, which
    passes `endswith(".fcm.googleapis.com")` — while urllib3/requests (under
    pywebpush, which performs the actual delivery) treat `\\` as a WHATWG path
    separator and resolve the real host to `127.0.0.1`. Allowlisting on a
    hostname the sender will not agree with is how an "approved" endpoint
    turns into a request to an internal address. Restricting the charset
    closes the SSRF class of delimiter smuggling we found — `\\` — along
    with `@`, `_` and plain spaces. It does NOT close every way to smuggle a
    junk hostname past the suffix check: `urlsplit` strips tabs/CR/LF before
    this gate ever sees the host, so `127.0.0.1\t.fcm.googleapis.com`
    arrives here already as clean-charset `127.0.0.1.fcm.googleapis.com` and
    passes. That is not SSRF (no HTTP client resolves it back to loopback),
    only a junk PRIMARY KEY row that would be retried forever — a known,
    accepted gap, not a silent one.

    The `.` in the suffix check is the other half: a plain substring or
    `endswith(entry)` test would happily accept `fcm.googleapis.com.evil.com`
    (or `evilfcm.googleapis.com`), both of which are hosts the attacker owns.
    """
    if not _ALLOWED_HOST_CHARS.fullmatch(host):
        return False
    return any(
        host == allowed or host.endswith(f".{allowed}")
        for allowed in PUSH_SERVICE_HOSTS
    )


class PushSubscriptionRequest(BaseModel):
    """Body of POST /api/push/subscriptions — the browser's PushSubscription
    serialized as-is (`endpoint` + `keys`), plus the optional user agent used
    only to make the device recognizable in the database.

    Validating the endpoint at the edge matters twice over: it becomes a
    PRIMARY KEY, so a junk row would be re-tried on every single push forever
    with no way for the user to notice — and it is a URL this server later
    makes an outbound request to, so an unchecked host is an SSRF sink.

    Note the deliberate asymmetry with PushSubscriptionDeleteRequest, which
    has no such validation: removing a subscription must keep working for a
    row registered before this rule existed, or for a host later dropped from
    PUSH_SERVICE_HOSTS."""
    endpoint: str
    keys: PushSubscriptionKeys
    user_agent: str | None = None

    @field_validator("endpoint")
    @classmethod
    def _valid_endpoint(cls, v: str) -> str:
        endpoint = v.strip()
        try:
            parts = urlsplit(endpoint)
            host = parts.hostname
        except ValueError:
            # Malformed URL (an unclosed IPv6 bracket, for instance) — must
            # come out as a clean 422, not an exception inside the validator.
            raise CodedValueError("endpoint de push malformado", "push_endpoint_malformed") from None
        # https only: every browser push service is TLS, so accepting http://
        # buys nothing and gives an attacker a cleartext target to point at.
        if parts.scheme != "https":
            raise CodedValueError("endpoint deve ser uma URL https", "push_endpoint_not_https")
        if not host or not _is_known_push_host(host.lower()):
            raise CodedValueError("endpoint não pertence a um serviço de push conhecido", "push_endpoint_unknown")
        return endpoint


class PushSubscriptionDeleteRequest(BaseModel):
    """Body of DELETE /api/push/subscriptions. Only the endpoint is needed —
    it's the primary key."""
    endpoint: str


class VapidPublicKeyResponse(BaseModel):
    """Response of GET /api/push/vapid-public-key.

    `public_key` is the base64url applicationServerKey the browser needs in
    `pushManager.subscribe()`. It is nullable, with `available` alongside it,
    because push degrades instead of failing: on a machine without
    pywebpush/cryptography installed the key was never provisioned, and the
    UI has to be able to say "unavailable on this server" rather than choke
    on a 500."""
    public_key: str | None
    available: bool


def _non_finite_to_none(value: Any) -> Any:
    """JSON bodies may carry `NaN`, `Infinity` or `1e999`. The 422 of FastAPI echoes the rejected input, and a
    non-finite number breaks the serialization of that very answer (500 instead of 422): reject a None instead."""
    return None if isinstance(value, float) and not math.isfinite(value) else value


class BoardSettings(BaseModel):
    """Response of GET/PUT /api/settings/board. 0 = the files of done cards are never erased by themselves."""
    done_files_retention_days: int


class BoardSettingsUpdateRequest(BaseModel):
    """Body of PUT /api/settings/board. Strict: "30", 1.5 and true are refused, not converted."""
    done_files_retention_days: Annotated[StrictInt, Field(ge=0, le=3650), BeforeValidator(_non_finite_to_none)]
    confirm_expired: StrictBool = False


class FileUsage(BaseModel):
    files: int
    bytes: int


class DoneColumnRef(BaseModel):
    slug: str
    label: str


class BoardFilesUsage(BaseModel):
    """Response of GET /api/board/files/usage. `total` is everything on the disk; `deletable` is what a purge with
    this `as_of` erases. Without a done column, `done_column` and `deletable` are null: unknown, not zero."""
    as_of: float
    done_column: DoneColumnRef | None
    total: FileUsage
    deletable: FileUsage | None


class BoardFilesPurgeRequest(BaseModel):
    """`as_of` is the one of the usage shown to the person: nothing that became eligible later is erased."""
    as_of: Annotated[StrictFloat, BeforeValidator(_non_finite_to_none)]


class BoardFilesPurgeResult(BaseModel):
    """`skipped_files` stopped being eligible before their turn. Files missing from the disk appear only in the log."""
    deleted_files: int
    freed_bytes: int
    failed_files: int
    skipped_files: int


class ProjectsRootSettings(BaseModel):
    """Resposta de GET/PUT /api/settings/projects-root. `projects_root_path`
    é o valor cru persistido (None = sem override); `resolved_path` é o
    valor efetivo já com o fallback aplicado (env var PROJECTS_ROOT /
    ~/projetos), pro frontend sempre ter algo pra mostrar mesmo sem
    customização ainda."""
    projects_root_path: str | None
    resolved_path: str


class ProjectsRootUpdateRequest(BaseModel):
    """Body de PUT /api/settings/projects-root."""
    projects_root_path: str


class Attachment(BaseModel):
    """A per-project file attachment. Filesystem is the sole source of
    truth — no table in sessions.db (see attachments.py). Lives under
    `{project_path}/.escritorio/attachments/{id}/{original_name}`."""
    id: str
    original_name: str
    size_bytes: int
    uploaded_at: str  # ISO 8601
    content_type: str | None = None
    path: str  # absolute path on disk


class AttachmentUploadResult(BaseModel):
    """Response of POST /api/projects/{project_id}/attachments. Partial
    success is always reportable: a multi-file batch can have some files
    saved (`attachments`) and others rejected (`errors`) at the same time —
    see attachments.save_attachments."""
    attachments: list[Attachment]
    errors: list[dict]


class PasteRequest(BaseModel):
    """Body of POST /api/sessions/{session_key}/paste. Unlike
    continue_session's fixed message, `text` is written verbatim to the
    active PTY — no trailing \\r/newline is added by the endpoint."""
    text: str


class TaskGlobal(Task):
    """Task de validação com o contexto de projeto/agente embutido — usado
    pela visão global de Tarefas (agrega tasks de todas as sessões,
    agrupadas por projeto), que não tem esse contexto disponível a partir de
    session_key sozinho sem re-resolver o projeto a cada leitura."""
    projeto_id: str
    agent_id: str
    session_display_name: str | None = None


# -- Workspace registry (V3, trilha 1) -----------------------------------------
#
# Response shapes of GET /api/workspaces. Routes live in app/workspaces_api.py.


class WorkspaceFolderOut(BaseModel):
    id: int
    path: str
    is_primary: bool
    position: int
    exists: bool  # os.path.isdir at response time


class WorkspaceProjectOut(BaseModel):
    id: int
    key: str
    name: str
    origin: str  # 'legacy_seed' | 'legacy_adopted' | 'manual'
    archived: bool
    # True for legacy keys: the V2 resolves them by scanning, so the primary
    # folder must keep matching the scan until the cut-over.
    primary_locked: bool
    folders: list[WorkspaceFolderOut]


class WorkspaceOut(BaseModel):
    id: int
    key: str
    name: str
    origin: str
    archived: bool
    projects: list[WorkspaceProjectOut]


class SeedInfo(BaseModel):
    at: float
    root: str
    workspaces: int
    projects: int


class WorkspacesResponse(BaseModel):
    seeded: SeedInfo | None = None
    workspaces: list[WorkspaceOut]


# -- Workspace registry: write routes and folder discovery (V3, trilha 1, F3) --
#
# Request bodies of the PATCH routes forbid unknown fields: `workspace_id` on a
# project PATCH must be a 422 (a project never changes workspace, I2).


# Request-size bounds (S-6). They sit ABOVE the semantic limits enforced by
# folder_validation (name 80, path 1024, 10 folders), which answer 400 with a
# friendly message; these only stop an oversized field from being validated (422).
# They bound validation work and object construction, NOT body parsing: FastAPI
# reads the whole JSON body before Pydantic runs, and there is no global
# body-size limit (pre-existing).
REQUEST_MAX_NAME = 320
REQUEST_MAX_PATH = 4096
REQUEST_MAX_KEY = 512
REQUEST_MAX_FOLDERS = 50


class WorkspaceCreateRequest(BaseModel):
    name: str = Field(max_length=REQUEST_MAX_NAME)
    adopt_legacy_key: str | None = Field(default=None, max_length=REQUEST_MAX_KEY)


class WorkspaceUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, max_length=REQUEST_MAX_NAME)
    archived: bool | None = None


class ProjectFolderIn(BaseModel):
    path: str = Field(max_length=REQUEST_MAX_PATH)
    is_primary: bool = False


class ProjectCreateRequest(BaseModel):
    name: str = Field(max_length=REQUEST_MAX_NAME)
    folders: list[ProjectFolderIn] = Field(max_length=REQUEST_MAX_FOLDERS)


class ProjectUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, max_length=REQUEST_MAX_NAME)
    folders: list[ProjectFolderIn] | None = Field(default=None, max_length=REQUEST_MAX_FOLDERS)
    archived: bool | None = None


class FolderInspectRequest(BaseModel):
    # Bounded: each path costs a realpath() on the server.
    paths: list[Annotated[str, StringConstraints(max_length=REQUEST_MAX_PATH)]] = Field(max_length=50)
    exclude_project_id: int | None = None


class RegistryProjectRef(BaseModel):
    """A registered project that holds (or overlaps) a folder."""
    project_id: int
    project_name: str
    workspace_id: int
    workspace_name: str
    archived: bool = False


class NestedRef(RegistryProjectRef):
    # "inside": the typed folder is inside the registered one;
    # "contains": the typed folder contains the registered one.
    relation: Literal["inside", "contains"]


class FolderWarning(BaseModel):
    # `path` is the folder as typed; None for project-level warnings
    # (`name_in_use`).
    path: str | None = None
    code: str  # 'already_used' | 'nested' | 'name_in_use'
    relation: Literal["inside", "contains"] | None = None
    projects: list[RegistryProjectRef] = []


class WorkspaceResponse(BaseModel):
    workspace: WorkspaceOut


class ProjectMutationResponse(BaseModel):
    project: WorkspaceProjectOut
    adopted_legacy_key: str | None = None
    warnings: list[FolderWarning] = []


class ProjectUpdateResponse(BaseModel):
    project: WorkspaceProjectOut
    warnings: list[FolderWarning] = []


class DiscoverEntry(BaseModel):
    legacy_key: str
    name: str
    path: str
    client_key: str
    used_by: list[RegistryProjectRef]
    adoptable_into_workspace_id: int | None = None


class DiscoverResponse(BaseModel):
    root: str
    scanned_in_ms: int
    entries: list[DiscoverEntry]


class InspectProblem(BaseModel):
    code: str
    message: str
    params: dict[str, int] = {}


class InspectResult(BaseModel):
    input: str
    path: str | None = None
    ok: bool
    problems: list[InspectProblem] = []
    used_by: list[RegistryProjectRef] = []
    in_this_project: bool = False
    nested_in: list[NestedRef] = []
    has_marker: bool = False


class InspectResponse(BaseModel):
    results: list[InspectResult]
