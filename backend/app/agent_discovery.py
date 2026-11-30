"""Agent discovery module for scanning projects and their configurations."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Callable
from app.models import Agent, Project


_EXCLUDED = {
    "node_modules", ".git", "keys", ".DS_Store",
    "__pycache__", ".venv", "dist", "build"
}


def cliente_id_from_projeto_id(projeto_id: str) -> str:
    """Deriva o cliente_id de um projeto_id — sempre o primeiro segmento
    antes da 1ª "/". Cobre os 3 formatos de projeto_id que existem hoje:
    cliente com múltiplos projetos ("cliente_projeto_1/subprojeto_1" ->
    "cliente_projeto_1"), cliente-como-projeto sem subpasta ("podesubir" ->
    "podesubir", já não tem "/" então o próprio id já é o cliente) e projeto
    solto na raiz ("projeto_2" -> "projeto_2", mesmo caso do anterior).
    Função pura, sem I/O — reaproveitada por CardStore.create()
    via card_store, e espelhada no frontend em utils/clientes.js.

    NOTA (design, não bug): derivar o cliente do 1º segmento do path é uma
    CONSTRAINT aceita e confirmada, não uma heurística frágil. A estrutura
    real de PROJECTS_ROOT foi validada em 2026-07-20 (ver CONTEXTO.md, seção
    "Estrutura real de PROJECTS_ROOT"): pastas de 1º nível = cliente,
    subpastas = projeto, com os dois casos degenerados (cliente-como-projeto
    e projeto solto na raiz) cobertos pelos exemplos acima. A regra de
    segurança "mesmo cliente" (resolve_projeto_alvo / hook_cards_create)
    depende dessa premissa de propósito."""
    return projeto_id.split("/")[0]


def resolve_projeto_alvo(
    own_projeto_id: str,
    projeto_id_pedido: str | None,
    projects: list[Project],
    *,
    scope_of: Callable[[str], str] | None = None,
    exists: Callable[[str], bool] | None = None,
) -> str:
    """Resolve o projeto-alvo de uma criação (tarefa/card) feita por um agente
    que pode opcionalmente pedir um projeto diferente do da conversa atual.

    Regra de segurança (05-ARQUITETO.md / BDD): um agente só pode criar em
    outro projeto se for do MESMO cliente. Função pura, sem I/O — recebe a
    lista de `projects` já resolvida (scan_projects) pelo chamador em
    main.py. Vive aqui, ao lado de cliente_id_from_projeto_id, para NÃO
    precisar ser importada pelos adaptadores MCP (stdlib puro, sem acesso a
    app/); a validação roda só no backend FastAPI.

    - projeto_id_pedido vazio/None -> usa o projeto da conversa atual.
    - projeto_id_pedido inexistente -> ValueError.
    - projeto_id_pedido de outro cliente -> ValueError.
    - caso contrário -> retorna projeto_id_pedido.

    `scope_of` e `exists` são opcionais e só existem para o cadastro de
    workspaces (V3): `exists(key)` substitui "o id está em `projects`" e
    `scope_of(key)` substitui o 1º segmento como escopo de comparação. Sem
    eles o comportamento é exatamente o de antes (a V2 não os passa).
    """
    if not projeto_id_pedido:
        return own_projeto_id
    exists_fn = exists or (lambda key: any(p.id == key for p in projects))
    scope_fn = scope_of or cliente_id_from_projeto_id
    if not exists_fn(projeto_id_pedido):
        raise ValueError(f"Projeto '{projeto_id_pedido}' não existe")
    if scope_fn(projeto_id_pedido) != scope_fn(own_projeto_id):
        raise ValueError(f"Projeto '{projeto_id_pedido}' pertence a outro cliente")
    return projeto_id_pedido


def has_project_marker(folder: str | Path) -> bool:
    """True when the folder has a .claude/, .gemini/ or .codex/ subdirectory:
    the eligibility rule `scan_projects` applies to every folder."""
    base = Path(folder)
    return any((base / marker).is_dir() for marker in (".claude", ".gemini", ".codex"))


def _pruned(name: str) -> bool:
    """The folders `scan_projects` never descends into."""
    return name in _EXCLUDED or name.startswith(".")


def _child_dir(parent: str, name: str) -> str | None:
    """The path of `parent/name` when `os.walk(..., followlinks=False)` would visit it from `parent`:
    an entry with exactly that name (case included: the scan's ids carry the on-disk case) that is a
    directory and not a symlink (a junction is followed, like the walk does). None otherwise."""
    try:
        with os.scandir(parent) as entries:
            for entry in entries:
                if entry.name != name:
                    continue
                try:
                    is_dir = entry.is_dir()
                except OSError:
                    is_dir = False
                path = os.path.join(parent, name)
                return path if is_dir and not os.path.islink(path) else None
    except OSError:
        return None
    return None


def _has_eligible_descendant(folder: str) -> bool:
    """True when the scan would find an eligible project below `folder` (same pruning as the scan),
    which is what makes the scan list a folder without a marker of its own. Stops at the first one."""
    for dirpath, dirnames, _ in os.walk(folder):
        dirnames[:] = [d for d in dirnames if not _pruned(d)]
        if dirpath != folder and has_project_marker(dirpath):
            return True
    return False


def find_project(root: str, project_id: str, global_agents: list[Agent] | None = None) -> Project | None:
    """The project `scan_projects(root, global_agents)` would list under `project_id`, or None,
    without walking the whole root: it follows the id's own segments only (a few `scandir` calls
    instead of a walk of every folder under the root, which took 15 to 30 s on a large root).

    Same rules as the scan: no segment may be pruned by it (excluded names, dot folders), every
    segment must name a directory with that exact case that the walk would enter, and the folder
    must be readable. A folder with a marker is eligible and carries `global_agents`; one without
    is listed (with no agents) only when some folder below it is eligible, as the scan's
    "missing parents" are. `sub_projetos` is left empty: it needs the whole tree."""
    segments = project_id.split("/")
    if not project_id or any(not segment or _pruned(segment) for segment in segments):
        return None
    current = root
    for segment in segments:
        current = _child_dir(current, segment)
        if current is None:
            return None
    try:
        with os.scandir(current):
            pass  # the walk does not yield a folder it cannot list
    except OSError:
        return None

    path = str(Path(root).joinpath(*segments))
    project = Project(
        id=project_id,
        nome=segments[-1],
        path=path,
        cliente_id=cliente_id_from_projeto_id(project_id),
    )
    if has_project_marker(current):
        project.elegivel = True
        project.agentes = list(global_agents or [])
        return project
    if _has_eligible_descendant(current):
        return project
    return None


def scan_projects(root: str, global_agents: list[Agent] | None = None) -> list[Project]:
    """
    Scan a directory tree and discover all projects, assigning the global
    agent list to every eligible one.

    A project is eligible (and thus gets `global_agents` attached as its
    `agentes`) when it has a .claude/, .gemini/ or .codex/ subdirectory — no
    more per-project agent configuration via .escritorio/agents.yaml, and no
    more auto-detected synthetic Claude/Gemini agents. The list of agents a user
    can start a chat with is managed exclusively via the Global Agent
    Registry (GlobalAgentStore, "criar agentes" tab) and applied uniformly to
    every eligible project.

    Args:
        root: Root directory path to scan
        global_agents: Agents from the Global Agent Registry, assigned as-is
            to every eligible project.

    Returns:
        List of Project objects sorted by ID
    """
    root_path = Path(root)
    global_agents = global_agents or []
    projects: dict[str, Project] = {}

    for dirpath, dirnames, filenames in os.walk(root_path):
        # Prune excluded dirs in-place (modifica dirnames para evitar descida)
        dirnames[:] = [d for d in dirnames if d not in _EXCLUDED and not d.startswith(".")]

        current = Path(dirpath)
        # Get relative path from root
        rel = current.relative_to(root_path)
        parts = rel.parts

        if len(parts) == 0:
            continue  # é o próprio root, não adiciona

        project_id = str(rel).replace(os.sep, "/")

        # Create project entry
        proj = Project(
            id=project_id,
            nome=current.name,
            path=str(current),
            cliente_id=cliente_id_from_projeto_id(project_id),
        )

        elegivel = has_project_marker(current)
        proj.elegivel = elegivel
        if elegivel:
            proj.agentes = list(global_agents)
            projects[project_id] = proj

    # Ensure all parent projects exist (even if they have no agents) to preserve directory tree hierarchy
    missing_parents = {}
    for pid in list(projects.keys()):
        parts = pid.split("/")
        for i in range(1, len(parts)):
            parent_id = "/".join(parts[:i])
            if parent_id not in projects and parent_id not in missing_parents:
                parent_path = root_path / parent_id
                missing_parents[parent_id] = Project(
                    id=parent_id,
                    nome=parent_path.name,
                    path=str(parent_path),
                    agentes=[],
                    sub_projetos=[],
                    cliente_id=cliente_id_from_projeto_id(parent_id),
                )
    projects.update(missing_parents)

    # Build sub_projetos relationships
    for pid, proj in projects.items():
        # Get parent project ID by removing the last component
        parts = pid.split("/")
        if len(parts) > 1:
            parent_id = "/".join(parts[:-1])
            if parent_id in projects:
                if pid not in projects[parent_id].sub_projetos:
                    projects[parent_id].sub_projetos.append(pid)

    return sorted(projects.values(), key=lambda p: p.id)
