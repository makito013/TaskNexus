"""Testes de integração das rotas da aba Artefatos (Fase A, Parte 7 seções
7.4.3 e 7.7): criação pelo usuário, lista com filtros, edição, remoção,
conteúdo e arquivos crus (via file_serving), candidatos e importação, o hook
`publicar_artefato` e a publicação automática do `abrir_no_visualizador`.

Mesmo padrão de fixture de test_viewer_endpoints.py (reload de app.main com
env vars apontando para um tmp_path isolado)."""
from __future__ import annotations

import json
import os
import sys
import time
import uuid as uuid_mod
from contextlib import ExitStack, contextmanager
from unittest.mock import patch

import pytest

PROJ = "podesubir/site"
SK = PROJ + "::claude"


def _fake_pdf(pages: int) -> bytes:
    body = b"%PDF-1.4\n" + b"2 0 obj << /Type /Pages /Count %d >> endobj\n" % pages
    for index in range(pages):
        body += b"%d 0 obj << /Type /Page /Parent 2 0 R >> endobj\n" % (index + 3)
    return body + b"%%EOF\n"


@pytest.fixture
def projects(tmp_path):
    site = tmp_path / "podesubir" / "site"
    (site / ".claude").mkdir(parents=True)
    (site / "docs").mkdir()
    (site / "README.md").write_text("# Site institucional\n\nPágina da empresa.\n", encoding="utf-8")
    (site / "docs" / "relatorio.html").write_text(
        "<html><head><title>Relatório de testes</title>"
        '<meta name="description" content="58 passaram, 2 falharam.">'
        '<link rel="stylesheet" href="style.css"></head><body><p>x</p></body></html>',
        encoding="utf-8",
    )
    (site / "docs" / "style.css").write_text("body { color: red }", encoding="utf-8")
    (site / "docs" / "manual.pdf").write_bytes(_fake_pdf(3))
    (site / "app.py").write_text("print('oi')\n", encoding="utf-8")
    (site / ".env").write_text("TOKEN=segredo", encoding="utf-8")
    (site / ".env.md").write_text("# segredo", encoding="utf-8")
    # Terceiro nível: podesubir/site/blog é um projeto dentro do site.
    blog = site / "blog"
    (blog / ".claude").mkdir(parents=True)
    (blog / "post.md").write_text("# Post do blog\n\nTexto.\n", encoding="utf-8")
    outro = tmp_path / "outro" / "app"
    (outro / ".claude").mkdir(parents=True)
    (outro / "notas.md").write_text("# Notas\n", encoding="utf-8")
    return tmp_path


@pytest.fixture
def client(tmp_path, projects, monkeypatch):
    monkeypatch.delenv("HOOK_CALLBACK_BASE_URL", raising=False)
    with patch.dict("os.environ", {
        "PROJECTS_ROOT": str(tmp_path),
        "SESSIONS_DB": str(tmp_path / "sessions.db"),
        "BOARD_UPLOADS_ROOT": str(tmp_path / "board_uploads"),
        "CLAUDE_CONFIG_PATH": str(tmp_path / "claude.json"),
        "CLEANUP_DELAY": "0.1",
    }):
        import importlib
        from fastapi.testclient import TestClient
        import app.main as main_mod
        importlib.reload(main_mod)
        from app.main import app
        with TestClient(app) as c:
            yield c


def _create(client, caminho, project_id=PROJ, **body):
    return client.post("/api/artifacts", json={"project_id": project_id, "caminho": caminho, **body})


def _list(client, **params):
    r = client.get("/api/artifacts", params=params)
    assert r.status_code == 200, r.text
    return r.json()["artifacts"]


def _paths(artifacts):
    return sorted(a["project_id"] + ":" + a["path"] for a in artifacts)


# -- POST /api/artifacts ------------------------------------------------------


def test_create_by_user_returns_201_with_the_documented_shape(client):
    r = _create(client, "docs/relatorio.html")
    assert r.status_code == 201
    artifact = r.json()
    assert set(artifact) == {
        "artifact_id", "project_id", "cliente_id", "path", "kind", "title",
        "description", "excerpt", "size", "mtime", "exists", "created_by",
        "agent_label", "created_at", "updated_at",
    }
    assert artifact["artifact_id"].startswith("af_")
    assert artifact["project_id"] == PROJ
    assert artifact["cliente_id"] == "podesubir"
    assert artifact["path"] == "docs/relatorio.html"
    assert artifact["kind"] == "html"
    assert artifact["title"] == "Relatório de testes"
    assert artifact["excerpt"] == "58 passaram, 2 falharam."
    assert artifact["description"] is None
    assert artifact["exists"] is True
    assert artifact["size"] > 0
    assert artifact["created_by"] == "user"
    assert artifact["agent_label"] is None


def test_create_twice_keeps_the_id_and_returns_200(client):
    first = _create(client, "README.md").json()
    r = _create(client, "./README.md", titulo="Leia-me", descricao="Porta de entrada.")
    assert r.status_code == 200
    second = r.json()
    assert second["artifact_id"] == first["artifact_id"]
    assert second["title"] == "Leia-me"
    assert second["description"] == "Porta de entrada."


def test_create_pdf_has_page_count_and_absolute_path_is_stored_relative(client, projects):
    r = _create(client, str(projects / "podesubir" / "site" / "docs" / "manual.pdf"))
    artifact = r.json()
    assert artifact["path"] == "docs/manual.pdf"
    assert artifact["kind"] == "pdf"
    assert artifact["title"] == "manual.pdf"
    assert artifact["excerpt"] == "3 páginas"


@pytest.mark.parametrize("caminho,status,error,code,params", [
    ("app.py", 400, "Artefatos aceitam .md, .html e .pdf", "artifact_kind_unsupported", {}),
    ("docs/style.css", 400, "Artefatos aceitam .md, .html e .pdf", "artifact_kind_unsupported", {}),
    (".env", 400, "Artefatos aceitam .md, .html e .pdf", "artifact_kind_unsupported", {}),
    (".env.md", 403, "Arquivo protegido (segredos não são exibidos)", "file_protected", {}),
    ("../../outro/app/notas.md", 403, "Caminho fora do projeto", "path_outside_project", {}),
    ("nao-existe.md", 404, "Arquivo não encontrado: nao-existe.md", "file_not_found", {"path": "nao-existe.md"}),
    ("", 400, "Informe o caminho do arquivo.", "path_required", {}),
])
def test_create_refusals_are_readable(client, caminho, status, error, code, params):
    r = _create(client, caminho)
    assert r.status_code == status
    assert r.json() == {"success": False, "error": error, "code": code, "params": params}


def test_create_with_unknown_project_or_bad_body(client):
    r = _create(client, "README.md", project_id="nao/existe")
    assert r.status_code == 404
    assert r.json() == {
        "success": False, "error": "Projeto não encontrado: nao/existe",
        "code": "file_project_not_found", "params": {"project_id": "nao/existe"},
    }
    r = client.post("/api/artifacts", json={"caminho": "README.md"})
    assert r.status_code == 400
    assert r.json()["error"] == "Informe o projeto (project_id)."
    r = client.post("/api/artifacts", content=b"isto nao e json",
                    headers={"Content-Type": "application/json"})
    assert r.status_code == 400
    assert r.json() == {
        "success": False, "error": "Corpo da requisição inválido.",
        "code": "request_body_invalid", "params": {},
    }


# -- GET /api/artifacts -------------------------------------------------------


def _seed(client):
    _create(client, "README.md")
    _create(client, "docs/relatorio.html", descricao="Saída do pytest")
    _create(client, "docs/manual.pdf")
    _create(client, "post.md", project_id="podesubir/site/blog")
    _create(client, "notas.md", project_id="outro/app")


def test_list_without_filters_returns_everything(client):
    _seed(client)
    assert len(_list(client)) == 5


def test_list_by_cliente(client):
    _seed(client)
    assert _paths(_list(client, cliente_id="outro")) == ["outro/app:notas.md"]
    assert len(_list(client, cliente_id="podesubir")) == 4


def test_list_by_projeto_includes_the_subtree_of_3_levels(client):
    _seed(client)
    assert _paths(_list(client, projeto_id="podesubir/site")) == [
        "podesubir/site/blog:post.md",
        "podesubir/site:README.md",
        "podesubir/site:docs/manual.pdf",
        "podesubir/site:docs/relatorio.html",
    ]
    assert _paths(_list(client, projeto_id="podesubir/site/blog")) == ["podesubir/site/blog:post.md"]
    # O prefixo leva a barra: "podesubir/si" não é pai de "podesubir/site".
    assert _list(client, projeto_id="podesubir/si") == []


def test_list_by_tipo(client):
    _seed(client)
    assert _paths(_list(client, tipo="pdf")) == ["podesubir/site:docs/manual.pdf"]
    assert len(_list(client, tipo="md")) == 3
    assert len(_list(client, tipo="MARKDOWN")) == 3
    assert len(_list(client, tipo="todos")) == 5
    r = client.get("/api/artifacts", params={"tipo": "docx"})
    assert r.status_code == 400
    assert r.json() == {
        "success": False, "error": "Tipo inválido. Use md, html ou pdf.",
        "code": "artifact_kind_filter_invalid", "params": {},
    }


def test_list_search_in_title_path_and_description_ignoring_accents(client):
    _seed(client)
    assert _paths(_list(client, q="relatorio")) == ["podesubir/site:docs/relatorio.html"]
    assert _paths(_list(client, q="PYTEST")) == ["podesubir/site:docs/relatorio.html"]
    assert _paths(_list(client, q="manual.pdf")) == ["podesubir/site:docs/manual.pdf"]
    assert _list(client, q="nada-disso") == []


def test_list_order_by_name_and_by_recent(client, projects):
    _seed(client)
    by_name = [a["title"] for a in _list(client, ordem="nome")]
    assert by_name == sorted(by_name, key=str.casefold)
    # Alterar o arquivo no disco o leva ao topo de "recentes" (mtime atual).
    readme = projects / "podesubir" / "site" / "README.md"
    future = time.time() + 60
    os.utime(readme, (future, future))
    recent = _list(client)
    assert recent[0]["path"] == "README.md"
    assert recent[0]["mtime"] == pytest.approx(future)
    r = client.get("/api/artifacts", params={"ordem": "tamanho"})
    assert r.status_code == 400


def test_list_reports_exists_false_when_the_file_is_gone(client, projects):
    created = _create(client, "README.md").json()
    (projects / "podesubir" / "site" / "README.md").unlink()
    [artifact] = _list(client, projeto_id=PROJ)
    assert artifact["artifact_id"] == created["artifact_id"]
    assert artifact["exists"] is False
    # Sem o arquivo, ficam os números da última publicação.
    assert artifact["mtime"] == created["mtime"]
    assert client.get(f"/api/artifacts/{created['artifact_id']}").json()["exists"] is False


# -- GET / PATCH / DELETE /api/artifacts/{id} ---------------------------------


def test_get_one_and_unknown_is_404(client):
    created = _create(client, "README.md").json()
    r = client.get(f"/api/artifacts/{created['artifact_id']}")
    assert r.status_code == 200
    assert r.json() == created
    r = client.get("/api/artifacts/af_nao_existe")
    assert r.status_code == 404
    assert r.json() == {
        "success": False, "error": "Artefato não encontrado",
        "code": "artifact_not_found", "params": {},
    }


def test_patch_renames_and_edits_description(client):
    artifact_id = _create(client, "README.md").json()["artifact_id"]
    r = client.patch(f"/api/artifacts/{artifact_id}", json={"titulo": "Leia-me", "descricao": "Entrada"})
    assert r.status_code == 200
    assert r.json()["title"] == "Leia-me"
    assert r.json()["description"] == "Entrada"
    r = client.patch(f"/api/artifacts/{artifact_id}", json={"descricao": None})
    assert r.json()["description"] is None
    assert r.json()["title"] == "Leia-me"
    # Republicar sem título não desfaz o nome dado pelo usuário.
    assert _create(client, "README.md").json()["title"] == "Leia-me"


def test_patch_refusals(client):
    artifact_id = _create(client, "README.md").json()["artifact_id"]
    r = client.patch(f"/api/artifacts/{artifact_id}", json={"titulo": "   "})
    assert r.status_code == 400
    assert r.json() == {
        "success": False, "error": "O título não pode ficar vazio.",
        "code": "artifact_title_required", "params": {},
    }
    r = client.patch("/api/artifacts/af_nao_existe", json={"titulo": "x"})
    assert r.status_code == 404


def test_delete_removes_from_the_list_but_not_the_file(client, projects):
    artifact_id = _create(client, "README.md").json()["artifact_id"]
    r = client.delete(f"/api/artifacts/{artifact_id}")
    assert r.status_code == 200
    assert r.json() == {"status": "removed"}
    assert (projects / "podesubir" / "site" / "README.md").is_file()
    assert _list(client) == []
    assert client.delete(f"/api/artifacts/{artifact_id}").status_code == 404


# -- content e f/ -------------------------------------------------------------


def test_content_of_markdown(client):
    artifact_id = _create(client, "README.md").json()["artifact_id"]
    r = client.get(f"/api/artifacts/{artifact_id}/content")
    assert r.status_code == 200
    body = r.json()
    assert body["artifact_id"] == artifact_id
    assert body["path"] == "README.md"
    assert body["kind"] == "markdown"
    assert body["is_text"] is True
    assert body["text"].startswith("# Site institucional")


def test_content_of_deleted_file_and_unknown_artifact_are_404(client, projects):
    artifact_id = _create(client, "README.md").json()["artifact_id"]
    (projects / "podesubir" / "site" / "README.md").unlink()
    r = client.get(f"/api/artifacts/{artifact_id}/content")
    assert r.status_code == 404
    assert r.json() == {
        "detail": "Arquivo não encontrado: README.md", "code": "file_not_found", "params": {"path": "README.md"},
    }
    r = client.get("/api/artifacts/af_nao_existe/content")
    assert r.status_code == 404
    assert r.json() == {"detail": "Artefato não encontrado", "code": "artifact_not_found", "params": {}}


def test_f_serves_html_and_neighbors_with_the_viewer_headers(client):
    artifact_id = _create(client, "docs/relatorio.html").json()["artifact_id"]
    r = client.get(f"/api/artifacts/{artifact_id}/f/docs/relatorio.html")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/html")
    assert "sandbox" in r.headers["content-security-policy"]
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["cache-control"] == "no-store"
    css = client.get(f"/api/artifacts/{artifact_id}/f/docs/style.css")
    assert css.status_code == 200
    assert css.headers["content-type"].startswith("text/css")


def test_f_pdf_download_and_refusals(client):
    artifact_id = _create(client, "docs/manual.pdf").json()["artifact_id"]
    r = client.get(f"/api/artifacts/{artifact_id}/f/docs/manual.pdf", params={"download": 1})
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    assert "content-security-policy" not in r.headers
    assert r.headers["content-disposition"].startswith('attachment; filename="manual.pdf"')
    assert client.get(f"/api/artifacts/{artifact_id}/f/.env").status_code == 403
    assert client.get(f"/api/artifacts/{artifact_id}/f/..%2F..%2F..%2Foutro/app/notas.md").status_code in (403, 404)
    assert client.get("/api/artifacts/af_nao_existe/f/README.md").status_code == 404


# -- Candidatos e importação --------------------------------------------------


def _candidates(client, project_id=PROJ):
    r = client.get(f"/api/projects/{project_id}/artifact-candidates")
    assert r.status_code == 200, r.text
    return r.json()


def test_candidates_list_md_html_pdf_and_skip_ignored_folders(client, projects):
    site = projects / "podesubir" / "site"
    for folder in ("node_modules/pkg", ".git", ".venv-win/lib", "dist", "build", ".escritorio", "__pycache__"):
        (site / folder).mkdir(parents=True, exist_ok=True)
        (site / folder / "lixo.md").write_text("# lixo", encoding="utf-8")
    (site / "docs" / "antigo.htm").write_text("<title>Antigo</title>", encoding="utf-8")
    (site / "docs" / "id_rsa.md").write_text("chave", encoding="utf-8")
    body = _candidates(client)
    assert body["truncated"] is False
    paths = [c["path"] for c in body["candidates"]]
    # Sem pastas ignoradas, sem denylist (.env.md, id_rsa*), sem o projeto
    # filho (blog/post.md é candidato de podesubir/site/blog), sem .py/.css.
    assert sorted(paths) == ["README.md", "docs/antigo.htm", "docs/manual.pdf", "docs/relatorio.html"]
    kinds = {c["path"]: c["kind"] for c in body["candidates"]}
    assert all(set(c) == {"path", "kind", "size", "mtime"} for c in body["candidates"])
    assert kinds["README.md"] == "markdown"
    assert kinds["docs/antigo.htm"] == "html"
    assert kinds["docs/manual.pdf"] == "pdf"
    assert [c["path"] for c in _candidates(client, "podesubir/site/blog")["candidates"]] == ["post.md"]


def test_candidates_skip_already_published(client):
    _create(client, "README.md")
    paths = [c["path"] for c in _candidates(client)["candidates"]]
    assert "README.md" not in paths
    assert "docs/relatorio.html" in paths


def test_candidates_are_cut_at_300(client, projects):
    many = projects / "podesubir" / "site" / "muitos"
    many.mkdir()
    for index in range(305):
        (many / "n{0:03d}.md".format(index)).write_text("x", encoding="utf-8")
    body = _candidates(client)
    assert body["truncated"] is True
    assert len(body["candidates"]) == 300


def _touch(path, mtime):
    """Create a small file and force its mtime (no sleeping in tests)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("x", encoding="utf-8")
    os.utime(path, (mtime, mtime))


def _clear_site_files(projects):
    """Leave podesubir/site with only the files a test creates itself."""
    site = projects / "podesubir" / "site"
    for path in list(site.rglob("*")):
        if path.is_file() and ".claude" not in path.parts and "blog" not in path.parts:
            path.unlink()
    return site


def test_candidates_are_sorted_by_mtime_desc_with_path_tiebreak(client, projects):
    site = _clear_site_files(projects)
    now = time.time()
    _touch(site / "old.md", now - 3000)
    _touch(site / "b-tie.md", now - 1000)
    _touch(site / "a-tie.md", now - 1000)
    _touch(site / "newest.md", now - 10)
    paths = [c["path"] for c in _candidates(client)["candidates"]]
    assert paths == ["newest.md", "a-tie.md", "b-tie.md", "old.md"]


def test_candidates_cut_at_300_keeps_most_recent(client, projects):
    site = _clear_site_files(projects)
    now = time.time()
    for index in range(305):
        # n000 is the oldest, n304 the newest.
        _touch(site / "many" / "n{0:03d}.md".format(index), now - 10000 + index)
    body = _candidates(client)
    paths = [c["path"] for c in body["candidates"]]
    assert body["truncated"] is True
    assert len(paths) == 300
    assert paths[0] == "many/n304.md"
    for index in range(5):
        assert "many/n{0:03d}.md".format(index) not in paths
    assert "many/n005.md" in paths


def _windowed(client, project_id=PROJ, window="5"):
    r = client.get(f"/api/projects/{project_id}/artifact-candidates", params={"window_days": window})
    assert r.status_code == 200, r.text
    return r.json()


def test_candidates_window_returns_only_recent_and_flags_older(client, projects):
    site = _clear_site_files(projects)
    now = time.time()
    _touch(site / "fresh.md", now - 3600)
    _touch(site / "docs" / "week-old.md", now - 6 * 86400)
    before = time.time()
    body = _windowed(client)
    after = time.time()
    assert [c["path"] for c in body["candidates"]] == ["fresh.md"]
    assert body["has_older"] is True
    assert body["truncated"] is False
    assert before - 5 * 86400 - 2 <= body["since"] <= after - 5 * 86400 + 2


def test_candidates_window_without_older_has_no_older_flag(client, projects):
    site = _clear_site_files(projects)
    now = time.time()
    _touch(site / "a.md", now - 60)
    _touch(site / "b.html", now - 2 * 86400)
    body = _windowed(client)
    assert sorted(c["path"] for c in body["candidates"]) == ["a.md", "b.html"]
    assert body["has_older"] is False


def test_candidates_window_empty_with_older_items(client, projects):
    site = _clear_site_files(projects)
    _touch(site / "ancient.md", time.time() - 30 * 86400)
    body = _windowed(client)
    assert body["candidates"] == []
    assert body["has_older"] is True
    assert body["truncated"] is False


def test_candidates_window_with_no_files_at_all(client, projects):
    _clear_site_files(projects)
    body = _windowed(client)
    assert body["candidates"] == []
    assert body["has_older"] is False


def test_candidates_without_window_omits_since_and_has_older(client):
    assert set(_candidates(client)) == {"candidates", "truncated"}


def test_candidates_window_truncated_only_counts_recent_files(client, projects):
    site = _clear_site_files(projects)
    now = time.time()
    for index in range(305):
        _touch(site / "many" / "n{0:03d}.md".format(index), now - 3600 - index)
    _touch(site / "ancient.md", now - 40 * 86400)
    body = _windowed(client)
    assert body["truncated"] is True
    assert len(body["candidates"]) == 300
    assert body["has_older"] is True


def test_candidates_window_not_truncated_when_recent_fit_but_total_exceeds_300(client, projects):
    site = _clear_site_files(projects)
    now = time.time()
    _touch(site / "recent.md", now - 60)
    for index in range(305):
        _touch(site / "old" / "n{0:03d}.md".format(index), now - 20 * 86400)
    body = _windowed(client)
    assert body["truncated"] is False
    assert [c["path"] for c in body["candidates"]] == ["recent.md"]
    assert body["has_older"] is True


def test_candidates_window_boundary_is_inclusive(client, projects, monkeypatch):
    site = _clear_site_files(projects)
    frozen = time.time()
    monkeypatch.setattr("app.artifacts_api.time.time", lambda: frozen)
    _touch(site / "edge.md", frozen - 5 * 86400)
    _touch(site / "just-before.md", frozen - 5 * 86400 - 1)
    body = _windowed(client)
    assert [c["path"] for c in body["candidates"]] == ["edge.md"]
    assert body["has_older"] is True


@pytest.mark.parametrize("value", ["abc", "0", "-1", "99999", "1.5", "", "3651", "٣"])
def test_candidates_invalid_window_days_is_400(client, value):
    r = client.get(f"/api/projects/{PROJ}/artifact-candidates", params={"window_days": value})
    assert r.status_code == 400
    assert r.json() == {
        "success": False, "error": "Informe window_days entre 1 e 3650.",
        "code": "artifact_window_invalid", "params": {"max": 3650},
    }


def test_candidates_window_has_older_ignores_published_and_denied_old_files(client, projects):
    site = _clear_site_files(projects)
    now = time.time()
    _touch(site / "fresh.md", now - 60)
    _touch(site / "already-published.md", now - 30 * 86400)
    _touch(site / ".hidden" / "old.md", now - 30 * 86400)
    _touch(site / "node_modules" / "pkg" / "old.md", now - 30 * 86400)
    _create(client, "already-published.md")
    body = _windowed(client)
    assert [c["path"] for c in body["candidates"]] == ["fresh.md"]
    assert body["has_older"] is False


@pytest.mark.parametrize("value", ["05", " 5 ", "0005"])
def test_candidates_window_days_accepts_leading_zeros_and_surrounding_spaces(client, value):
    assert "since" in _windowed(client, window=value)


@pytest.mark.parametrize("value", ["+5", "5e0", "0x5", "٥", "５", "²", "5 5"])
def test_candidates_window_days_rejects_signs_exponents_and_non_ascii_digits(client, value):
    r = client.get(f"/api/projects/{PROJ}/artifact-candidates", params={"window_days": value})
    assert r.status_code == 400
    assert r.json()["success"] is False


def test_candidates_window_since_matches_requested_days(client):
    one = _windowed(client, window="1")
    ten = _windowed(client, window="10")
    assert 9 * 86400 - 5 <= one["since"] - ten["since"] <= 9 * 86400 + 5


def test_candidates_window_limits_are_accepted(client):
    assert "since" in _windowed(client, window="1")
    assert "since" in _windowed(client, window="3650")


def test_candidates_fast_path_lists_folder_without_scan_projects(client, monkeypatch):
    import app.main as main_mod

    def _fail(*args, **kwargs):
        raise AssertionError("scan_projects must not run for a valid project id")

    monkeypatch.setattr(main_mod, "scan_projects", _fail)
    paths = [c["path"] for c in _candidates(client)["candidates"]]
    assert "README.md" in paths


def _import_status(client, project_id):
    r = client.post("/api/artifacts/import", json={"project_id": project_id, "caminhos": ["note.md"]})
    return r.status_code


def _candidates_status(client, project_id):
    return client.get(f"/api/projects/{project_id}/artifact-candidates").status_code


def test_candidates_and_import_reject_folder_without_project_marker(client, projects):
    plain = projects / "podesubir" / "site" / "plain-folder"
    plain.mkdir()
    (plain / "note.md").write_text("# note", encoding="utf-8")
    assert _candidates_status(client, "podesubir/site/plain-folder") == 404
    assert _import_status(client, "podesubir/site/plain-folder") == 404


@pytest.mark.parametrize("project_id", [
    "podesubir/site",       # marked project
    "podesubir/site/blog",  # marked nested subproject
    "podesubir",            # unmarked ancestor of marked projects (scan_projects keeps it)
])
def test_candidates_and_import_both_accept_scanned_project_ids(client, project_id):
    assert _candidates_status(client, project_id) == 200
    assert _import_status(client, project_id) == 200


def test_candidates_marked_project_still_skips_scan_projects(client, monkeypatch):
    import app.main as main_mod

    def _fail(*args, **kwargs):
        raise AssertionError("scan_projects must not run for a marked project")

    monkeypatch.setattr(main_mod, "scan_projects", _fail)
    assert _candidates_status(client, "podesubir/site/blog") == 200


@pytest.mark.parametrize("segment", ["node_modules.", "node_modules ", "NODE_MODULES", ".claude.", "dist. ."])
def test_scannable_project_id_normalizes_trailing_dots_spaces_and_case(segment):
    from app.artifacts_api import _is_scannable_project_id

    assert _is_scannable_project_id(f"podesubir/site/{segment}") is False


def test_scannable_project_id_accepts_regular_segments():
    from app.artifacts_api import _is_scannable_project_id

    assert _is_scannable_project_id("podesubir/site/blog") is True
    assert _is_scannable_project_id("podesubir/my.project") is True


@pytest.mark.parametrize("project_id", ["podesubir/site/.claude", "podesubir/site/node_modules"])
def test_candidates_hidden_or_excluded_segment_id_falls_back_to_404(client, projects, project_id):
    folder = projects / project_id
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "inside.md").write_text("# inside", encoding="utf-8")
    r = client.get(f"/api/projects/{project_id}/artifact-candidates")
    assert r.status_code == 404
    assert r.json() == {
        "success": False, "error": "Projeto não encontrado: " + project_id,
        "code": "file_project_not_found", "params": {"project_id": project_id},
    }


def test_candidates_ignore_symlink_pointing_outside_the_project(client, projects, tmp_path_factory):
    outside = tmp_path_factory.mktemp("outside") / "secret.md"
    outside.write_text("# outside", encoding="utf-8")
    link = projects / "podesubir" / "site" / "docs" / "escape.md"
    try:
        link.symlink_to(outside)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks not available on this platform")
    paths = [c["path"] for c in _candidates(client)["candidates"]]
    assert "docs/escape.md" not in paths


def test_candidates_of_unknown_project_is_404(client):
    r = client.get("/api/projects/nao/existe/artifact-candidates")
    assert r.status_code == 404
    assert r.json() == {
        "success": False, "error": "Projeto não encontrado: nao/existe",
        "code": "file_project_not_found", "params": {"project_id": "nao/existe"},
    }


def test_import_creates_artifacts_and_reports_errors_per_path(client):
    _create(client, "README.md")
    r = client.post("/api/artifacts/import", json={
        "project_id": PROJ,
        "caminhos": ["README.md", "docs/relatorio.html", "docs/manual.pdf", "app.py", "sumiu.md", 7],
    })
    assert r.status_code == 200
    body = r.json()
    # README.md já existia: entra em artifacts, mas não conta como criado.
    assert body["created"] == 2
    assert sorted(a["path"] for a in body["artifacts"]) == ["README.md", "docs/manual.pdf", "docs/relatorio.html"]
    assert all(a["created_by"] == "user" for a in body["artifacts"])
    assert body["errors"] == [
        {"caminho": "app.py", "erro": "Artefatos aceitam .md, .html e .pdf",
         "code": "artifact_kind_unsupported", "params": {}},
        {"caminho": "sumiu.md", "erro": "Arquivo não encontrado: sumiu.md",
         "code": "file_not_found", "params": {"path": "sumiu.md"}},
        {"caminho": "7", "erro": "Informe o caminho do arquivo.", "code": "path_required", "params": {}},
    ]
    assert len(_list(client, projeto_id=PROJ)) == 3
    assert _candidates(client)["candidates"] == []


def test_import_refusals(client):
    r = client.post("/api/artifacts/import", json={"project_id": PROJ, "caminhos": []})
    assert r.status_code == 400
    assert r.json() == {
        "success": False, "error": "Informe a lista de caminhos (caminhos).",
        "code": "artifact_paths_required", "params": {},
    }
    r = client.post("/api/artifacts/import", json={"project_id": PROJ, "caminhos": ["a.md"] * 301})
    assert r.status_code == 400
    r = client.post("/api/artifacts/import", json={"project_id": "nao/existe", "caminhos": ["a.md"]})
    assert r.status_code == 404


# -- Hook publicar_artefato e publicação automática --------------------------


@pytest.fixture
def loopback(monkeypatch):
    """O TestClient se apresenta como host "testclient", que não é IP de
    loopback. Para o caminho feliz dos hooks, finge que é."""
    import app.viewer_api as viewer_api
    monkeypatch.setattr(viewer_api, "_is_loopback_host", lambda host: True)


def _poll_until(predicate, timeout=3.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return False


@contextmanager
def _session(client, session_key=SK, project_id=PROJ, keep_open=True):
    """Registra a sessão de agente (claude_session_id conhecido) com um
    processo inofensivo no PTY. Com `keep_open`, o WebSocket fica aberto e o
    teste recebe os frames `viewer_open`."""
    import app.main as main_mod
    fixed_uuid = uuid_mod.uuid4()
    fake_cmd = [sys.executable, "-c", "import time; time.sleep(10)"]
    with ExitStack() as stack:
        stack.enter_context(patch("app.main._build_pty_cmd", return_value=fake_cmd))
        stack.enter_context(patch("app.main.uuid.uuid4", return_value=fixed_uuid))
        ws = stack.enter_context(client.websocket_connect(f"/ws/pty/{session_key}"))
        ws.send_text(json.dumps({
            "type": "init", "project_id": project_id, "agent_id": None,
            "cols": 80, "rows": 24,
        }))
        assert _poll_until(lambda: session_key in main_mod.pty_manager.active_sessions())
        if not keep_open:
            stack.close()
            ws = None
        yield str(fixed_uuid), ws


def _next_text_frame(ws):
    while True:
        message = ws.receive()
        if message.get("text") is not None:
            return json.loads(message["text"])


def _publish(client, sid, **body):
    return client.post("/api/hooks/artifacts/publish", json={"claude_session_id": sid, **body})


def test_publish_hook_with_unknown_session(client, loopback):
    r = _publish(client, "uuid-que-nao-existe", caminho="README.md")
    assert r.status_code == 200
    assert r.json() == {"success": False, "error": "Sessão do TaskNexus não encontrada"}


def test_publish_hook_opens_in_the_viewer_and_sends_viewer_open(client, loopback):
    with _session(client) as (sid, ws):
        r = _publish(client, sid, caminho="docs/relatorio.html", titulo="Relatório final",
                     descricao="Resultado dos testes.")
        assert r.status_code == 200
        body = r.json()
        assert body["success"] is True
        assert body["created"] is True
        assert body["opened"] is True
        assert body["delivered"] is True
        artifact = body["artifact"]
        assert artifact["path"] == "docs/relatorio.html"
        assert artifact["title"] == "Relatório final"
        assert artifact["description"] == "Resultado dos testes."
        assert artifact["created_by"] == "agent"
        # Sem cadastro global de agentes no teste, o rótulo é o agent_id
        # da session_key.
        assert artifact["agent_label"] == "claude"
        assert artifact["exists"] is True
        frame = _next_text_frame(ws)
        assert frame["type"] == "viewer_open"
        assert frame["item"]["path"] == "docs/relatorio.html"
        assert frame["item"]["title"] == "Relatório final"
        assert frame["item"]["opened_by"] == "agent"

        again = _publish(client, sid, caminho="docs/relatorio.html").json()
        assert again["created"] is False
        assert again["artifact"]["artifact_id"] == artifact["artifact_id"]
        assert again["artifact"]["title"] == "Relatório final"
        assert _next_text_frame(ws)["reused"] is True
    # Publicar não duplicou a aba nem o artefato.
    assert len(client.get(f"/api/sessions/{SK}/viewer").json()["items"]) == 1
    assert len(_list(client)) == 1


def test_publish_hook_with_abrir_false_does_not_open(client, loopback):
    with _session(client, keep_open=False) as (sid, _):
        body = _publish(client, sid, caminho="README.md", abrir=False).json()
        assert body["success"] is True
        assert body["opened"] is False
        assert body["delivered"] is False
        assert body["artifact"]["title"] == "Site institucional"
        assert body["artifact"]["excerpt"] == "Página da empresa."
        assert client.get(f"/api/sessions/{SK}/viewer").json()["items"] == []
        # "false" em texto também vale.
        assert _publish(client, sid, caminho="docs/manual.pdf", abrir="false").json()["opened"] is False


def test_publish_hook_with_screen_closed_still_opens_the_tab(client, loopback):
    with _session(client, keep_open=False) as (sid, _):
        body = _publish(client, sid, caminho="README.md").json()
        assert body["opened"] is True
        assert body["delivered"] is False
        items = client.get(f"/api/sessions/{SK}/viewer").json()["items"]
        assert [i["path"] for i in items] == ["README.md"]


@pytest.mark.parametrize("caminho,error", [
    ("app.py", "Artefatos aceitam .md, .html e .pdf"),
    (".env.md", "Arquivo protegido (segredos não são exibidos)"),
    ("../../outro/app/notas.md", "Caminho fora do projeto"),
    ("sumiu.md", "Arquivo não encontrado: sumiu.md"),
    (None, "Informe o caminho do arquivo."),
])
def test_publish_hook_refusals_are_readable(client, loopback, caminho, error):
    with _session(client, keep_open=False) as (sid, _):
        r = _publish(client, sid, caminho=caminho)
        assert r.status_code == 200
        assert r.json() == {"success": False, "error": error}
    assert _list(client) == []


def test_publish_hook_bad_body_and_non_loopback(client, loopback, monkeypatch):
    r = client.post("/api/hooks/artifacts/publish", content=b"[1,2]",
                    headers={"Content-Type": "application/json"})
    assert r.status_code == 200
    assert r.json() == {"success": False, "error": "Corpo da requisição inválido."}
    import app.viewer_api as viewer_api
    monkeypatch.setattr(viewer_api, "_is_loopback_host", lambda host: False)
    r = _publish(client, "x", caminho="README.md")
    assert r.status_code == 403
    assert r.json() == {
        "success": False,
        "error": "O hook de artefatos só aceita chamadas da própria máquina.",
    }


def test_agent_opening_markdown_publishes_automatically(client, loopback):
    with _session(client, keep_open=False) as (sid, _):
        r = client.post("/api/hooks/viewer/open", json={
            "claude_session_id": sid, "caminho": "README.md", "titulo": "Leia",
        })
        assert r.json()["success"] is True
    [artifact] = _list(client)
    assert artifact["path"] == "README.md"
    assert artifact["project_id"] == PROJ
    assert artifact["created_by"] == "agent"
    assert artifact["agent_label"] == "claude"
    # O título da ABA é um rótulo curto; o artefato usa o título do documento.
    assert artifact["title"] == "Site institucional"


@pytest.mark.parametrize("caminho", ["docs/relatorio.html", "docs/manual.pdf"])
def test_agent_opening_html_and_pdf_publishes(client, loopback, caminho):
    with _session(client, keep_open=False) as (sid, _):
        client.post("/api/hooks/viewer/open", json={"claude_session_id": sid, "caminho": caminho})
    assert [a["path"] for a in _list(client)] == [caminho]


def test_agent_opening_python_file_does_not_publish(client, loopback):
    with _session(client, keep_open=False) as (sid, _):
        r = client.post("/api/hooks/viewer/open", json={"claude_session_id": sid, "caminho": "app.py"})
        assert r.json()["success"] is True
    assert _list(client) == []


def test_user_opening_markdown_does_not_publish(client):
    r = client.post(f"/api/sessions/{SK}/viewer", json={"caminho": "README.md"})
    assert r.json()["success"] is True
    assert _list(client) == []


def test_artifacts_survive_the_end_of_the_session(client, loopback):
    with _session(client, keep_open=False) as (sid, _):
        _publish(client, sid, caminho="README.md")
    assert client.post(f"/api/sessions/{SK}/terminate").status_code == 200
    assert [a["path"] for a in _list(client)] == ["README.md"]


def test_agent_label_comes_from_the_global_agent_registry(client):
    import app.main as main_mod
    from app.models import Agent

    agents = [
        Agent(id="a1", nome="Revisor", papel="x", ia="codex"),
        Agent(id="a2", nome="Padrão", papel="x", ia="claude", default=True),
    ]
    with patch.object(main_mod, "_global_agents_cache", agents):
        assert main_mod._agent_label_for_session("p::a1") == "codex"
        assert main_mod._agent_label_for_session("p") == "claude"
        assert main_mod._agent_label_for_session("p::sumiu") == "sumiu"
    with patch.object(main_mod, "_global_agents_cache", []):
        assert main_mod._agent_label_for_session("p") is None
