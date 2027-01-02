"""`GET /api/system/info`: how a client recognizes a TaskNexus server before it opens the interface."""
from __future__ import annotations

from fastapi import APIRouter

from app.version import APP_VERSION

PRODUCT = "tasknexus"
API_VERSION = 1


def create_system_info_router() -> APIRouter:
    router = APIRouter()

    @router.get("/api/system/info")
    async def system_info() -> dict:
        return {
            "product": PRODUCT,
            "api_version": API_VERSION,
            "version": APP_VERSION,
            "mode": "clone",
            "admin": {"system": False, "import_backup": True},
        }

    return router
