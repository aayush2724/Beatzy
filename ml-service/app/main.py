from dotenv import load_dotenv

load_dotenv()

# Monkey patch scipy.signal.hann for compatibility with SciPy 1.13+
import scipy.signal
if not hasattr(scipy.signal, "hann"):
    import scipy.signal.windows as windows
    scipy.signal.hann = windows.hann

import os
from urllib.parse import urlsplit
from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager
import structlog

from app.security import require_service_token
from app.routes import analyze
from app.routes.waveform import router as waveform_router
from app.services.yamnet_service import YAMNetService
from app.services.storage_service import check_storage_connectivity

logger = structlog.get_logger()


@asynccontextmanager
async def lifespan(app: FastAPI):
    token = os.getenv("ML_SERVICE_TOKEN", "").strip()
    if len(token) < 32:
        raise RuntimeError("ML_SERVICE_TOKEN must be explicitly configured (at least 32 characters)")
    # Health inspection never performs a network or storage probe.
    app.state.yamnet = YAMNetService()
    app.state.storage_status = {"reachable": None, "status": "not_checked"}
    logger.info("ML service ready; YAMNet unavailable pending artifact qualification")
    yield
    logger.info("ML service shutting down")


app = FastAPI(
    title="Beatzy ML Service",
    description="Audio analysis: tempo, mood (ML), energy, YAMNet classification, Spotify enrichment, waveform",
    version="2.0.0",
    lifespan=lifespan,
)

# ── CORS — whitelist origins from env, fall back to allow‑all in dev ─────────
_raw_origins = os.getenv("ALLOWED_ORIGINS", "")
_allowed_origins = (
    [o.strip() for o in _raw_origins.split(",") if o.strip()]
    if _raw_origins != "*"
    else []
)

for origin in _allowed_origins:
    parsed = urlsplit(origin)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path:
        raise RuntimeError("ALLOWED_ORIGINS must contain exact HTTP(S) origins")

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Routers ──────────────────────────────────────────────────────────────────
app.include_router(analyze.router, prefix="", tags=["Analysis"], dependencies=[Depends(require_service_token)])
app.include_router(waveform_router, prefix="", tags=["Waveform"], dependencies=[Depends(require_service_token)])


@app.get("/health")
async def health(request: Request):
    return {"status": "degraded", "service": "beatzy-ml", "version": "2.0.0",
            "models": {"yamnet": "unavailable", "serialized_mood_model": "excluded"},
            "audio_analysis": "librosa_with_rule_based_mood",
            "storage": {"reachable": None, "status": "not_checked"}}
