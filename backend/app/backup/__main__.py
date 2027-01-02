"""`python -m app.backup export | import | inspect`: the backup of the app, without the app running.

Never imports `app.main`, which creates folders just by being imported. The password is typed or read from an
environment variable, never given as an argument (the list of processes would show it). Exit codes: 0 done, 1 refused,
2 the disk or the command line.
"""
from __future__ import annotations

import argparse
import getpass
import os
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

from dotenv import load_dotenv

from app.backup.apply import apply_pending_import, close_database
from app.backup.archive import open_archive
from app.backup.errors import BackupError
from app.backup.exporter import MIN_PASSWORD_LENGTH, backup_filename, check_password, export_backup
from app.backup.importer import (
    StagedImport, confirm_import, discard_import, has_existing_data, require_own_folders, stage_import,
)
from app.backup.inventory import COUNTED_TABLES, REQUIRED_TABLES
from app.backup.manifest import check_compat
from app.backup.remap import PathMapping
from app.backup.snapshot import table_names
from app.paths import AppPaths
from app.version import APP_VERSION, SCHEMA_VERSION

OK, REFUSED, IO_ERROR = 0, 1, 2
_COUNT_LABELS = {
    "cards": "cards", "tasks": "tarefas", "workspaces": "clientes", "projects": "projetos", "chats": "chats",
    "automations": "automações", "agents": "agentes",
}
_SECRETS_LABELS = {
    "ok": "abertos com a senha",
    "wrong_password": "NÃO importados: a senha não confere. Reconfigure as variáveis dos agentes",
    "absent": "o backup não tem",
}


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(errors="replace")  # a path the console cannot show must not stop the command
    args = _parser().parse_args(argv)
    # Without arguments, like `app.main`: the same file, so the same database.
    load_dotenv()
    try:
        args.run(args)
    except BackupError as exc:
        _fail(exc.message)
        for problem in (exc.detail or {}).get("mappings", ()):
            target = f" -> {problem['to_prefix']}" if problem["to_prefix"] else " (use --map DE=PARA)"
            _fail(f"  {problem['from_prefix']}{target}: {problem['message']}")
        return IO_ERROR if exc.code == "insufficient_space" else REFUSED
    except (OSError, sqlite3.Error) as exc:
        _fail(f"Falha ao ler ou gravar: {exc}")
        return IO_ERROR
    except (KeyboardInterrupt, EOFError):
        _fail("Cancelado. Nada foi alterado.")
        return REFUSED
    return OK


def _parser() -> argparse.ArgumentParser:
    # `allow_abbrev=False`: `--password x` would otherwise be taken as `--password-env x`.
    parser = argparse.ArgumentParser(prog="python -m app.backup", description="Backup do TaskNexus.", allow_abbrev=False)
    commands = parser.add_subparsers(required=True, metavar="comando")

    export = commands.add_parser("export", help="gera um backup protegido por senha", allow_abbrev=False)
    export.add_argument("--out", type=Path, help="arquivo ou pasta de destino (padrão: a sua pasta de usuário)")
    export.add_argument("--db", type=Path, help="banco a copiar (padrão: o do servidor)")
    _add_password(export)
    export.set_defaults(run=_export)

    import_ = commands.add_parser("import", help="importa um backup", allow_abbrev=False)
    import_.add_argument("file", type=Path)
    import_.add_argument("--data-dir", type=Path, help="pasta de dados de destino (padrão: a do servidor)")
    import_.add_argument(
        "--map", action="append", default=[], metavar="DE=PARA", type=_mapping,
        help="troca uma pasta do backup por uma deste computador; pode repetir",
    )
    import_.add_argument("--yes", action="store_true", help="confirma a substituição dos dados atuais")
    import_.add_argument(
        "--apply-now", action="store_true",
        help="aplica agora, com o servidor parado, em vez de na próxima vez que ele iniciar",
    )
    _add_password(import_)
    import_.set_defaults(run=_import)

    inspect = commands.add_parser("inspect", help="mostra e confere um backup, sem senha", allow_abbrev=False)
    inspect.add_argument("file", type=Path)
    inspect.set_defaults(run=_inspect)
    return parser


def _add_password(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--password-env", metavar="VARIAVEL", help="variável de ambiente que tem a senha")


def _mapping(text: str) -> PathMapping:
    source, separator, target = text.partition("=")
    if not (source and separator and target):
        raise argparse.ArgumentTypeError("use DE=PARA")
    return PathMapping(source, target)


# -- commands --------------------------------------------------------------------------------------------------------


def _export(args: argparse.Namespace) -> None:
    paths = AppPaths.from_env({**os.environ, "SESSIONS_DB": str(args.db)} if args.db else os.environ)
    _say(f"Banco: {paths.db}")
    _say_counts(_read_counts(paths.db))
    out = _output_file(args.out)
    password = _password(args.password_env, new=True)
    manifest = export_backup(paths, password, out)
    _say(f"Backup gerado: {out}")
    if manifest.missing_files:
        _say(f"Aviso: {len(manifest.missing_files)} arquivo(s) de card não existem mais no disco e não entraram.")
    _say("Guarde a senha: sem ela, os tokens dos agentes não podem ser recuperados.")


def _output_file(out: Path | None) -> Path:
    # Never the current folder by default: it is usually the repository.
    target = Path.home() if out is None else out.expanduser()
    if target.is_dir():
        target = target / backup_filename()
    target = target.absolute()
    if target.exists():
        raise BackupError("output_exists", f"O arquivo já existe: {target}")
    return target


def _import(args: argparse.Namespace) -> None:
    paths = _import_paths(args.data_dir)
    _say(f"Banco de destino: {paths.db}")
    require_own_folders(paths)
    if args.apply_now:
        close_database(paths.db)  # before the work, and again when applying
    if has_existing_data(paths.db) and not args.yes:
        raise BackupError(
            "confirm_replace_required", "O destino já tem dados. Repita com --yes para substituir (fica uma cópia deles).",
        )
    with open_archive(args.file) as archive:  # a bad file is refused before the password is asked
        check_compat(archive.manifest, app_version=APP_VERSION, schema_version=SCHEMA_VERSION)
    staged = stage_import(args.file, _password(args.password_env, new=False), paths)
    try:
        _say_staged(staged)
        confirmed = confirm_import(staged.staging_id, args.map, args.yes, paths)
        if args.apply_now:
            applied = apply_pending_import(paths)
            _say(f"Importação aplicada. Os dados anteriores estão em {applied.pre_import_dir}")
        else:
            _say("Importação pronta. Reinicie o servidor (deploy) para aplicar.")
            _say(f"Os dados atuais vão para {confirmed.pre_import_dir}")
    except BaseException:
        _discard(staged.staging_id, paths)
        raise
    for folder in confirmed.discarded_folders:
        _say(f"Pasta repetida no mesmo projeto, descartada: {folder}")


def _discard(staging_id: str, paths: AppPaths) -> None:
    try:
        discard_import(staging_id, paths)
    except BackupError:
        pass  # applying it already removed it, or it was interrupted and the next boot settles it


def _import_paths(data_dir: Path | None) -> AppPaths:
    if data_dir is None:
        return AppPaths.from_env()
    folder = data_dir.expanduser().absolute()
    return AppPaths.from_env({
        **os.environ, "SESSIONS_DB": str(folder / "sessions.db"), "BOARD_UPLOADS_ROOT": str(folder / "board_uploads"),
        "BOARD_ATTACHMENTS_ROOT": str(folder / "board_attachments"),
    })


def _inspect(args: argparse.Namespace) -> None:
    with open_archive(args.file) as archive:
        manifest = archive.manifest
        _say(f"Backup do TaskNexus {manifest.app_version}, feito em {manifest.created_at} ({manifest.source.os})")
        _say_counts(manifest.db.counts)
        _say(f"Arquivos: {len(manifest.files)}; ausentes na origem: {len(manifest.missing_files)}")
        _say(f"Segredos cifrados: {'sim' if manifest.secrets else 'não'}")
        for root in manifest.project_roots:
            _say(f"Projeto {root.project_key}: {root.path}")
        archive.verify()
        _say("Conteúdo conferido com o manifesto.")
        check_compat(manifest, app_version=APP_VERSION, schema_version=SCHEMA_VERSION)
        _say("Pode ser importado por esta versão.")


# -- shared ----------------------------------------------------------------------------------------------------------


def _read_counts(db: Path) -> dict[str, int]:
    """The counts shown before the password. The database comes from the current folder by default, so a command run
    from the wrong one finds an empty file: the message says which file it was."""
    tables: set[str] = set()
    if db.is_file() and db.stat().st_size > 0:
        try:
            with closing(sqlite3.connect(f"{db.as_uri()}?mode=ro", uri=True)) as conn:
                tables = table_names(conn)
                if tables & REQUIRED_TABLES:
                    return {
                        name: conn.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0] if table in tables else 0
                        for name, table in COUNTED_TABLES.items()
                    }
        except sqlite3.OperationalError:
            raise
        except sqlite3.DatabaseError:
            pass  # not a database: the same answer as an empty one
    raise BackupError(
        "database_not_found",
        f"Nenhum banco do TaskNexus em {db}. Rode o comando de dentro da pasta do servidor (cd backend) ou use --db.",
    )


def _password(variable: str | None, *, new: bool) -> str:
    if variable is not None:
        password = os.environ.get(variable)
        if not password:
            raise BackupError("weak_password", f"A variável de ambiente {variable} não tem a senha.")
        if new:
            check_password(password)
        return password
    if not new:
        return getpass.getpass("Senha do backup: ")
    password = getpass.getpass(f"Senha do backup (mínimo {MIN_PASSWORD_LENGTH} caracteres): ")
    check_password(password)
    if getpass.getpass("Repita a senha: ") != password:
        raise BackupError("password_mismatch", "As senhas não são iguais.")
    return password


def _say_staged(staged: StagedImport) -> None:
    _say(f"Backup do TaskNexus {staged.app_version}, feito em {staged.created_at} ({staged.source['os']})")
    _say_counts(staged.counts)
    _say(f"Segredos: {_SECRETS_LABELS[staged.secrets_status]}")
    if staged.agents_to_reconfigure:
        _say(f"Agentes a reconfigurar: {', '.join(agent['name'] for agent in staged.agents_to_reconfigure)}")
    if staged.secrets_status != "ok":
        _say("Notificações: depois de reiniciar o servidor, ative de novo em cada celular ou navegador.")
    if staged.missing_files:
        _say(f"Aviso: {staged.missing_files} arquivo(s) de card já não existiam na origem.")
    if staged.ended_runs:
        _say(f"Execuções de automação que não tinham terminado foram encerradas: {staged.ended_runs}")
    if staged.disabled_automations:
        _say(f"Automações com gatilho foram desligadas: {staged.disabled_automations}. Religue as que quiser usar.")
    if staged.settings:
        _say("Configurações do .env de origem (não aplicadas; copie para o seu .env se quiser):")
        for name, value in staged.settings.items():
            _say(f"  {name}={value}")
    missing = [group for group in staged.path_groups if not group.exists_here]
    if missing:
        _say("Pastas do backup que não existem neste computador (use --map DE=PARA):")
        for group in missing:
            _say(f"  {group.prefix} ({sum(group.items.values())} caminho(s))")


def _say_counts(counts: dict[str, int]) -> None:
    _say(", ".join(f"{label}: {counts[name]}" for name, label in _COUNT_LABELS.items()))


def _say(text: str) -> None:
    print(_printable(text), flush=True)


def _fail(text: str) -> None:
    print(_printable(text), file=sys.stderr, flush=True)


def _printable(text: str) -> str:
    """Names from a backup nobody vouches for must not carry commands to the terminal."""
    return "".join(char if char.isprintable() else "?" for char in text)


if __name__ == "__main__":
    raise SystemExit(main())
