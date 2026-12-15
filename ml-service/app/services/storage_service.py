"""Explicit storage mode and isolated temporary copies; no network probes at import."""
import asyncio
import os
import re
import shutil
import tempfile
from pathlib import Path

def check_storage_connectivity():
    return {"reachable": None, "status": "not_checked"}

class StorageService:
    def __init__(self):
        self.mode = os.getenv("STORAGE_MODE", "").strip()
        self.root = Path(os.getenv("LOCAL_STORAGE_DIR", "/tmp/beatzy-audio")).resolve()
        self.s3 = None
        self.bucket = os.getenv("AWS_S3_BUCKET", "").strip()
        if self.mode == "s3":
            if not all(os.getenv(k, "").strip() for k in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_S3_BUCKET")):
                raise RuntimeError("S3 storage credentials and bucket must be configured")
            import boto3
            from botocore.config import Config
            self.s3 = boto3.client("s3", region_name=os.getenv("AWS_REGION", "us-east-1"),
                aws_access_key_id=os.getenv("AWS_ACCESS_KEY_ID"),
                aws_secret_access_key=os.getenv("AWS_SECRET_ACCESS_KEY"),
                endpoint_url=os.getenv("AWS_S3_ENDPOINT") or None,
                config=Config(connect_timeout=10, read_timeout=30,
                    retries={"max_attempts": 2}, s3={"addressing_style": "path"}))
        elif self.mode != "local":
            raise RuntimeError("STORAGE_MODE must be explicitly set to local or s3")

    async def download_from_s3(self, s3_key, job_id):
        return await asyncio.get_running_loop().run_in_executor(None, self._download_sync, s3_key, job_id)

    def _download_sync(self, s3_key, job_id):
        parts = str(s3_key).split("/")
        if len(parts) != 4 or parts[0] != "audio" or parts[2] != str(job_id):
            raise ValueError("Invalid audio storage key")
        if any(not re.fullmatch(r"[A-Za-z0-9._ -]+", p) or p in (".", "..") for p in parts[1:]):
            raise ValueError("Invalid audio storage key")
        suffix = Path(parts[-1]).suffix.lower()
        if suffix not in {".mp3", ".wav", ".m4a", ".mp4", ".aac", ".ogg", ".oga", ".opus", ".flac", ".webm"}:
            raise ValueError("Unsupported audio suffix")
        directory = Path(tempfile.mkdtemp(prefix="beatzy-analysis-"))
        target = directory / ("input" + suffix)
        try:
            if self.mode == "local":
                source = (self.root / s3_key).resolve()
                source.relative_to(self.root)
                with source.open("rb") as src, target.open("wb") as dst:
                    self._copy_limited(src, dst)
            else:
                response = self.s3.get_object(Bucket=self.bucket, Key=s3_key)
                body = response["Body"]
                try:
                    if response.get("ContentLength", 0) > 500 * 1024 * 1024:
                        raise ValueError("Audio exceeds storage download limit")
                    with target.open("wb") as dst:
                        self._copy_limited(body, dst)
                finally:
                    body.close()
            return str(target)
        except Exception:
            shutil.rmtree(directory, ignore_errors=True)
            raise FileNotFoundError("Audio unavailable from configured storage") from None

    @staticmethod
    def _copy_limited(src, dst):
        total = 0
        while True:
            chunk = src.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > 500 * 1024 * 1024:
                raise ValueError("Audio exceeds storage download limit")
            dst.write(chunk)

    def cleanup(self, path):
        p = Path(path).resolve()
        parent = p.parent
        if parent.parent == Path(tempfile.gettempdir()).resolve() and parent.name.startswith("beatzy-analysis-"):
            shutil.rmtree(parent, ignore_errors=True)
