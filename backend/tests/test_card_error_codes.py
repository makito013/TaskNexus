"""The codes of the refusals of the board (card 440, T2.2): `detail` stays what it was, `code` and `params` join it."""
import importlib
from unittest.mock import patch

import pytest

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16


@pytest.fixture
def client(tmp_path):
    with patch.dict("os.environ", {
        "PROJECTS_ROOT": str(tmp_path),
        "SESSIONS_DB": str(tmp_path / "sessions.db"),
        "CLAUDE_CONFIG_PATH": str(tmp_path / "claude.json"),
        "BOARD_ATTACHMENTS_ROOT": str(tmp_path / "attachments"),
        "BOARD_UPLOADS_ROOT": str(tmp_path / "uploads"),
        "CLEANUP_DELAY": "0.1",
    }):
        from fastapi.testclient import TestClient
        import app.main as main_mod
        importlib.reload(main_mod)
        with TestClient(main_mod.app) as c:
            yield c


def _card(client, **fields) -> int:
    response = client.post("/api/cards", json={"titulo": "Card", "projeto_id": "p", **fields})
    assert response.status_code == 201
    return response.json()["id"]


def _refused(response, status, detail, code, params=None):
    assert response.status_code == status
    assert response.json() == {"detail": detail, "code": code, "params": params or {}}


def test_cards(client):
    unknown = "Coluna 'nope' não existe. Colunas válidas: a_fazer, em_andamento, em_revisao, feito."
    unknown_params = {"column": "nope", "valid": "a_fazer, em_andamento, em_revisao, feito"}
    card = _card(client)
    sub = client.post(f"/api/cards/{card}/subcards", json={"titulo": "Sub"}).json()["id"]

    _refused(client.post("/api/cards", json={"titulo": "x", "projeto_id": "p", "status": "nope"}), 400, unknown,
             "coluna_inexistente", unknown_params)
    _refused(client.patch(f"/api/cards/{card}", json={"status": "nope"}), 400, unknown,
             "coluna_inexistente", unknown_params)
    _refused(client.post("/api/cards", json={"titulo": "x"}), 400,
             "É necessário informar projeto_id ou cliente_id para criar um card", "card_project_required")
    _refused(client.post("/api/cards/999/subcards", json={"titulo": "x"}), 400,
             "Card pai 999 não existe ou foi removido", "card_parent_not_found", {"card_id": 999})
    _refused(client.post(f"/api/cards/{sub}/subcards", json={"titulo": "x"}), 400,
             f"Card {sub} já é um subcard — não é possível criar um subcard sob outro subcard (limite de 1 nível)",
             "card_parent_is_subcard", {"card_id": sub})
    _refused(client.patch(f"/api/cards/{card}", json={"projeto_id": ""}), 400,
             "projeto_id não pode ser vazio", "card_project_empty")
    _refused(client.patch(f"/api/cards/{sub}", json={"projeto_id": "q"}), 400,
             "Subtarefas seguem o projeto do card pai; mova o card pai.", "subcard_follows_parent")
    _refused(client.patch("/api/cards/999", json={"titulo": "x"}), 404, "Card not found: 999", "card_not_found")
    _refused(client.get("/api/cards/999/questions"), 404, "Card not found: 999", "card_not_found")
    _refused(client.patch(f"/api/cards/{card}/questions/7", json={"answer": "x"}), 404,
             "Question not found: 7", "card_question_not_found")

    # The move already told its reason inside `detail`: that stays, and the code repeats it at the top.
    _refused(client.post(f"/api/cards/{card}/move", json={"status": "nope"}), 400,
             {"reason": "coluna_inexistente", "message": unknown}, "coluna_inexistente", unknown_params)
    _refused(client.post(f"/api/cards/{card}/move", json={"status": "a_fazer", "after_id": 999}), 409,
             "O card de cima (999) não existe mais no board.", "card_position_stale")
    _refused(client.post(f"/api/cards/{card}/move", json={"status": "a_fazer", "after_id": card}), 409,
             "Um card não pode ser posicionado em relação a si mesmo.", "card_position_stale")


def test_columns(client):
    _card(client)
    _refused(client.post("/api/board/columns", json={"label": " "}), 409,
             "O nome da coluna não pode ser vazio", "column_name_empty")
    _refused(client.post("/api/board/columns", json={"label": "Feito"}), 409,
             "Já existe uma coluna chamada 'Feito'", "column_name_in_use", {"label": "Feito"})
    _refused(client.patch("/api/board/columns/a_fazer", json={"label": "Feito"}), 409,
             "Já existe uma coluna chamada 'Feito'", "column_name_in_use", {"label": "Feito"})
    _refused(client.patch("/api/board/columns/nope", json={"label": "X"}), 404,
             "Coluna não encontrada: nope", "board_column_not_found", {"slug": "nope"})
    _refused(client.post("/api/board/columns/reorder", json={"slugs": ["feito"]}), 409,
             "A nova ordem precisa conter exatamente as colunas existentes, uma vez cada", "column_order_stale")
    _refused(client.post("/api/board/columns/nope/done"), 404,
             "Coluna 'nope' não existe", "board_column_not_found", {"slug": "nope"})
    _refused(client.delete("/api/board/columns/nope"), 404,
             "Coluna não encontrada: nope", "board_column_not_found", {"slug": "nope"})

    done = "A coluna concluída não pode ser excluída. Marque outra coluna como concluída antes."
    _refused(client.delete("/api/board/columns/feito"), 409,
             {"reason": "coluna_concluida", "message": done, "cards": 0}, "coluna_concluida")
    full = "A coluna ainda tem 1 card(s). Mova-os para outra coluna antes de excluí-la."
    _refused(client.delete("/api/board/columns/a_fazer"), 409,
             {"reason": "coluna_com_cards", "message": full, "cards": 1}, "coluna_com_cards", {"count": 1})


def test_images_and_files(client, monkeypatch):
    import app.main as main_mod

    card = _card(client)
    images, files = f"/api/cards/{card}/images", f"/api/cards/{card}/attachments"
    _refused(client.post("/api/cards/999/images", files={"file": ("a.png", PNG)}), 404,
             "Card not found: 999", "card_not_found")
    _refused(client.post(images, files={"file": ("a.png", b"not an image")}), 400,
             "Arquivo não reconhecido como imagem válida", "card_image_invalid")
    _refused(client.post(images, files={"file": ("a.png", PNG + b"\x00" * (5 * 1024 * 1024))}), 413,
             "Upload excede o limite de 5MB", "card_image_too_large", {"max_mb": 5})
    for _ in range(5):
        assert client.post(images, files={"file": ("a.png", PNG)}).status_code == 201
    _refused(client.post(images, files={"file": ("a.png", PNG)}), 409,
             f"Card {card} já atingiu o limite de 5 imagens", "card_image_limit", {"card_id": card, "max": 5})
    _refused(client.delete(f"{images}/999"), 404, "Image not found: 999", "card_image_not_found")

    _refused(client.post(files, files={"file": (".env", b"x")}), 400,
             "Nome de arquivo não permitido", "card_attachment_name_refused")
    monkeypatch.setattr(main_mod, "CARD_ATTACHMENT_MAX_BYTES", 1024 * 1024)
    _refused(client.post(files, files={"file": ("a.bin", b"x" * (1024 * 1024 + 1))}), 413,
             "Arquivo excede o limite de 1MB", "card_attachment_too_large", {"max_mb": 1})
    monkeypatch.setattr(main_mod.card_store, "MAX_ATTACHMENTS_PER_CARD", 0)
    _refused(client.post(files, files={"file": ("a.txt", b"x")}), 409,
             f"Card {card} já atingiu o limite de 0 anexos", "card_attachment_limit", {"card_id": card, "max": 0})
    _refused(client.delete(f"{files}/999"), 404, "Attachment not found: 999", "card_attachment_not_found")
    _refused(client.get("/api/card-attachments/999/content"), 404, "Anexo não encontrado", "card_attachment_not_found")
    _refused(client.post("/api/sessions/p::a/tasks/999/done"), 404, "Task not found: 999", "task_not_found")


def test_the_hook_of_the_agents_answers_what_it_always_did(client):
    import app.main as main_mod

    with patch.object(main_mod.store, "get_session_key_by_claude_id", return_value="p::claude"):
        answer = client.post("/api/hooks/cards/create", json={
            "claude_session_id": "s", "titulo": "x", "status": "nope",
        })
    assert answer.json() == {
        "success": False,
        "error": "Coluna 'nope' não existe. Colunas válidas: a_fazer, em_andamento, em_revisao, feito.",
    }
