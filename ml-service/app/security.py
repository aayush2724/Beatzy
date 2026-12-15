"""Authenticate backend requests without logging the configured secret."""
import os
import secrets
from fastapi import Header, HTTPException

def require_service_token(x_service_token: str | None = Header(default=None)) -> None:
    expected = os.getenv("ML_SERVICE_TOKEN", "").strip()
    if len(expected) < 32:
        raise HTTPException(status_code=503, detail="ML service authentication is not configured")
    if not x_service_token or not secrets.compare_digest(x_service_token, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")
