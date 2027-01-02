# The ONLY writer of the `cards` table (ADR-AUT-12). Every write reports what it changed through the change
# funnel below (`add_change_listener`); code that writes `cards` anywhere else bypasses the funnel and no automation
# ever sees that change. `tests/test_card_writes_single_owner.py` enforces it.
from __future__ import annotations

import asyncio
import dataclasses
import inspect
import logging
import time
from typing import Callable, Literal

import aiosqlite

from .api_errors import CodedValueError
from .board_columns import normalize_column_label, slugify_column_label
from .board_positions import compute_insert_position, needs_rebalance
from .card_events import (
    CardChange,
    ChangeListener,
    change_for_create,
    change_for_delete,
    changes_for_update,
)

logger = logging.getLogger(__name__)

# The four columns every pre-existing board had hard-coded. They are seeded
# into `board_columns` on the first initialize() that finds the table empty —
# after that the table is the only source of truth and this tuple is never
# consulted again (re-seeding a board the user has since edited would
# resurrect columns they deleted).
_SEED_COLUMNS = (
    ("a_fazer", "A Fazer", 1, 0),
    ("em_andamento", "Em Andamento", 2, 0),
    ("em_revisao", "Em Revisão", 3, 0),
    ("feito", "Feito", 4, 1),
)


# Shown for a migrated column whose slug is the raw status of a legacy card and
# carries no visible text of its own (a status of "   " or ""). The slug stays
# untouched — rewriting it would re-orphan the cards — but the label has to be
# something the user can read in the header and name in a conversation.
_EMPTY_ORPHAN_LABEL = "(sem nome)"


def _own_copy(change: CardChange) -> CardChange:
    """The same event (same `event_id`) with shallow copies of its rows (the rows hold only scalars)."""
    return dataclasses.replace(
        change,
        before=dict(change.before) if change.before is not None else None,
        after=dict(change.after) if change.after is not None else None,
    )


def _orphan_column_label(status: str) -> str:
    """Label for a column fabricated from a legacy card's raw status."""
    return status.strip() or _EMPTY_ORPHAN_LABEL


class ColumnDeleteError(CodedValueError):
    """Column deletion refused. Carries a machine-readable `reason` alongside
    the message because the frontend shows a DIFFERENT dialog for each of the
    three refusals (it is the done column / it is the last one / it still has
    N cards), and matching on prose would break the moment the wording
    changes. Subclasses ValueError so existing `except ValueError` handlers
    keep catching it."""

    def __init__(self, reason: str, message: str, cards: int = 0):
        super().__init__(message, reason, {"count": cards} if cards else None)
        self.reason = reason
        self.cards = cards


class UnknownColumnError(CodedValueError):
    """The destination column named by a write does not exist in
    `board_columns`.

    A SUBCLASS of ValueError, like ColumnDeleteError, and for the same reason:
    `move_card` already signals "the anchors no longer describe the board" with
    a plain ValueError, which the endpoint answers with 409. This condition is
    a different thing — the request names a column that was never created, or
    was deleted while the user dragged — and it answers 400, matching what the
    other three card endpoints already return for an unknown status. Matching on
    prose to tell the two apart would break on the first rewording, so the
    distinction travels as a type.

    Carries the valid slugs in the message on purpose: for anything that
    receives this error, the enumeration IS the discovery mechanism."""


class DoneColumnMissingError(ValueError):
    """No column of the board carries the done mark. A subclass of ValueError
    because `require_done_slug` always raised one."""


def unknown_column_error(status: str, columns: list[dict]) -> UnknownColumnError | None:
    """The refusal of a `status` that is not one of `columns`, or None when it is. The one place that words it: the
    agents find the valid slugs in this message."""
    slugs = [column["slug"] for column in columns]
    if status in slugs:
        return None
    valid = ", ".join(slugs)
    return UnknownColumnError(
        f"Coluna '{status}' não existe. Colunas válidas: {valid}.",
        "coluna_inexistente",
        {"column": status, "valid": valid},
    )


@dataclasses.dataclass(frozen=True)
class DeletableFile:
    """A card file the retention may erase. The store knows no paths: the caller maps `kind` to a folder."""

    kind: Literal["attachment", "image"]
    file_id: int
    card_id: int
    filename: str


class CardStore:
    """Cards de board (Jira-like), persistentes por projeto — DESACOPLADO de
    Task (tarefas de validação por sessão, ver TaskStore). Mesmo padrão de
    conexão/CREATE TABLE IF NOT EXISTS de TaskStore/ConversationStore:
    conexão própria via aiosqlite.connect(db_path), mesmo arquivo
    sessions.db, métodos retornando dict (não os modelos Pydantic
    diretamente — isso é responsabilidade de quem chama, o endpoint).

    `parent_id` NULL = card de topo; caso contrário, é subcard. Regra de 1
    nível só (subcard nunca pode ser pai de outro subcard) e herança de
    `projeto_id` do pai são validadas aqui, em código — não há FOREIGN KEY
    real no schema (ver seção 1.2 de 05-ARQUITETO.md: nenhuma outra tabela do
    projeto usa FK declarativa, e a validação que importa não seria
    expressável numa FK simples do SQLite de qualquer forma)."""

    def __init__(self, db_path: str = "sessions.db"):
        self.db_path = db_path
        self._conn: aiosqlite.Connection | None = None
        # Guards EVERY method that WRITES on this connection — not just the
        # ones that open an explicit BEGIN. Transaction state in sqlite is per
        # CONNECTION, not per coroutine, so a commit() from any other method
        # lands inside whatever transaction happens to be open and ends it
        # early; the `except -> rollback` that follows then has nothing left to
        # undo. Covering only the BEGIN blocks (as this lock originally did)
        # isolated them from each other and from nothing else, which is how
        # `create()` could commit the middle of `delete_column()`'s
        # count-then-DELETE (bug #3 do QA).
        #
        # Serialising every write costs throughput that a local single-user
        # SQLite file does not have to care about — the writes it serialises
        # would be serialised by the file lock anyway.
        #
        # NOT reentrant: only the outermost writing method may take it, and no
        # method holding it may call another one that takes it. That is why
        # every helper called from inside a locked block (`get`,
        # `list_columns`, `_list_images`, `_existing_slugs`, …) is read-only
        # and lock-free.
        #
        # Known, accepted limit: READS are not covered. A read issued while
        # another coroutine holds an open transaction observes that
        # transaction's uncommitted rows, because it is the same connection.
        # Locking the read paths too would deadlock against the helpers above
        # without a reentrant lock, and the exposure is a momentarily optimistic
        # board that the next poll corrects — not lost or corrupted data.
        self._tx_lock = asyncio.Lock()
        self._listeners: list[ChangeListener] = []

    # -- change funnel (contract C8) -------------------------------------------------------------------------------
    #
    # Each mutator reads the row before and after its write INSIDE `_tx_lock`, and calls `_emit` right after leaving
    # the `async with` block, with no `await` in between: concurrent writes are reported in commit order, after the
    # commit, and never while the lock is held.

    def add_change_listener(self, listener: ChangeListener) -> Callable[[], None]:
        """Register a synchronous listener (it must only enqueue). Returns an idempotent unsubscribe."""
        if inspect.iscoroutinefunction(listener) or inspect.iscoroutinefunction(
            getattr(listener, "__call__", None)
        ):
            raise TypeError("a card change listener must be synchronous; it may only enqueue")
        self._listeners.append(listener)

        def unsubscribe() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return unsubscribe

    def _emit(self, changes: list[CardChange]) -> None:
        """A listener failure is logged (ids only, never card content) and never reaches the mutator. Each listener
        gets its own shallow copy of the rows, so one listener mutating them cannot change what the next one sees."""
        for change in changes:
            for listener in tuple(self._listeners):  # a listener may unsubscribe from inside its callback
                try:
                    listener(_own_copy(change))
                except Exception:  # noqa: BLE001 - a listener bug must not change the write's result
                    logger.exception(
                        "card change listener failed (card_id=%s kind=%s)", change.card_id, change.kind
                    )

    async def initialize(self) -> None:
        self._conn = await aiosqlite.connect(self.db_path)
        # WAL + busy_timeout: ver conversation_store.py — mesmo sessions.db,
        # conexão própria, evita "readonly database" sob escrita concorrente.
        try:
            await self._conn.execute("PRAGMA journal_mode=WAL")
        except aiosqlite.OperationalError:
            pass
        await self._conn.execute("PRAGMA busy_timeout=5000")
        await self._conn.execute(
            """
            CREATE TABLE IF NOT EXISTS cards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                titulo TEXT NOT NULL,
                projeto_id TEXT NOT NULL,
                parent_id INTEGER,
                status TEXT NOT NULL DEFAULT 'a_fazer',
                origem TEXT NOT NULL,
                ultima_atualizacao_por TEXT NOT NULL,
                descricao TEXT,
                session_key TEXT,
                criado_em REAL NOT NULL,
                atualizado_em REAL NOT NULL,
                deleted_at REAL,
                tipo TEXT,
                prazo TEXT,
                board_position REAL,
                prioridade TEXT,
                done_at REAL
            )
            """
        )
        # `tipo` and `prazo` were added after the original table shipped. The
        # CREATE TABLE above already lists them, so a brand-new sessions.db
        # gets them from the start; the ALTER TABLE block below is
        # belt-and-suspenders for a pre-existing sessions.db, where CREATE
        # TABLE IF NOT EXISTS is a no-op that never touches a table that
        # already exists. On a new DB the columns are already present, so the
        # PRAGMA check skips both ALTERs. Same style (PRAGMA table_info + set)
        # as agent_store.py. No DEFAULT, no backfill, no index: nullable
        # columns at the end of the table.
        async with self._conn.execute("PRAGMA table_info(cards)") as cursor:
            card_columns = {row[1] async for row in cursor}
        if "tipo" not in card_columns:
            await self._conn.execute("ALTER TABLE cards ADD COLUMN tipo TEXT")
        if "prazo" not in card_columns:
            await self._conn.execute("ALTER TABLE cards ADD COLUMN prazo TEXT")
        # `board_position` follows the very same pattern one column later. REAL
        # (not INTEGER) from the start: Phase 3 inserts a card BETWEEN two
        # others by averaging their positions, which needs fractions.
        if "board_position" not in card_columns:
            await self._conn.execute(
                "ALTER TABLE cards ADD COLUMN board_position REAL"
            )
        # `prioridade` (muito_baixa..muito_alta, see models.CARD_PRIORIDADES):
        # same nullable, no-backfill pattern as `tipo`/`prazo`.
        if "prioridade" not in card_columns:
            await self._conn.execute(
                "ALTER TABLE cards ADD COLUMN prioridade TEXT"
            )
        # `done_at`: the instant the card entered the done column, NULL outside
        # of it. Kept by the triggers of `_initialize_done_at`, never by the
        # writing methods, and deliberately absent from `_CARD_COLUMNS`: it
        # only serves the file retention.
        if "done_at" not in card_columns:
            await self._conn.execute("ALTER TABLE cards ADD COLUMN done_at REAL")
        await self._conn.execute(
            """
            CREATE TABLE IF NOT EXISTS card_images (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                card_id INTEGER NOT NULL,
                filename TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                criado_em REAL NOT NULL
            )
            """
        )
        await self._conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_cards_projeto ON cards(projeto_id)"
        )
        await self._conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_cards_parent ON cards(parent_id)"
        )
        await self._conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_card_images_card ON card_images(card_id)"
        )
        await self._conn.execute(
            """
            CREATE TABLE IF NOT EXISTS card_attachments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                card_id INTEGER NOT NULL,
                filename TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                created_at REAL NOT NULL
            )
            """
        )
        await self._conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_card_attachments_card ON card_attachments(card_id)"
        )
        # Questions an agent leaves on a card for the user to answer in the
        # card modal (MCP `perguntar_card`); the agent reads the answers back
        # through `ver_card`. `answer` NULL = still waiting for the user.
        await self._conn.execute(
            """
            CREATE TABLE IF NOT EXISTS card_questions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                card_id INTEGER NOT NULL,
                question TEXT NOT NULL,
                answer TEXT,
                asked_by TEXT NOT NULL,
                created_at REAL NOT NULL,
                answered_at REAL
            )
            """
        )
        await self._conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_card_questions_card ON card_questions(card_id)"
        )
        await self._conn.execute(
            """
            CREATE TABLE IF NOT EXISTS board_columns (
                slug TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                position INTEGER NOT NULL,
                is_done INTEGER NOT NULL DEFAULT 0
            )
            """
        )
        # Partial unique index: at most ONE row may carry is_done = 1 (rows
        # with is_done = 0 are not indexed at all, so they never collide). This
        # is what makes "exactly one done column" an invariant of the schema
        # rather than a convention every writer has to remember.
        await self._conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_board_columns_done "
            "ON board_columns(is_done) WHERE is_done = 1"
        )
        await self._conn.commit()

        await self._seed_board_columns()
        await self._backfill_board_position()
        await self._initialize_done_at()

    async def _seed_board_columns(self) -> None:
        """One-shot seeding of `board_columns`, idempotent by the COUNT(*) == 0
        guard: once the table holds any row at all, this is a no-op forever.

        The orphan scan lives INSIDE that guard on purpose. As a standing scan
        it would resurrect, on every boot, a column the user deleted while a
        soft-deleted-then-restored card still referenced it. It only has to run
        once — at the moment the board stops being four hard-coded statuses —
        to make sure no ACTIVE card ends up with a status no column renders.
        Soft-deleted cards are excluded from the scan for the same reason: a
        dirty status on a deleted row would become a permanent column nobody
        asked for."""
        async with self._tx_lock:
            async with self._conn.execute(
                "SELECT COUNT(*) FROM board_columns"
            ) as cursor:
                (existing,) = await cursor.fetchone()
            if existing:
                return

            async with self._conn.execute(
                "SELECT DISTINCT status FROM cards WHERE deleted_at IS NULL"
            ) as cursor:
                active_statuses = [row[0] for row in await cursor.fetchall()]

            seeded_slugs = {slug for slug, _, _, _ in _SEED_COLUMNS}
            orphans = sorted(
                s for s in active_statuses if s and s not in seeded_slugs
            )

            await self._conn.execute("BEGIN")
            try:
                await self._conn.executemany(
                    "INSERT INTO board_columns (slug, label, position, is_done) "
                    "VALUES (?, ?, ?, ?)",
                    _SEED_COLUMNS,
                )
                next_position = len(_SEED_COLUMNS)
                for orphan in orphans:
                    next_position += 1
                    # The SLUG is the raw status, always — anything else would
                    # re-orphan the very cards this column exists to render.
                    # The LABEL goes through _orphan_column_label, because a
                    # status of "   " would otherwise produce a column that is
                    # invisible in the UI and impossible to refer to. is_done =
                    # 0 always: the done column is already `feito`, and the
                    # partial index forbids a second.
                    await self._conn.execute(
                        "INSERT INTO board_columns (slug, label, position, is_done) "
                        "VALUES (?, ?, ?, 0)",
                        (orphan, _orphan_column_label(orphan), next_position),
                    )
            except Exception:
                await self._conn.rollback()
                raise
            else:
                await self._conn.commit()

    async def _backfill_board_position(self) -> None:
        """Give every pre-existing top-level card a position derived from its
        id, preserving exactly the ordering `ORDER BY id ASC` produced before
        this column existed.

        Idempotent through its own WHERE: a row that already has a position
        (including one the user has since dragged to 2.5) is never touched.
        Subcards are excluded — they have no board position, they are ordered
        by id inside their parent."""
        await self._conn.execute(
            "UPDATE cards SET board_position = id * 1.0 "
            "WHERE parent_id IS NULL AND board_position IS NULL"
        )
        await self._conn.commit()

    # Epoch seconds from the clock of SQLite (millisecond resolution): a trigger cannot call time.time().
    _SQL_NOW = "((julianday('now') - 2440587.5) * 86400.0)"

    async def _initialize_done_at(self) -> None:
        """Creates the triggers that keep `cards.done_at` and dates the cards that are already done.

        Triggers, not a line in each writing method: `status` is written by four methods, and one that forgot the
        date would make the retention erase files at the wrong time, with no way back. Editing, reordering or
        answering a question does not change `status`, so it never restarts the count; leaving the done column
        clears the date. `set_done_column` changes which column is the done one without touching any card, so it
        updates the dates itself.

        `CREATE TRIGGER IF NOT EXISTS` never replaces a body: changing one later requires a `DROP TRIGGER` first.

        The two UPDATEs are idempotent. On the first boot with this column they start the count of the cards that
        were already done; on the next ones they only repair rows that contradict the board. Runs after
        `_seed_board_columns`, which defines the done column of a new board."""
        done_slug_sql = "(SELECT slug FROM board_columns WHERE is_done = 1)"
        async with self._tx_lock:
            await self._conn.execute("BEGIN")
            try:
                await self._conn.execute(
                    f"""
                    CREATE TRIGGER IF NOT EXISTS trg_cards_done_at_insert
                    AFTER INSERT ON cards
                    WHEN NEW.status = {done_slug_sql}
                    BEGIN
                        UPDATE cards SET done_at = {self._SQL_NOW} WHERE id = NEW.id;
                    END
                    """
                )
                await self._conn.execute(
                    f"""
                    CREATE TRIGGER IF NOT EXISTS trg_cards_done_at_status
                    AFTER UPDATE OF status ON cards
                    WHEN NEW.status IS NOT OLD.status
                    BEGIN
                        UPDATE cards SET done_at = CASE
                            WHEN NEW.status = {done_slug_sql} THEN {self._SQL_NOW}
                        END
                        WHERE id = NEW.id;
                    END
                    """
                )
                await self._conn.execute(
                    f"UPDATE cards SET done_at = {self._SQL_NOW} "
                    f"WHERE done_at IS NULL AND status = {done_slug_sql}"
                )
                await self._conn.execute(
                    f"UPDATE cards SET done_at = NULL "
                    f"WHERE done_at IS NOT NULL AND status IS NOT {done_slug_sql}"
                )
            except Exception:
                await self._conn.rollback()
                raise
            else:
                await self._conn.commit()

    async def close(self) -> None:
        if self._conn:
            await self._conn.close()
            self._conn = None

    # -- helpers internos --------------------------------------------------

    @staticmethod
    def _row_to_card_dict(row) -> dict:
        return {
            "id": row[0],
            "titulo": row[1],
            "projeto_id": row[2],
            "parent_id": row[3],
            "status": row[4],
            "origem": row[5],
            "ultima_atualizacao_por": row[6],
            "descricao": row[7],
            "session_key": row[8],
            "criado_em": row[9],
            "atualizado_em": row[10],
            "deleted_at": row[11],
            "tipo": row[12],
            "prazo": row[13],
            "board_position": row[14],
            "prioridade": row[15],
        }

    _CARD_COLUMNS = (
        "id, titulo, projeto_id, parent_id, status, origem, "
        "ultima_atualizacao_por, descricao, session_key, criado_em, "
        "atualizado_em, deleted_at, tipo, prazo, board_position, prioridade"
    )

    # Scalar subquery computing "one past the last card of this column".
    # Written as a subquery rather than a SELECT followed by a write because
    # CardStore shares ONE connection: reading the max and then writing it back
    # as two statements is a lost-update race between concurrent creates. The
    # MAX is global (no projeto_id filter) because columns are global — a
    # per-project sequence would make two cards of different projects share a
    # position, which Phase 3's anchor-based move cannot resolve.
    _NEXT_POSITION_SQL = (
        "COALESCE((SELECT MAX(board_position) FROM cards "
        "WHERE status = ? AND parent_id IS NULL) + 1.0, 0.0)"
    )

    @staticmethod
    def _row_to_image_dict(row) -> dict:
        return {
            "id": row[0],
            "card_id": row[1],
            "filename": row[2],
            "mime_type": row[3],
            "size_bytes": row[4],
            "criado_em": row[5],
        }

    _IMAGE_COLUMNS = "id, card_id, filename, mime_type, size_bytes, criado_em"

    async def _list_images(self, card_id: int) -> list[dict]:
        async with self._conn.execute(
            f"SELECT {self._IMAGE_COLUMNS} FROM card_images "
            "WHERE card_id = ? ORDER BY id ASC",
            (card_id,),
        ) as cursor:
            rows = await cursor.fetchall()
        return [self._row_to_image_dict(row) for row in rows]

    # Bound parameters per `IN (...)` query. Below SQLite's historical
    # SQLITE_MAX_VARIABLE_NUMBER of 999, so it works on any build.
    _IN_CHUNK_SIZE = 500

    async def _fetch_grouped(
        self, sql_template: str, ids: list[int], row_to_dict, key_index: int
    ) -> dict[int, list[dict]]:
        """Runs `sql_template` (with an `{ids}` placeholder for the IN list)
        once per chunk of `ids` and groups the rows by the column at
        `key_index`. Every id gets an entry, so callers can index without a
        default. Row order within a group follows the query's ORDER BY."""
        grouped: dict[int, list[dict]] = {card_id: [] for card_id in ids}
        for start in range(0, len(ids), self._IN_CHUNK_SIZE):
            chunk = ids[start:start + self._IN_CHUNK_SIZE]
            placeholders = ", ".join("?" for _ in chunk)
            async with self._conn.execute(
                sql_template.format(ids=placeholders), chunk
            ) as cursor:
                rows = await cursor.fetchall()
            for row in rows:
                grouped[row[key_index]].append(row_to_dict(row))
        return grouped

    async def _attach_card_children(self, cards: list[dict]) -> None:
        """Fills `imagens`, `attachments` and `questions` on every card with
        one query per table for the whole batch (instead of three per card).
        The board poll and `listar_cards` hydrate every card of a client, and
        CardStore shares ONE aiosqlite connection: a per-card loop queued
        hundreds of statements ahead of any write arriving meanwhile, which
        is how an MCP `criar_card` ended up waiting past the adapter timeout
        (card #213)."""
        ids = [card["id"] for card in cards]
        if not ids:
            return
        images = await self._fetch_grouped(
            f"SELECT {self._IMAGE_COLUMNS} FROM card_images "
            "WHERE card_id IN ({ids}) ORDER BY id ASC",
            ids, self._row_to_image_dict, 1,
        )
        attachments = await self._fetch_grouped(
            f"SELECT {self._ATTACHMENT_COLUMNS} FROM card_attachments "
            "WHERE card_id IN ({ids}) ORDER BY id ASC",
            ids, self._row_to_attachment_dict, 1,
        )
        questions = await self._fetch_grouped(
            f"SELECT {self._QUESTION_COLUMNS} FROM card_questions "
            "WHERE card_id IN ({ids}) ORDER BY id ASC",
            ids, self._row_to_question_dict, 1,
        )
        for card in cards:
            card["imagens"] = images[card["id"]]
            card["attachments"] = attachments[card["id"]]
            card["questions"] = questions[card["id"]]

    @staticmethod
    def _row_to_attachment_dict(row) -> dict:
        return {
            "id": row[0],
            "card_id": row[1],
            "filename": row[2],
            "mime_type": row[3],
            "size_bytes": row[4],
            "created_at": row[5],
        }

    _ATTACHMENT_COLUMNS = "id, card_id, filename, mime_type, size_bytes, created_at"

    async def list_attachments(self, card_id: int) -> list[dict]:
        async with self._conn.execute(
            f"SELECT {self._ATTACHMENT_COLUMNS} FROM card_attachments "
            "WHERE card_id = ? ORDER BY id ASC",
            (card_id,),
        ) as cursor:
            rows = await cursor.fetchall()
        return [self._row_to_attachment_dict(row) for row in rows]

    @staticmethod
    def _row_to_question_dict(row) -> dict:
        return {
            "id": row[0],
            "card_id": row[1],
            "question": row[2],
            "answer": row[3],
            "asked_by": row[4],
            "created_at": row[5],
            "answered_at": row[6],
        }

    _QUESTION_COLUMNS = "id, card_id, question, answer, asked_by, created_at, answered_at"

    async def list_questions(self, card_id: int) -> list[dict]:
        async with self._conn.execute(
            f"SELECT {self._QUESTION_COLUMNS} FROM card_questions "
            "WHERE card_id = ? ORDER BY id ASC",
            (card_id,),
        ) as cursor:
            rows = await cursor.fetchall()
        return [self._row_to_question_dict(row) for row in rows]

    async def _list_active_subcards(
        self, parent_ids: list[int]
    ) -> dict[int, list[dict]]:
        """Subcards ativos de cada pai, no "mesmo formato" de um card de topo
        exceto que a recursão para de propósito neste nível: subcards() vem
        sempre vazio e subcards_resumo sempre None, porque a regra de 1
        nível garante que um subcard nunca tem filhos. Batched: one query for
        all parents, plus `_attach_card_children` for all subcards at once."""
        by_parent = await self._fetch_grouped(
            f"SELECT {self._CARD_COLUMNS} FROM cards "
            "WHERE parent_id IN ({ids}) AND deleted_at IS NULL ORDER BY id ASC",
            parent_ids, self._row_to_card_dict, 3,
        )
        all_subcards = [sub for subs in by_parent.values() for sub in subs]
        await self._attach_card_children(all_subcards)
        for sub in all_subcards:
            sub["subcards"] = []
            sub["subcards_resumo"] = None
        return by_parent

    # -- CRUD de cards -------------------------------------------------------

    # Window in which an agent create with the same session, title, project
    # and parent returns the card it already made instead of a new one (card
    # #213): an MCP call that timed out on the client side may still have
    # been applied, and the agent's retry must not duplicate it.
    AGENT_CREATE_DEDUP_WINDOW_SECONDS = 120.0

    async def create(self, titulo: str, *, cause: str | None = None, **kwargs) -> int:
        """Cria um card de topo (parent_id=None) ou um subcard. See
        `_create_card` for the arguments and the projeto_id rules."""
        card_id, _ = await self._create_card(titulo, cause=cause, **kwargs)
        return card_id

    async def create_deduplicated(
        self, titulo: str, *, session_key: str, cause: str | None = None, **kwargs
    ) -> tuple[int, bool]:
        """Same as `create`, but when a live card with the same session_key,
        titulo, projeto_id and parent_id was created within
        AGENT_CREATE_DEDUP_WINDOW_SECONDS, returns `(that_id, True)` without
        inserting (and without a change event). Returns `(new_id, False)`
        otherwise."""
        return await self._create_card(
            titulo,
            session_key=session_key,
            dedup_window=self.AGENT_CREATE_DEDUP_WINDOW_SECONDS,
            cause=cause,
            **kwargs,
        )

    async def _create_card(
        self,
        titulo: str,
        projeto_id: str | None = None,
        status: str = "a_fazer",
        origem: str = "bruno",
        ultima_atualizacao_por: str = "bruno",
        descricao: str | None = None,
        parent_id: int | None = None,
        session_key: str | None = None,
        cliente_id: str | None = None,
        tipo: str | None = None,
        prazo: str | None = None,
        prioridade: str | None = None,
        dedup_window: float | None = None,
        cause: str | None = None,
    ) -> tuple[int, bool]:
        """Cria um card de topo (parent_id=None) ou um subcard.

        Resolução de projeto_id, em ordem (só o ramo 3 é novo):
        1. parent_id presente -> deriva projeto_id do pai, **ignorando**
           projeto_id/cliente_id recebidos do chamador — regra de
           integridade estrutural, não uma convenção esperada de quem chama.
        2. elif projeto_id presente -> usa como está (card vinculado a um
           projeto específico).
        3. elif cliente_id presente (sem projeto_id) -> projeto_id =
           cliente_id — card "cliente-only", vinculado só ao cliente-pai.
           Schema não muda: não existe coluna cliente_id em `cards`,
           `scan_projects` já materializa um Project sintético pro
           cliente-pai mesmo sem agentes próprios, então gravar
           projeto_id=cliente_id já resolve/agrupa corretamente em tudo que
           já existe (resolveProjectName, groupCardsByProject, filtro
           IN (...)).
        4. else -> ValueError (nem projeto nem cliente foram informados).
        """
        if parent_id is not None:
            parent = await self.get(parent_id)
            if parent is None or parent["deleted_at"] is not None:
                raise CodedValueError(
                    f"Card pai {parent_id} não existe ou foi removido",
                    "card_parent_not_found",
                    {"card_id": parent_id},
                )
            if parent["parent_id"] is not None:
                raise CodedValueError(
                    f"Card {parent_id} já é um subcard — não é possível "
                    "criar um subcard sob outro subcard (limite de 1 nível)",
                    "card_parent_is_subcard",
                    {"card_id": parent_id},
                )
            projeto_id = parent["projeto_id"]
        elif projeto_id:
            pass
        elif cliente_id:
            projeto_id = cliente_id
        else:
            raise CodedValueError(
                "É necessário informar projeto_id ou cliente_id para criar um card",
                "card_project_required",
            )

        # `"" -> None` on the way in: the "clear" sentinel only makes sense on
        # update; on create, an empty string is just an absent value. Without
        # this the INSERT would store "" and the database would end up with
        # two representations of "no tipo" (NULL and "") — any future
        # `WHERE tipo IS NULL` would get it wrong.
        tipo = tipo or None
        prazo = prazo or None
        prioridade = prioridade or None

        now = time.time()
        # A top-level card is born at the END of its destination column
        # (MAX + 1.0, or 0.0 when the column is empty); a subcard has no board
        # position at all and keeps NULL. Computed inside the INSERT, so there
        # is no window between reading the max and using it.
        position_sql = "NULL" if parent_id is not None else self._NEXT_POSITION_SQL
        position_params: tuple = () if parent_id is not None else (status,)
        # Under _tx_lock: this commit used to be able to land inside
        # delete_column's open count-then-DELETE transaction and end it early,
        # which is exactly how a card created in the column being deleted got
        # lost (bug #3 do QA).
        async with self._tx_lock:
            # Checked under the same lock as the INSERT: a retry racing the
            # original create must see it, not slip in beside it.
            if dedup_window is not None and session_key:
                async with self._conn.execute(
                    """
                    SELECT id FROM cards
                    WHERE session_key = ? AND titulo = ? AND projeto_id = ?
                      AND parent_id IS ? AND deleted_at IS NULL
                      AND criado_em >= ?
                    ORDER BY id DESC LIMIT 1
                    """,
                    (session_key, titulo, projeto_id, parent_id, now - dedup_window),
                ) as dup_cursor:
                    existing = await dup_cursor.fetchone()
                if existing is not None:
                    return existing[0], True
            cursor = await self._conn.execute(
                f"""
                INSERT INTO cards (
                    titulo, projeto_id, parent_id, status, origem,
                    ultima_atualizacao_por, descricao, session_key,
                    criado_em, atualizado_em, tipo, prazo, prioridade,
                    board_position
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, {position_sql})
                """,
                (
                    titulo,
                    projeto_id,
                    parent_id,
                    status,
                    origem,
                    ultima_atualizacao_por,
                    descricao,
                    session_key,
                    now,
                    now,
                    tipo,
                    prazo,
                    prioridade,
                    *position_params,
                ),
            )
            await self._conn.commit()
            created = await self.get(cursor.lastrowid)
        self._emit([change_for_create(created, cause=cause)])
        return cursor.lastrowid, False

    async def get(self, card_id: int) -> dict | None:
        """Busca um card por id, sem filtrar deleted_at — uso interno (ex:
        validação de pai em create(), ou de existência em update())."""
        async with self._conn.execute(
            f"SELECT {self._CARD_COLUMNS} FROM cards WHERE id = ?",
            (card_id,),
        ) as cursor:
            row = await cursor.fetchone()
        return self._row_to_card_dict(row) if row else None

    async def search_for_picker(self, q: str, limit: int = 20) -> list[dict]:
        """Read-only search for the card picker of the automations: live cards whose title contains `q`, or the one
        whose id is `q` (`132` or `#132`). At most 50, newest first, the title cut at 200 characters; an empty `q`
        lists the most recent ones. Never the whole board."""
        limit = max(1, min(int(limit), 50))
        text = (q or "").strip()
        clauses, params = ["deleted_at IS NULL"], []
        if text:
            number = text[1:] if text.startswith("#") else text
            like = "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            if number.isascii() and number.isdigit() and int(number) <= 2 ** 63 - 1:  # a larger one is no id, and SQLite would raise
                clauses.append("(id = ? OR titulo LIKE ? ESCAPE '\\')")
                params.extend([int(number), like])
            else:
                clauses.append("titulo LIKE ? ESCAPE '\\'")
                params.append(like)
        async with self._conn.execute(
            "SELECT id, substr(titulo, 1, 200), status, projeto_id FROM cards WHERE "
            + " AND ".join(clauses) + " ORDER BY id DESC LIMIT ?",
            (*params, limit),
        ) as cursor:
            rows = await cursor.fetchall()
        return [{"id": row[0], "titulo": row[1], "status": row[2], "projeto_id": row[3]} for row in rows]

    async def list_due_cards(self) -> list[dict]:
        """Read-only list for the time triggers of the automations ("N days before the due date"): the live top-level
        cards that have a due date, with only what the rule reads. The title is there for the preview alone, which
        cuts it short. Malformed due dates come too: the caller counts them apart."""
        async with self._conn.execute(
            "SELECT id, projeto_id, status, prazo, titulo FROM cards "
            "WHERE parent_id IS NULL AND deleted_at IS NULL AND prazo IS NOT NULL AND prazo <> '' ORDER BY id"
        ) as cursor:
            rows = await cursor.fetchall()
        return [
            {"id": row[0], "projeto_id": row[1], "status": row[2], "prazo": row[3], "titulo": row[4]} for row in rows
        ]

    async def list_top_level(
        self, projeto_ids: list[str] | None = None
    ) -> list[dict]:
        """Cards de topo ativos (parent_id IS NULL AND deleted_at IS NULL),
        cada um com subcards/subcards_resumo/imagens embutidos. Filtro
        opcional por lista de projeto_id — None ou lista vazia retorna
        todos os projetos."""
        query = (
            f"SELECT {self._CARD_COLUMNS} FROM cards "
            "WHERE parent_id IS NULL AND deleted_at IS NULL"
        )
        params: list = []
        if projeto_ids:
            placeholders = ",".join("?" * len(projeto_ids))
            query += f" AND projeto_id IN ({placeholders})"
            params.extend(projeto_ids)
        # `id ASC` stays as the tiebreaker: two cards can legitimately share a
        # position (nothing in the schema forbids it), and an unstable order
        # would make the board shuffle on every poll.
        query += " ORDER BY board_position ASC, id ASC"

        async with self._conn.execute(query, params) as cursor:
            rows = await cursor.fetchall()

        return await self._hydrate_top_level_rows(rows)

    async def list_by_cliente(self, cliente_id: str) -> list[dict]:
        """Cards de topo ativos de TODOS os projetos de um cliente — o próprio
        cliente-como-projeto (projeto_id == cliente_id) mais todos os
        sub-projetos (projeto_id começando por "{cliente_id}/"). Mesmo formato
        hidratado de list_top_level (subcards/subcards_resumo/imagens), via o
        mesmo helper, para que os dois caminhos de listagem sejam
        indistinguíveis para quem consome.

        Existe porque listar por cliente não é expressável com list_top_level:
        a lista de sub-projetos não é conhecida pelo CardStore (vem de
        scan_projects, no processo do backend) e um card pode estar num
        projeto cuja pasta já não existe mais.

        Predicado sem wildcard de propósito. O braço de igualdade
        (projeto_id = ?) usa idx_cards_projeto; o braço de prefixo compara
        substr(projeto_id, 1, len) com "{cliente_id}/" literal — sem semântica
        de padrão nenhuma. LIKE está descartado porque "_" é wildcard de 1
        caractere no LIKE e nomes reais de cliente TÊM underscore
        (ex: "cliente_projeto_1", o exemplo canônico da docstring de
        cliente_id_from_projeto_id): LIKE 'cliente_projeto_1/%' casaria também
        com "clienteXprojetoY1/..." — vazamento cross-tenant real. GLOB
        resolveria o "_" mas ainda interpreta "[" como classe de caracteres;
        substr não interpreta nada e compara com collation BINARY
        (case-sensitive), que é o que a regra de isolamento por cliente exige.
        """
        prefix = cliente_id + "/"
        async with self._conn.execute(
            f"""
            SELECT {self._CARD_COLUMNS} FROM cards
            WHERE (projeto_id = ? OR substr(projeto_id, 1, ?) = ?)
              AND parent_id IS NULL AND deleted_at IS NULL
            ORDER BY board_position ASC, id ASC
            """,
            (cliente_id, len(prefix), prefix),
        ) as cursor:
            rows = await cursor.fetchall()

        return await self._hydrate_top_level_rows(rows)

    async def _hydrate_top_level_rows(self, rows) -> list[dict]:
        """Hidratação compartilhada por list_top_level/list_by_cliente: para
        cada linha de card de topo, embute imagens, subcards ativos e o
        subcards_resumo derivado. Extraído para que os dois caminhos de
        listagem retornem provadamente o MESMO formato (o consumidor —
        UI e tool MCP listar_cards — não pode depender de qual dos dois
        rodou)."""
        # Resolved ONCE for the whole batch, not per row: the done column is
        # the same for every card, and a per-row lookup would be one extra
        # SELECT per card on the board's 5s poll.
        #
        # `require_*`, not the nullable getter: with no done column, every
        # `s["status"] == None` is False and EVERY card would quietly report
        # "0 de N concluídos" — a wrong number that looks like a real one.
        # The state is unreachable in practice (the partial unique index plus
        # set_done_column's pre-validation keep exactly one mark alive), so
        # failing loud here costs nothing and makes a broken board obvious
        # instead of subtly wrong.
        done_slug = await self.require_done_slug()
        cards = [self._row_to_card_dict(row) for row in rows]
        await self._attach_card_children(cards)
        subcards_by_parent = await self._list_active_subcards(
            [card["id"] for card in cards]
        )
        result = []
        for card in cards:
            subcards = subcards_by_parent[card["id"]]
            card["subcards"] = subcards
            if subcards:
                feitos = sum(1 for s in subcards if s["status"] == done_slug)
                card["subcards_resumo"] = {"total": len(subcards), "feitos": feitos}
            else:
                card["subcards_resumo"] = None
            result.append(card)
        return result

    async def update(
        self, card_id: int, *, ultima_atualizacao_por: str, cause: str | None = None, **fields
    ) -> dict | None:
        """PATCH genérico — serve card de topo e subcard indistintamente.
        Aceita titulo/descricao/status/tipo/prazo/projeto_id como chaves de
        `fields` (projeto_id: ver o bloco de reatribuição abaixo); só
        as chaves presentes E não-None são aplicadas (chaves ausentes ou None
        são tratadas como "não veio no PATCH", não como "limpar o campo").
        Exception: for `tipo` and `prazo`, the empty string "" IS the "clear"
        sentinel and writes NULL — `titulo=""` is still dropped (titulo never
        had clear semantics and the modal blocks an empty submit).
        `ultima_atualizacao_por` é um argumento nomeado separado (não faz
        parte de `**fields`) porque toda atualização precisa setá-lo,
        diferente dos demais campos que são todos opcionais. Retorna o dict
        atualizado, ou None se o id não existe ou já está soft-deletado.

        The row is read, validated, written and read back under `_tx_lock`, so
        the change event's before/after describe exactly this write."""
        async with self._tx_lock:
            current = await self.get(card_id)
            if current is None or current["deleted_at"] is not None:
                return None
            set_clauses, values, projeto_changing, new_projeto_id = self._update_clauses(
                current, ultima_atualizacao_por, fields
            )
            await self._conn.execute(
                f"UPDATE cards SET {', '.join(set_clauses)} WHERE id = ?",
                [*values, card_id],
            )
            if projeto_changing:
                # Subcards follow the parent. Includes soft-deleted ones so a
                # later restore cannot resurrect them under the old project.
                await self._conn.execute(
                    "UPDATE cards SET projeto_id = ? WHERE parent_id = ?",
                    (new_projeto_id, card_id),
                )
            await self._conn.commit()
            updated = await self.get(card_id)
        self._emit(changes_for_update(current, updated, actor=ultima_atualizacao_por, cause=cause))
        return updated

    def _update_clauses(
        self, current: dict, ultima_atualizacao_por: str, fields: dict
    ) -> tuple[list[str], list, bool, str | None]:
        """SET clauses and bound values of `update` (without the trailing id),
        whether the projeto_id is changing, and the new projeto_id. Raises the
        same ValueErrors `update` always raised. Pure: no I/O, so it is safe
        inside the lock."""
        # Reassigning the card to another client/project. Only a top-level
        # card can move: a subcard's projeto_id is always derived from its
        # parent (see `create`), so moving one on its own would split it from
        # the parent's board. The parent carries its subcards along instead,
        # inside the same transaction in `update`.
        new_projeto_id = fields.get("projeto_id")
        projeto_changing = False
        if new_projeto_id is not None:
            new_projeto_id = new_projeto_id.strip()
            if not new_projeto_id:
                raise CodedValueError("projeto_id não pode ser vazio", "card_project_empty")
            if new_projeto_id != current["projeto_id"]:
                if current["parent_id"] is not None:
                    raise CodedValueError(
                        "Subtarefas seguem o projeto do card pai; mova o card pai.",
                        "subcard_follows_parent",
                    )
                projeto_changing = True

        allowed_columns = (
            "titulo", "descricao", "status", "tipo", "prazo", "prioridade"
        )
        set_clauses = []
        values: list = []
        for column in allowed_columns:
            # The guard tests the RECEIVED value (None => field absent from the
            # PATCH); the "" -> None normalization applies to the BOUND value.
            # Normalizing before the guard would turn "" into None and drop the
            # field itself — "clear" would become a no-op returning 200.
            value = fields.get(column)
            if value is None:
                continue
            if column in ("tipo", "prazo", "prioridade") and value == "":
                value = None
            set_clauses.append(f"{column} = ?")
            values.append(value)

        if projeto_changing:
            set_clauses.append("projeto_id = ?")
            values.append(new_projeto_id)

        # Moving a top-level card to ANOTHER column re-appends it at the end of
        # the destination — the only ordering a plain status change can produce
        # without a drop target. The test is the VALUE, never the presence of
        # the key: CardFormModal re-submits the whole form, so `status` arrives
        # on every save, and "key is present" would fling a card that only had
        # its title edited to the bottom of its own column, silently destroying
        # the manual ordering.
        new_status = fields.get("status")
        status_changing = new_status is not None and new_status != current["status"]
        if status_changing and current["parent_id"] is None:
            set_clauses.append(f"board_position = {self._NEXT_POSITION_SQL}")
            values.append(new_status)

        now = time.time()
        set_clauses.append("atualizado_em = ?")
        values.append(now)
        set_clauses.append("ultima_atualizacao_por = ?")
        values.append(ultima_atualizacao_por)
        return set_clauses, values, projeto_changing, new_projeto_id

    # -- reposicionamento fino (task #43, fase 3) ---------------------------

    async def _require_existing_column(self, status: str) -> None:
        """Raise UnknownColumnError unless `status` is a slug in
        `board_columns`.

        Read-only and lock-free, like every other helper called from inside a
        locked block — it must stay that way, since `_tx_lock` is not
        reentrant.

        The message enumerates the valid slugs, matching what
        `main._validate_card_status` produces for the other card endpoints, so
        the two doors into "that column does not exist" read identically to
        whoever receives them."""
        error = unknown_column_error(status, await self.list_columns())
        if error is not None:
            raise error

    async def _anchor_position(
        self, anchor_id: int | None, status: str, role: str
    ) -> float | None:
        """Resolve a neighbour id to its `board_position`, or None when no
        neighbour was given (the card was dropped at an edge of the column).

        Read-only and lock-free, like every other helper called from inside a
        locked block. Raises ValueError — which the endpoint maps to 409 — for
        an anchor that cannot be a neighbour: the request is well formed, it
        just describes a board that no longer exists (the other tab deleted the
        card, or moved it to another column, since this client last read it).

        A subcard is refused for the same reason a subcard cannot be MOVED:
        it has no board position at all, so there is no gap to land next to."""
        if anchor_id is None:
            return None

        anchor = await self.get(anchor_id)
        if anchor is None or anchor["deleted_at"] is not None:
            raise CodedValueError(
                f"O card {role} ({anchor_id}) não existe mais no board.",
                "card_position_stale",
            )
        if anchor["parent_id"] is not None:
            raise CodedValueError(
                f"O card {role} ({anchor_id}) é um subcard e não tem posição "
                "no board.",
                "card_position_stale",
            )
        if anchor["status"] != status:
            raise CodedValueError(
                f"O card {role} ({anchor_id}) não está mais na coluna "
                f"'{status}'.",
                "card_position_stale",
            )
        # Defensive: a top-level card with a NULL position predates the
        # backfill. Treating it as "no anchor" would silently move the card to
        # an edge the user did not aim at.
        if anchor["board_position"] is None:
            raise CodedValueError(
                f"O card {role} ({anchor_id}) ainda não tem posição no board.",
                "card_position_stale",
            )
        return anchor["board_position"]

    async def _rebalance_column(self, status: str) -> None:
        """Renumber every ACTIVE top-level card of one column as 1.0, 2.0,
        3.0…, preserving the order the board already shows
        (`board_position ASC, id ASC` — the very same ordering
        `list_top_level` reads with, so nothing visibly moves).

        Must be called INSIDE the caller's open transaction: the move that
        triggered it computes its own position on top of these new values, and
        the two have to land or fail together.

        The UPDATE is DELIBERATELY bare — `board_position` and nothing else. A
        rebalance is bookkeeping, not an edit: stamping `atualizado_em`/
        `ultima_atualizacao_por` here would mark every card in the column as
        "just updated by whoever dragged one of them", poisoning audit trails
        and any ordering by date.

        No `projeto_id` filter, on purpose. Positions are GLOBAL per column
        (see `_NEXT_POSITION_SQL`): renumbering only one project's cards would
        interleave them with the other projects' untouched values."""
        async with self._conn.execute(
            "SELECT id FROM cards "
            "WHERE status = ? AND parent_id IS NULL AND deleted_at IS NULL "
            "ORDER BY board_position ASC, id ASC",
            (status,),
        ) as cursor:
            ids = [row[0] async for row in cursor]

        for position, row_id in enumerate(ids, start=1):
            await self._conn.execute(
                "UPDATE cards SET board_position = ? WHERE id = ?",
                (float(position), row_id),
            )

    async def _read_position(self, card_id: int | None) -> float | None:
        """`board_position` of one card, read straight from the row. Used to
        re-read an anchor AFTER a rebalance rewrote it."""
        if card_id is None:
            return None
        async with self._conn.execute(
            "SELECT board_position FROM cards WHERE id = ?", (card_id,)
        ) as cursor:
            row = await cursor.fetchone()
        return row[0] if row else None

    async def move_card(
        self,
        card_id: int,
        *,
        status: str,
        after_id: int | None = None,
        before_id: int | None = None,
        ultima_atualizacao_por: str,
        cause: str | None = None,
    ) -> dict | None:
        """Move a top-level card to `status`, landing it BETWEEN `after_id`
        (the card above) and `before_id` (the card below). Either anchor may be
        None: no `after_id` means the top of the column, no `before_id` the
        bottom, and neither means the column is empty.

        Returns the updated card, or None when `card_id` does not identify a
        movable card (missing / soft-deleted / a subcard) — the same
        None-means-404 contract `update()` already has. Raises:

        - UnknownColumnError (-> 400) when `status` is not a column that
          exists. Validated INSIDE the transaction, see the block below.
        - plain ValueError (-> 409) when the ANCHORS do not describe the board
          as it is now.

        A path of its OWN, deliberately not routed through `update()`. That
        method carries the automatic "a status change re-appends to the end of
        the destination" rule (`_NEXT_POSITION_SQL`); going through it would
        write `max + 1` and then overwrite it with the midpoint — two writes,
        and a moment in between where the card is visibly at the bottom of the
        column it was never dropped at.

        Bypassing `update()` means this method has to do by hand the one thing
        `update()` did for free: stamp `atualizado_em`/`ultima_atualizacao_por`
        on the moved card. It does. Dragging a card IS an edit by a person, and
        this must not become the only write path in the app that leaves no
        trace. (The rebalance it may trigger is the opposite case — see
        `_rebalance_column`.)

        Adjacency is NOT required. The anchors only have to be in the
        destination column, in the right order relative to each other; another
        card may have appeared between them since the client read the list. The
        moved card still lands between the two the user aimed at, which is what
        they asked for.
        """
        # Reads first, inside the lock but BEFORE the explicit BEGIN — the same
        # shape `create_column` uses. Validating after BEGIN would make every
        # early return responsible for closing a transaction it never wrote to
        # (the hand-patched `commit()` in `delete_column`'s not-found branch is
        # what that costs).
        async with self._tx_lock:
            current = await self.get(card_id)
            if current is None or current["deleted_at"] is not None:
                return None
            if current["parent_id"] is not None:
                # A subcard has no board position at all — it is ordered by id
                # inside its parent. 404 rather than 409: this card is not a
                # thing that can be dropped on the board, which is not a
                # conflict that retrying would resolve.
                return None

            # The destination column is revalidated HERE, inside the lock, and
            # not merely trusted from the endpoint's pre-flight check.
            #
            # This closes a real TOCTOU window the QA demonstrated
            # deterministically: another tab can delete the destination column
            # in the gap between the endpoint validating it and this method
            # taking the lock, and `delete_column` does not refuse, because it
            # only protects columns that still HOLD cards — and the column being
            # dragged into is empty precisely because the card has not been
            # dropped yet. The write then succeeded into a column that no longer
            # existed, leaving the card saved but rendered by nothing: invisible
            # on every board, and therefore impossible to drag back out.
            #
            # Same remedy as the two column races closed in phase 1
            # (`delete_column`'s `is_done` guard, `set_done_column`'s existence
            # check): the guard has to read inside the transaction that depends
            # on it. Being logically in the right place and transactionally in
            # the wrong one is the same as not being there.
            #
            # ⚠️ This closes the window for THIS path only. `move_card` is the
            # only caller of `_require_existing_column` today, and the class of
            # race is NOT retired on this board: six other paths still write
            # `cards.status` after validating it in the HANDLER, outside any
            # transaction, through `_validate_card_status` /
            # `_require_valid_card_status` in main.py — create_card,
            # create_subcard, update_card, hook_cards_create, hook_cards_move
            # and hook_cards_update. All six can still land a card in a column
            # deleted in the meantime.
            #
            # Pre-existing debt, deliberately NOT fixed here: closing it means
            # `create()`/`update()` raising UnknownColumnError, which changes
            # the error contract of six handlers that currently catch nothing
            # of the sort — a change with its own blast radius, and nothing to
            # do with dragging a card. Recorded, not resolved.
            await self._require_existing_column(status)

            if after_id == card_id or before_id == card_id:
                raise CodedValueError(
                    "Um card não pode ser posicionado em relação a si mesmo.",
                    "card_position_stale",
                )

            pos_after = await self._anchor_position(after_id, status, "de cima")
            pos_before = await self._anchor_position(before_id, status, "de baixo")
            if (
                pos_after is not None
                and pos_before is not None
                and pos_after >= pos_before
            ):
                raise CodedValueError(
                    "Os cards vizinhos informados não estão mais nessa ordem "
                    "na coluna.",
                    "card_position_stale",
                )

            now = time.time()
            await self._conn.execute("BEGIN")
            try:
                if needs_rebalance(pos_after, pos_before):
                    await self._rebalance_column(status)
                    # RE-READ, never reuse the values resolved above: the
                    # rebalance rewrote the whole column, so the old numbers
                    # belong to a coordinate space that no longer exists and
                    # their midpoint would land the card anywhere.
                    pos_after = await self._read_position(after_id)
                    pos_before = await self._read_position(before_id)

                position = compute_insert_position(pos_after, pos_before)
                # ONE statement for status + position: the two describe a
                # single user action, and a card that has arrived in the new
                # column but not at the new position is a state no reader
                # should ever be able to observe.
                await self._conn.execute(
                    "UPDATE cards SET status = ?, board_position = ?, "
                    "atualizado_em = ?, ultima_atualizacao_por = ? WHERE id = ?",
                    (status, position, now, ultima_atualizacao_por, card_id),
                )
            except Exception:
                await self._conn.rollback()
                raise
            else:
                await self._conn.commit()
            moved = await self.get(card_id)

        # A reorder inside the same column reports nothing (no trigger field changed).
        self._emit(changes_for_update(current, moved, actor=ultima_atualizacao_por, cause=cause))
        return moved

    async def move_if_status(
        self,
        card_id: int,
        *,
        expected_status: str,
        status: str,
        ultima_atualizacao_por: str,
        cause: str | None,
    ) -> Literal["moved", "not_in_column", "gone", "column_gone"]:
        """The "move card" step of an automation (contract C8): move the card
        to `status` only if it is still a live top-level card in
        `expected_status`, decided under `_tx_lock`.

        - "gone": the card does not exist or was deleted;
        - "not_in_column": it is a subcard, or someone moved it meanwhile;
        - "column_gone": the destination column was deleted (C33; the caller
          validates first too, this closes the window in between);
        - "moved": written (appended at the end of the destination, like
          `update`), or already there — then nothing is written.
        """
        async with self._tx_lock:
            current = await self.get(card_id)
            if current is None or current["deleted_at"] is not None:
                return "gone"
            if current["parent_id"] is not None or current["status"] != expected_status:
                return "not_in_column"
            try:
                await self._require_existing_column(status)
            except UnknownColumnError:
                return "column_gone"
            if status == current["status"]:
                return "moved"
            await self._conn.execute(
                f"UPDATE cards SET status = ?, board_position = {self._NEXT_POSITION_SQL}, "
                "atualizado_em = ?, ultima_atualizacao_por = ? WHERE id = ?",
                (status, status, time.time(), ultima_atualizacao_por, card_id),
            )
            await self._conn.commit()
            moved = await self.get(card_id)
        self._emit(changes_for_update(current, moved, actor=ultima_atualizacao_por, cause=cause))
        return "moved"

    # -- colunas do board ---------------------------------------------------
    #
    # Escopo GLOBAL (decisão de produto do Bruno): não há coluna por projeto.
    # O `slug` é IMUTÁVEL — é o valor gravado em `cards.status` — e só o
    # `label` é editável. Todos os métodos que abrem transação explícita aqui
    # tomam `_tx_lock` e NENHUM deles chama outro que também o tome (o lock
    # não é reentrante).

    @staticmethod
    def _row_to_column_dict(row) -> dict:
        return {
            "slug": row[0],
            "label": row[1],
            "position": row[2],
            "is_done": bool(row[3]),
        }

    async def list_columns(self) -> list[dict]:
        """Colunas na ordem do board. `slug ASC` como desempate para que duas
        colunas com a mesma position (possível: nada no schema o impede)
        nunca alternem de lugar entre dois GETs."""
        async with self._conn.execute(
            "SELECT slug, label, position, is_done FROM board_columns "
            "ORDER BY position ASC, slug ASC"
        ) as cursor:
            rows = await cursor.fetchall()
        return [self._row_to_column_dict(row) for row in rows]

    async def get_done_slug(self) -> str | None:
        """Slug da coluna marcada como concluída, ou None se não houver
        nenhuma (o que o índice único parcial torna improvável, mas não
        impossível: um banco só com a tabela criada e sem semeadura)."""
        async with self._conn.execute(
            "SELECT slug FROM board_columns WHERE is_done = 1"
        ) as cursor:
            row = await cursor.fetchone()
        return row[0] if row else None

    async def require_done_slug(self) -> str:
        """`get_done_slug` que falha alto. Usado onde "sem coluna concluída"
        não pode virar um no-op silencioso (limpar concluídos apagaria zero
        cards e devolveria sucesso)."""
        done_slug = await self.get_done_slug()
        if done_slug is None:
            raise DoneColumnMissingError(
                "Nenhuma coluna está marcada como concluída no board"
            )
        return done_slug

    async def _existing_slugs(self) -> set[str]:
        async with self._conn.execute("SELECT slug FROM board_columns") as cursor:
            return {row[0] async for row in cursor}

    async def _label_taken_by_other(self, label: str, except_slug: str | None) -> bool:
        """Duplicidade de label é BLOQUEADA (decisão de produto), comparada de
        forma case-insensitive e com espaços colapsados — feita em Python e não
        com `COLLATE NOCASE` porque NOCASE do SQLite só dobra ASCII: "Revisão"
        e "REVISÃO" passariam como distintas."""
        normalized = normalize_column_label(label)
        async with self._conn.execute(
            "SELECT slug, label FROM board_columns"
        ) as cursor:
            rows = await cursor.fetchall()
        return any(
            row[0] != except_slug and normalize_column_label(row[1]) == normalized
            for row in rows
        )

    async def create_column(self, label: str) -> dict:
        """Cria uma coluna no FIM da ordem. Nunca is_done: a marca de coluna
        concluída é transferida explicitamente por set_done_column."""
        label = (label or "").strip()
        if not label:
            raise CodedValueError("O nome da coluna não pode ser vazio", "column_name_empty")

        # Duplicidade de label, geração de slug e INSERT sob o mesmo lock:
        # separadas, duas criações simultâneas do mesmo nome passam as duas
        # pela checagem, e o slugify de ambas lê o mesmo conjunto `taken` —
        # gerando o MESMO slug, o que faria a segunda estourar IntegrityError
        # de PRIMARY KEY em vez do ValueError legível que a UI espera.
        async with self._tx_lock:
            if await self._label_taken_by_other(label, None):
                raise CodedValueError(
                    f"Já existe uma coluna chamada '{label}'", "column_name_in_use", {"label": label}
                )

            taken = await self._existing_slugs()
            slug = slugify_column_label(label, taken)

            await self._conn.execute("BEGIN")
            try:
                await self._conn.execute(
                    "INSERT INTO board_columns (slug, label, position, is_done) "
                    "SELECT ?, ?, COALESCE(MAX(position), 0) + 1, 0 "
                    "FROM board_columns",
                    (slug, label),
                )
            except Exception:
                await self._conn.rollback()
                raise
            else:
                await self._conn.commit()

            async with self._conn.execute(
                "SELECT slug, label, position, is_done FROM board_columns WHERE slug = ?",
                (slug,),
            ) as cursor:
                row = await cursor.fetchone()
            return self._row_to_column_dict(row)

    async def update_column_label(self, slug: str, label: str) -> dict | None:
        """Renomeia uma coluna. O slug NUNCA muda junto — ele é o valor
        gravado em `cards.status`, e reescrevê-lo obrigaria a um UPDATE em
        massa de cards por uma operação puramente cosmética. Retorna None se
        a coluna não existe."""
        label = (label or "").strip()
        if not label:
            raise CodedValueError("O nome da coluna não pode ser vazio", "column_name_empty")

        # Existência, checagem de duplicidade e UPDATE sob o mesmo lock: fora
        # dele, dois renomeios simultâneos para o mesmo nome passam os dois
        # pela checagem e gravam labels duplicados — que é exatamente o que a
        # decisão de produto proíbe.
        async with self._tx_lock:
            async with self._conn.execute(
                "SELECT slug FROM board_columns WHERE slug = ?", (slug,)
            ) as cursor:
                if await cursor.fetchone() is None:
                    return None

            if await self._label_taken_by_other(label, slug):
                raise CodedValueError(
                    f"Já existe uma coluna chamada '{label}'", "column_name_in_use", {"label": label}
                )

            await self._conn.execute(
                "UPDATE board_columns SET label = ? WHERE slug = ?", (label, slug)
            )
            await self._conn.commit()

            async with self._conn.execute(
                "SELECT slug, label, position, is_done FROM board_columns WHERE slug = ?",
                (slug,),
            ) as cursor:
                row = await cursor.fetchone()
            return self._row_to_column_dict(row)

    async def reorder_columns(self, slugs: list[str]) -> list[dict]:
        """Reescreve a ordem inteira do board. `slugs` precisa ser uma
        PERMUTAÇÃO EXATA do conjunto atual — não um subconjunto, não com
        repetição, não com um slug desconhecido. Aceitar um subconjunto
        deixaria as colunas de fora com a position antiga, intercalando-se de
        volta no meio da nova ordem de um jeito que ninguém pediu."""
        current = {c["slug"] for c in await self.list_columns()}
        if len(slugs) != len(set(slugs)) or set(slugs) != current:
            raise CodedValueError(
                "A nova ordem precisa conter exatamente as colunas existentes, "
                "uma vez cada",
                "column_order_stale",
            )

        async with self._tx_lock:
            await self._conn.execute("BEGIN")
            try:
                for position, slug in enumerate(slugs, start=1):
                    await self._conn.execute(
                        "UPDATE board_columns SET position = ? WHERE slug = ?",
                        (position, slug),
                    )
            except Exception:
                await self._conn.rollback()
                raise
            else:
                await self._conn.commit()

        return await self.list_columns()

    async def set_done_column(self, slug: str) -> list[dict]:
        """Transfere a marca de "coluna concluída" para `slug`. É um RÁDIO, não
        um toggle: exatamente uma coluna sempre a carrega.

        A existência do slug é validada ANTES de limpar a marca antiga, e —
        criticamente — DENTRO do lock, na mesma transação. Sem isso, o UPDATE
        de limpeza tem sucesso, o de marcação não acerta linha nenhuma, e o
        board fica sem coluna concluída.

        Validar fora do lock não resolve nada: a leitura confirma que a coluna
        existe, um delete_column concorrente daquele mesmo slug roda inteiro no
        intervalo, e a transação segue em frente marcando uma linha que já não
        está lá — o board perde a marca do mesmo jeito. Estar logicamente no
        lugar certo e transacionalmente no lugar errado é o mesmo que não
        estar (bug #2 do QA).

        Limpar e marcar na MESMA transação também é obrigatório na outra
        direção: o índice único parcial proíbe duas linhas com is_done = 1, o
        que força a ordem limpar-depois-marcar; se o processo morrer entre as
        duas, um commit intermediário teria deixado zero colunas concluídas.

        Marking the column that already is the done one writes nothing: the
        cards in it would otherwise get a new `done_at` and restart the
        retention of their files. On a real change, the cards of the new column
        (subcards included) start counting now and all the others stop, in the
        same transaction as the mark."""
        async with self._tx_lock:
            # Before the BEGIN, so the early return leaves no open transaction.
            if await self.get_done_slug() == slug:
                return await self.list_columns()

            await self._conn.execute("BEGIN")
            try:
                async with self._conn.execute(
                    "SELECT slug FROM board_columns WHERE slug = ?", (slug,)
                ) as cursor:
                    if await cursor.fetchone() is None:
                        raise CodedValueError(
                            f"Coluna '{slug}' não existe", "board_column_not_found", {"slug": slug}
                        )

                await self._conn.execute(
                    "UPDATE board_columns SET is_done = 0 WHERE is_done = 1"
                )
                await self._conn.execute(
                    "UPDATE board_columns SET is_done = 1 WHERE slug = ?", (slug,)
                )
                await self._conn.execute(
                    f"UPDATE cards SET done_at = CASE WHEN status = ? THEN {self._SQL_NOW} END "
                    "WHERE status = ? OR done_at IS NOT NULL",
                    (slug, slug),
                )
            except Exception:
                await self._conn.rollback()
                raise
            else:
                await self._conn.commit()

        return await self.list_columns()

    # Motivos discrimináveis de recusa de exclusão. O frontend escolhe qual
    # dos três diálogos mostrar a partir deste código, não do texto da
    # mensagem — por isso ele viaja como dado, não só como prosa.
    DELETE_COLUMN_IS_DONE = "coluna_concluida"
    # DEFENSIVE, and unreachable through the API on purpose: the done column
    # can never be deleted, so the last surviving column always carries the
    # mark and DELETE_COLUMN_IS_DONE — checked first — is what refuses. This
    # branch only fires on a board whose done mark was cleared OUTSIDE the API
    # (hand-edited database, restore from a dump predating the partial index).
    # It is the last thing between such a board and zero columns, so it stays.
    # Reachability is pinned from both sides in test_card_store.py:
    # …is_last_is_unreachable_through_the_public_api / …fires_on_a_board_with_no_done_mark.
    DELETE_COLUMN_IS_LAST = "ultima_coluna"
    DELETE_COLUMN_HAS_CARDS = "coluna_com_cards"

    async def delete_column(self, slug: str) -> dict | None:
        """Exclui uma coluna vazia. Retorna None se a coluna não existe;
        levanta ColumnDeleteError (com `reason` + `cards`) nos três casos
        recusados.

        A contagem de cards NÃO filtra `parent_id`: um subcard também tem
        status e também desapareceria do resumo do pai se a coluna sumisse
        debaixo dele. Contagem e DELETE ficam na mesma transação para que um
        card criado no meio do caminho não seja perdido.

        TODAS as guardas — existência, is_done, última coluna, contagem de
        cards — leem DENTRO do lock, na mesma transação do DELETE. Ler o
        `is_done` antes de entrar no lock era o bug #1 do QA: a leitura via
        `is_done = 0`, um set_done_column concorrente movia a marca PARA este
        slug, e o DELETE removia a única coluna concluída do board. O índice
        único parcial garante NO MÁXIMO uma coluna concluída; nada no schema
        garante PELO MENOS uma, então essa garantia tem que vir daqui."""
        async with self._tx_lock:
            await self._conn.execute("BEGIN")
            try:
                async with self._conn.execute(
                    "SELECT slug, is_done FROM board_columns WHERE slug = ?",
                    (slug,),
                ) as cursor:
                    row = await cursor.fetchone()
                if row is None:
                    # Nada foi escrito ainda; o commit fecha a transação vazia.
                    await self._conn.commit()
                    return None
                if row[1]:
                    raise ColumnDeleteError(
                        self.DELETE_COLUMN_IS_DONE,
                        "A coluna concluída não pode ser excluída. Marque outra "
                        "coluna como concluída antes.",
                    )

                async with self._conn.execute(
                    "SELECT COUNT(*) FROM board_columns"
                ) as cursor:
                    (total,) = await cursor.fetchone()
                if total <= 1:
                    raise ColumnDeleteError(
                        self.DELETE_COLUMN_IS_LAST,
                        "O board precisa ter pelo menos uma coluna.",
                    )

                async with self._conn.execute(
                    "SELECT COUNT(*) FROM cards WHERE status = ? AND deleted_at IS NULL",
                    (slug,),
                ) as cursor:
                    (card_count,) = await cursor.fetchone()
                if card_count:
                    raise ColumnDeleteError(
                        self.DELETE_COLUMN_HAS_CARDS,
                        f"A coluna ainda tem {card_count} card(s). Mova-os para "
                        "outra coluna antes de excluí-la.",
                        cards=card_count,
                    )

                await self._conn.execute(
                    "DELETE FROM board_columns WHERE slug = ?", (slug,)
                )
            except Exception:
                await self._conn.rollback()
                raise
            else:
                await self._conn.commit()

        return {"slug": slug}

    async def soft_delete(self, card_id: int, *, cause: str | None = None) -> dict:
        """Marca deleted_at=now. Se o card é de topo (parent_id IS NULL) e
        tem subcards ativos, cascade soft-delete neles também (um subcard
        não tem onde ser renderizado sem o pai visível). Soft-deletar um
        subcard individualmente não afeta o pai nem os irmãos. Retorna
        {"card_id": card_id, "subcards_afetados": N}.

        One `deleted` event, for the card itself and only when it was live;
        the cascaded subcards report nothing (informative event, C8)."""
        now = time.time()

        # The whole cascade under one lock hold: the parent and its subcards
        # have to become invisible together, and the count returned has to
        # describe what was actually written. The row is read under the same
        # hold, so the event's "before" is the row this write replaced.
        async with self._tx_lock:
            current = await self.get(card_id)
            subcards_afetados = 0
            if current is not None and current["parent_id"] is None:
                async with self._conn.execute(
                    "SELECT id FROM cards WHERE parent_id = ? AND deleted_at IS NULL",
                    (card_id,),
                ) as cursor:
                    subcard_rows = await cursor.fetchall()
                subcards_afetados = len(subcard_rows)
                if subcards_afetados:
                    await self._conn.execute(
                        "UPDATE cards SET deleted_at = ? WHERE parent_id = ? AND deleted_at IS NULL",
                        (now, card_id),
                    )

            await self._conn.execute(
                "UPDATE cards SET deleted_at = ? WHERE id = ?",
                (now, card_id),
            )
            await self._conn.commit()
            deleted = await self.get(card_id)
        if current is not None and current["deleted_at"] is None:
            self._emit([change_for_delete(current, deleted, cause=cause)])
        return {"card_id": card_id, "subcards_afetados": subcards_afetados}

    async def count_active_subcards(self, card_id: int) -> int:
        """Leitura pura, sem side-effect — usada pela UI para mostrar "N
        subtarefas" antes de confirmar exclusão, sem reconstruir a árvore
        inteira via list_top_level."""
        async with self._conn.execute(
            "SELECT COUNT(*) FROM cards WHERE parent_id = ? AND deleted_at IS NULL",
            (card_id,),
        ) as cursor:
            row = await cursor.fetchone()
        return row[0]

    # -- imagens --------------------------------------------------------------

    async def add_image(
        self, card_id: int, filename: str, mime_type: str, size_bytes: int
    ) -> int:
        """Insere uma linha de card_images, rejeitando com ValueError se o
        card já tem 5 imagens ativas (limite de negócio). Contagem e INSERT
        sob o mesmo lock: fora dele, dois uploads simultâneos leem 4 cada um e
        gravam a 5ª e a 6ª."""
        async with self._tx_lock:
            async with self._conn.execute(
                "SELECT COUNT(*) FROM card_images WHERE card_id = ?",
                (card_id,),
            ) as cursor:
                row = await cursor.fetchone()
            if row[0] >= 5:
                raise CodedValueError(
                    f"Card {card_id} já atingiu o limite de 5 imagens",
                    "card_image_limit",
                    {"card_id": card_id, "max": 5},
                )

            criado_em = time.time()
            cursor = await self._conn.execute(
                """
                INSERT INTO card_images (card_id, filename, mime_type, size_bytes, criado_em)
                VALUES (?, ?, ?, ?, ?)
                """,
                (card_id, filename, mime_type, size_bytes, criado_em),
            )
            await self._conn.commit()
            return cursor.lastrowid

    async def delete_image(self, card_id: int, image_id: int) -> str | None:
        """Apaga a linha de card_images filtrando por card_id E image_id
        juntos (por segurança — não deixa apagar imagem de outro card).
        Retorna o filename apagado (para o chamador remover o arquivo do
        disco — CardStore nunca toca em filesystem) ou None se não achou."""
        async with self._tx_lock:
            async with self._conn.execute(
                "SELECT filename FROM card_images WHERE card_id = ? AND id = ?",
                (card_id, image_id),
            ) as cursor:
                row = await cursor.fetchone()
            if row is None:
                return None

            await self._conn.execute(
                "DELETE FROM card_images WHERE card_id = ? AND id = ?",
                (card_id, image_id),
            )
            await self._conn.commit()
            return row[0]

    # -- file attachments ---------------------------------------------------
    #
    # Same split as the images above: this store only touches the database.
    # Writing/removing the files on disk is main.py's job.

    MAX_ATTACHMENTS_PER_CARD = 10

    async def add_attachment(
        self, card_id: int, filename: str, mime_type: str
    ) -> dict:
        """Inserts a card_attachments row with size 0 (the caller streams the
        file to disk next, under a folder named after the returned id, and then
        calls `set_attachment_size`). Raises ValueError when the card already
        holds MAX_ATTACHMENTS_PER_CARD attachments; count and INSERT share the
        lock for the same reason as `add_image`."""
        async with self._tx_lock:
            async with self._conn.execute(
                "SELECT COUNT(*) FROM card_attachments WHERE card_id = ?",
                (card_id,),
            ) as cursor:
                row = await cursor.fetchone()
            if row[0] >= self.MAX_ATTACHMENTS_PER_CARD:
                raise CodedValueError(
                    f"Card {card_id} já atingiu o limite de "
                    f"{self.MAX_ATTACHMENTS_PER_CARD} anexos",
                    "card_attachment_limit",
                    {"card_id": card_id, "max": self.MAX_ATTACHMENTS_PER_CARD},
                )
            created_at = time.time()
            cursor = await self._conn.execute(
                """
                INSERT INTO card_attachments (card_id, filename, mime_type, size_bytes, created_at)
                VALUES (?, ?, ?, 0, ?)
                """,
                (card_id, filename, mime_type, created_at),
            )
            await self._conn.commit()
            return {
                "id": cursor.lastrowid,
                "card_id": card_id,
                "filename": filename,
                "mime_type": mime_type,
                "size_bytes": 0,
                "created_at": created_at,
            }

    async def set_attachment_size(self, attachment_id: int, size_bytes: int) -> None:
        async with self._tx_lock:
            await self._conn.execute(
                "UPDATE card_attachments SET size_bytes = ? WHERE id = ?",
                (size_bytes, attachment_id),
            )
            await self._conn.commit()

    async def get_attachment(self, attachment_id: int) -> dict | None:
        async with self._conn.execute(
            f"SELECT {self._ATTACHMENT_COLUMNS} FROM card_attachments WHERE id = ?",
            (attachment_id,),
        ) as cursor:
            row = await cursor.fetchone()
        return self._row_to_attachment_dict(row) if row else None

    async def delete_attachment(self, card_id: int, attachment_id: int) -> bool:
        """Deletes the row matching card_id AND attachment_id together (never
        an attachment of another card). Returns whether a row was deleted."""
        async with self._tx_lock:
            cursor = await self._conn.execute(
                "DELETE FROM card_attachments WHERE card_id = ? AND id = ?",
                (card_id, attachment_id),
            )
            await self._conn.commit()
            return cursor.rowcount > 0

    # -- file retention ------------------------------------------------------
    #
    # Which files of done cards may be erased, and erasing them one by one. `_selecionar_alvo_limpar` is not reused:
    # it also takes the subcards that are not done.

    # An attachment is inserted with size 0 and gets its size after the bytes are written. A row that young may still
    # be receiving them; an older one is a real empty file (or an upload that died).
    UPLOAD_IN_PROGRESS_SECONDS = 3600.0

    # Table and date column of each kind.
    _FILE_TABLES = {"attachment": ("card_attachments", "created_at"), "image": ("card_images", "criado_em")}

    def _deletable_files_sql(self, kind: str) -> str:
        """The ONE rule of what may be erased, shared by the listing and by the recheck of each file. A subcard also
        needs its parent to be live and done, and the count starts at the latest of the dates. COALESCE because
        `MAX(a, NULL)` is NULL in SQLite, which would leave out every top-level card."""
        table, date_column = self._FILE_TABLES[kind]
        return f"""
            SELECT f.id, f.card_id, f.filename
            FROM {table} f
            JOIN cards card ON card.id = f.card_id
            LEFT JOIN cards parent ON parent.id = card.parent_id
            WHERE card.deleted_at IS NULL AND card.status = :done AND card.done_at IS NOT NULL
              AND (
                card.parent_id IS NULL
                OR (parent.deleted_at IS NULL AND parent.status = :done AND parent.done_at IS NOT NULL)
              )
              AND MAX(card.done_at, COALESCE(parent.done_at, card.done_at), f.{date_column}) <= :cutoff
              AND NOT (f.size_bytes = 0 AND f.{date_column} > :upload_floor)
        """

    def _deletable_files_params(self, done_slug: str, cutoff: float, now: float) -> dict:
        return {"done": done_slug, "cutoff": cutoff, "upload_floor": now - self.UPLOAD_IN_PROGRESS_SECONDS}

    async def get_done_column(self) -> dict | None:
        """The done column, or None. Under the lock because `set_done_column` goes through a moment without any,
        visible to the reads of this same connection."""
        async with self._tx_lock:
            columns = await self.list_columns()
        return next((column for column in columns if column["is_done"]), None)

    async def list_file_kinds(self) -> set[str]:
        """The kinds of file that have at least one row, of any card."""
        kinds = set()
        for kind, (table, _) in self._FILE_TABLES.items():
            async with self._conn.execute(f"SELECT EXISTS(SELECT 1 FROM {table})") as cursor:
                (exists,) = await cursor.fetchone()
            if exists:
                kinds.add(kind)
        return kinds

    async def list_deletable_files(self, cutoff: float, now: float) -> list[DeletableFile]:
        """Files whose count started at or before `cutoff`. `now` only tells an upload in progress from an empty file.
        Raises DoneColumnMissingError."""
        files = []
        async with self._tx_lock:
            params = self._deletable_files_params(await self.require_done_slug(), cutoff, now)
            for kind in self._FILE_TABLES:
                async with self._conn.execute(self._deletable_files_sql(kind) + " ORDER BY f.id", params) as cursor:
                    files += [DeletableFile(kind, *row) for row in await cursor.fetchall()]
        return files

    async def delete_file_if_eligible(
        self, file: DeletableFile, cutoff: float, now: float, remove: Callable[[DeletableFile], int | None],
    ) -> tuple[Literal["deleted", "missing", "skipped"], int]:
        """Erases one file and its row, if the rule still holds. Returns the outcome and the bytes freed.

        `remove` erases the file from the disk and returns its size, or None when it was not there. It is synchronous
        and runs under `_tx_lock`, so no write can reopen the card between the recheck and the removal. The disk goes
        first: if it fails, the exception propagates, the row stays and the next attempt finds the file again.

        - "skipped": no longer eligible (reopened, removed by someone else, the done column changed);
        - "missing": the file is not on the disk; the row is kept, because a wrong folder looks exactly like this.

        Neither `atualizado_em` nor the change funnel is touched: erasing files must not fire automations."""
        async with self._tx_lock:
            done_slug = await self.get_done_slug()
            if done_slug is None:
                return "skipped", 0
            async with self._conn.execute(
                self._deletable_files_sql(file.kind) + " AND f.id = :file_id",
                {**self._deletable_files_params(done_slug, cutoff, now), "file_id": file.file_id},
            ) as cursor:
                row = await cursor.fetchone()
            if row is None:
                return "skipped", 0

            freed_bytes = remove(DeletableFile(file.kind, *row))
            if freed_bytes is None:
                return "missing", 0
            # The file is gone: one immediate retry, because a row that stays behind lists a file that never opens.
            try:
                await self._delete_file_row(file)
            except Exception:  # noqa: BLE001 - the second failure propagates
                await self._delete_file_row(file)
            return "deleted", freed_bytes

    async def _delete_file_row(self, file: DeletableFile) -> None:
        """Called under `_tx_lock`. Never leaves the shared connection inside a transaction."""
        table, _ = self._FILE_TABLES[file.kind]
        try:
            await self._conn.execute(f"DELETE FROM {table} WHERE id = ?", (file.file_id,))
            await self._conn.commit()
        except BaseException:
            await self._conn.rollback()
            raise

    # -- questions (agent asks, user answers) --------------------------------

    # Only the questions still without an answer count: a card that went through
    # many rounds must never refuse a new question and look settled.
    MAX_QUESTIONS_PER_CARD = 30

    async def count_open_questions(self, card_id: int) -> int:
        """Questions of this card itself (not of its subcards) without an answer."""
        async with self._conn.execute(
            "SELECT COUNT(*) FROM card_questions WHERE card_id = ? AND answer IS NULL",
            (card_id,),
        ) as cursor:
            (count,) = await cursor.fetchone()
        return count

    async def questions_state(self, card_ids: list[int]) -> dict[int, dict]:
        """Of each card, `{exists, open, answered}`: whether it is still there, the ids of its
        questions without an answer and `{id: answered_at}` of the others. One query, never the
        text of a question. Subcards do not count."""
        states = {card_id: {"exists": False, "open": [], "answered": {}} for card_id in card_ids}
        async with self._conn.execute(
            """
            SELECT cards.id, q.id, q.answer IS NULL, COALESCE(q.answered_at, q.created_at)
            FROM cards LEFT JOIN card_questions AS q ON q.card_id = cards.id
            WHERE cards.id IN ({}) AND cards.deleted_at IS NULL
            ORDER BY q.id
            """.format(",".join("?" * len(states))),
            tuple(states),
        ) as cursor:
            rows = await cursor.fetchall()
        for card_id, question_id, is_open, answered_at in rows:
            state = states[card_id]
            state["exists"] = True
            if question_id is None:
                continue
            if is_open:
                state["open"].append(question_id)
            else:
                state["answered"][question_id] = answered_at
        return states

    async def list_open_questions(self) -> list[dict]:
        """One item per live card (subcards and finished cards included) with a
        question without an answer, the longest waiting first. Never the text of
        a question."""
        async with self._conn.execute(
            """
            SELECT cards.id, cards.parent_id, cards.titulo, cards.projeto_id,
                   COUNT(*), MAX(q.id), MIN(q.created_at) AS since
            FROM card_questions AS q JOIN cards ON cards.id = q.card_id
            WHERE q.answer IS NULL AND cards.deleted_at IS NULL
            GROUP BY cards.id
            ORDER BY since, cards.id
            """
        ) as cursor:
            rows = await cursor.fetchall()
        return [
            {
                "card_id": row[0], "parent_id": row[1], "titulo": row[2], "projeto_id": row[3],
                "count": row[4], "last_question_id": row[5], "since": row[6],
            }
            for row in rows
        ]

    async def add_questions(
        self, card_id: int, questions: list[str], asked_by: str
    ) -> list[dict]:
        """Inserts one row per question (already stripped and non-empty — the
        caller validates) and bumps the card's atualizado_em. Raises ValueError
        when the card would go past MAX_QUESTIONS_PER_CARD; the count and
        the INSERTs share the lock, so two concurrent calls cannot both squeeze
        in."""
        now = time.time()
        async with self._tx_lock:
            still_open = await self.count_open_questions(card_id)
            if still_open + len(questions) > self.MAX_QUESTIONS_PER_CARD:
                raise ValueError(
                    f"O card {card_id} já tem {still_open} pergunta(s) sem resposta; "
                    f"o limite é {self.MAX_QUESTIONS_PER_CARD} sem resposta por card."
                )
            await self._conn.execute("BEGIN")
            try:
                ids = []
                for question in questions:
                    cursor = await self._conn.execute(
                        "INSERT INTO card_questions (card_id, question, asked_by, created_at) "
                        "VALUES (?, ?, ?, ?)",
                        (card_id, question, asked_by, now),
                    )
                    ids.append(cursor.lastrowid)
                await self._conn.execute(
                    "UPDATE cards SET atualizado_em = ? WHERE id = ?", (now, card_id)
                )
            except Exception:
                await self._conn.rollback()
                raise
            else:
                await self._conn.commit()
        return [q for q in await self.list_questions(card_id) if q["id"] in ids]

    async def answer_question(
        self, card_id: int, question_id: int, answer: str
    ) -> dict | None:
        """Sets (or, with an empty/blank answer, clears) the answer of a
        question that belongs to `card_id`. Returns the updated question, or
        None when no such question exists on that card."""
        answer = (answer or "").strip() or None
        now = time.time()
        async with self._tx_lock:
            cursor = await self._conn.execute(
                "UPDATE card_questions SET answer = ?, answered_at = ? "
                "WHERE card_id = ? AND id = ?",
                (answer, now if answer else None, card_id, question_id),
            )
            if cursor.rowcount == 0:
                await self._conn.commit()
                return None
            await self._conn.execute(
                "UPDATE cards SET atualizado_em = ?, ultima_atualizacao_por = 'bruno' "
                "WHERE id = ?",
                (now, card_id),
            )
            await self._conn.commit()
        async with self._conn.execute(
            f"SELECT {self._QUESTION_COLUMNS} FROM card_questions WHERE id = ?",
            (question_id,),
        ) as cursor:
            row = await cursor.fetchone()
        return self._row_to_question_dict(row) if row else None

    async def delete_question(self, card_id: int, question_id: int) -> bool:
        async with self._tx_lock:
            cursor = await self._conn.execute(
                "DELETE FROM card_questions WHERE card_id = ? AND id = ?",
                (card_id, question_id),
            )
            await self._conn.commit()
            return cursor.rowcount > 0

    # -- limpar concluídos ------------------------------------------------

    async def _selecionar_alvo_limpar(
        self, projeto_id: str, done_slug: str
    ) -> tuple[list[int], list[int]]:
        """Passos 1-3 da seção 5.4 do Arquiteto. pais_ids = cards de topo do
        projeto com status='feito' e ativos. subcards_ids = TODOS os
        subcards desses pais, INCLUSIVE os já soft-deletados (proposital:
        se o pai está sumindo de qualquer forma, não há razão para deixar
        uma linha soft-deletada órfã para trás — ver "nota de
        interpretação" da seção 5.4 de 05-ARQUITETO.md). Método privado
        reaproveitado por preview_limpar_concluidos e
        executar_limpar_concluidos para os dois nunca divergirem.

        `done_slug` chega como PARÂMETRO, resolvido em Python pelos dois
        chamadores públicos — nunca como subquery
        `status = (SELECT slug FROM board_columns WHERE is_done = 1)`. Uma
        subquery que não casa com nada devolve NULL, o predicado vira
        silenciosamente "nenhum card", e a limpeza não limpa nada sem avisar.
        Resolver antes permite falhar alto (ver get_done_slug)."""
        async with self._conn.execute(
            """
            SELECT id FROM cards
            WHERE projeto_id = ? AND parent_id IS NULL
              AND status = ? AND deleted_at IS NULL
            """,
            (projeto_id, done_slug),
        ) as cursor:
            pais_rows = await cursor.fetchall()
        pais_ids = [row[0] for row in pais_rows]

        if not pais_ids:
            return [], []

        placeholders = ",".join("?" * len(pais_ids))
        async with self._conn.execute(
            f"SELECT id FROM cards WHERE parent_id IN ({placeholders})",
            pais_ids,
        ) as cursor:
            sub_rows = await cursor.fetchall()
        subcards_ids = [row[0] for row in sub_rows]

        return pais_ids, subcards_ids

    async def preview_limpar_concluidos(self, projeto_id: str) -> dict:
        """Dry-run: recalcula a mesma seleção usada pela execução real, mas
        não escreve nada no banco. Retorna {"cards": N, "imagens": M}."""
        done_slug = await self.require_done_slug()
        pais_ids, subcards_ids = await self._selecionar_alvo_limpar(
            projeto_id, done_slug
        )
        alvo = pais_ids + subcards_ids
        if not alvo:
            return {"cards": 0, "imagens": 0}

        placeholders = ",".join("?" * len(alvo))
        async with self._conn.execute(
            f"SELECT COUNT(*) FROM card_images WHERE card_id IN ({placeholders})",
            alvo,
        ) as cursor:
            row = await cursor.fetchone()
        return {"cards": len(alvo), "imagens": row[0]}

    async def executar_limpar_concluidos(
        self, projeto_id: str, *, cause: str | None = None
    ) -> dict:
        """Recalcula _selecionar_alvo_limpar de novo (não confia num preview
        anterior, que pode ter ficado desatualizado). Roda o DELETE de
        card_images + cards na mesma transação explícita (BEGIN/COMMIT via
        aiosqlite — o padrão idiomático aqui é executar "BEGIN" manualmente
        e usar commit()/rollback() da conexão para fechar a transação,
        já que os SELECTs de leitura acima não abrem transação implícita
        no sqlite3/aiosqlite). CardStore nunca toca em filesystem — só
        retorna os (card_id, filename) que o endpoint (Tarefa 6) deve
        remover do disco, best-effort, fora desta transação."""
        done_slug = await self.require_done_slug()
        pais_ids, subcards_ids = await self._selecionar_alvo_limpar(
            projeto_id, done_slug
        )
        alvo = pais_ids + subcards_ids
        if not alvo:
            return {
                "cards": 0,
                "imagens": 0,
                "filenames_apagados": [],
                "attachment_card_ids": [],
            }

        placeholders = ",".join("?" * len(alvo))
        async with self._conn.execute(
            f"SELECT card_id, filename FROM card_images WHERE card_id IN ({placeholders})",
            alvo,
        ) as cursor:
            image_rows = await cursor.fetchall()
        filenames_apagados = [(row[0], row[1]) for row in image_rows]
        async with self._conn.execute(
            f"SELECT DISTINCT card_id FROM card_attachments WHERE card_id IN ({placeholders})",
            alvo,
        ) as cursor:
            attachment_card_ids = [row[0] for row in await cursor.fetchall()]

        # Under _tx_lock like every other explicit BEGIN on this connection:
        # without it, a commit from a concurrent create()/update() lands in the
        # middle of this transaction and commits half of the deletion.
        async with self._tx_lock:
            # Rows of the top-level cards read before the BEGIN, for their
            # `deleted` events (subcards report nothing, C8).
            deleted_parents = [await self.get(pai_id) for pai_id in pais_ids]
            await self._conn.execute("BEGIN")
            try:
                await self._conn.execute(
                    f"DELETE FROM card_images WHERE card_id IN ({placeholders})",
                    alvo,
                )
                await self._conn.execute(
                    f"DELETE FROM card_attachments WHERE card_id IN ({placeholders})",
                    alvo,
                )
                await self._conn.execute(
                    f"DELETE FROM card_questions WHERE card_id IN ({placeholders})",
                    alvo,
                )
                await self._conn.execute(
                    f"DELETE FROM cards WHERE id IN ({placeholders})",
                    alvo,
                )
            except Exception:
                await self._conn.rollback()
                raise
            else:
                await self._conn.commit()
        self._emit([
            change_for_delete(row, None, cause=cause)
            for row in deleted_parents
            if row is not None
        ])

        return {
            "cards": len(alvo),
            "imagens": len(filenames_apagados),
            "filenames_apagados": filenames_apagados,
            "attachment_card_ids": attachment_card_ids,
        }
