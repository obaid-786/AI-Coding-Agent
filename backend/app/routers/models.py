from __future__ import annotations

from typing import Annotated

import httpx
from fastapi import APIRouter, Depends

from app.config import Settings
from app.deps import ProviderContext, get_app_settings, get_client, provider_context
from app.schemas import ModelsResponse

router = APIRouter(prefix="/api")


@router.get("/models", response_model=ModelsResponse)
async def list_models(
    ctx: Annotated[ProviderContext, Depends(provider_context)],
    client: Annotated[httpx.AsyncClient, Depends(get_client)],
    settings: Annotated[Settings, Depends(get_app_settings)],
) -> ModelsResponse:
    models = await ctx.provider.list_models(
        client, ctx.api_key, retry_delay=settings.upstream_retry_delay
    )
    return ModelsResponse(models=models)
