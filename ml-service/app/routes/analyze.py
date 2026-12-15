import asyncio
import os
import subprocess

from fastapi import APIRouter, HTTPException, Request, Query
from pydantic import BaseModel, Field
import structlog

from app.services.audio_service import AudioAnalysisService, AudioInputError
from app.services.acoustid_service import AcoustIDService
from app.services.acrcloud_service import ACRCloudService
from app.services.shazam_service import ShazamService
from app.services.spotify_service import SpotifyService
from app.services.itunes_service import iTunesService
from app.services.song_metadata import parse_filename, clean_title
from app.services.storage_service import StorageService
from app.services.lyrics_service import LyricsService

logger = structlog.get_logger()
router = APIRouter()

# Magic bytes for common audio formats, matched at offset 0
_AUDIO_MAGIC = {
    b'ID3': 'mp3', b'\xff\xfb': 'mp3', b'\xff\xfa': 'mp3', b'\xff\xf3': 'mp3', b'\xff\xf2': 'mp3',
    b'\xff\xf1': 'aac', b'\xff\xf9': 'aac',
    b'RIFF': 'wav', b'OggS': 'ogg', b'fLaC': 'flac',
    # EBML header — WebM/Matroska. This used to be mapped to 'm4a', so every
    # mic capture was sniffed as an MP4 container.
    b'\x1a\x45\xdf\xa3': 'webm',
}


def _detect_audio_format(path: str) -> str | None:
    """Detect actual audio format from magic bytes instead of filename extension."""
    try:
        with open(path, 'rb') as f:
            header = f.read(12)
        for magic, fmt in _AUDIO_MAGIC.items():
            if header.startswith(magic):
                return fmt
        # MP4/M4A put their box size first; the 'ftyp' tag sits at offset 4
        if header[4:8] == b'ftyp':
            return 'm4a'
    except Exception:
        pass
    return None


def _is_mic_recording(filename: str | None) -> bool:
    """The recorder names captures `live-capture.<ext>`; the extension varies
    by browser (webm on Chrome/Firefox, mp4 on Safari)."""
    name = filename or ''
    return name.startswith('live-capture') or name.startswith('recording-')


# ── Spotify Search ────────────────────────────────────────────────────────────

@router.get("/spotify/search")
async def spotify_search(
    q: str = Query(..., min_length=1, max_length=200, description="Search query (song name, artist, etc.)"),
    limit: int = Query(10, ge=1, le=20, description="Max results to return"),
):
    """Search tracks by name/artist; falls back to iTunes when Spotify is blocked."""
    spotify = SpotifyService()
    tracks = await spotify.search_tracks(q, limit)
    if not tracks:
        itunes = iTunesService()
        tracks = await itunes.search_tracks(q, limit)
    return {"success": True, "data": tracks}


class AnalyzeRequest(BaseModel):
    job_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9-]+$")
    s3_key: str = Field(min_length=1, max_length=1024)
    s3_url: str = Field(max_length=2048)
    original_filename: str | None = None


class AnalyzeResponse(BaseModel):
    """Typed response for the /analyze endpoint."""
    job_id: str
    song: dict
    audio: dict
    yamnet: dict
    spotify: dict | None
    lyrics: dict | None


@router.post("/analyze", response_model=AnalyzeResponse)
async def analyze_audio(req: AnalyzeRequest, request: Request):
    log = logger.bind(job_id=req.job_id)
    log.info("Starting audio analysis")

    storage = StorageService()
    try:
        audio_path = await storage.download_from_s3(req.s3_key, req.job_id)
    except FileNotFoundError as e:
        log.error("Storage download failed", s3_key=req.s3_key, error=str(e))
        raise HTTPException(status_code=404, detail="Audio unavailable from storage") from e

    # Every temp file we create needs removing in `finally`, not just the last
    # one we happened to assign to `audio_path`.
    temp_paths = [audio_path]
    try:
        actual_format = _detect_audio_format(audio_path)
        if not actual_format:
            raise AudioInputError('Unsupported or invalid audio header')
        if actual_format == 'webm' or audio_path.endswith('.webm'):
            wav_path = audio_path.rsplit('.', 1)[0] + '.wav'
            temp_paths.append(wav_path)
            try:
                result = subprocess.run([
                    'ffmpeg', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', audio_path,
                    '-ar', '22050', '-ac', '1', '-y', wav_path
                ], capture_output=True, timeout=30)
                if result.returncode == 0 and os.path.exists(wav_path) and os.path.getsize(wav_path) > 0:
                    temp_paths.append(wav_path)
                    audio_path = wav_path
                    log.info('Converted webm to wav for analysis')
                else:
                    log.warning(
                        'webm conversion failed, using original',
                        returncode=result.returncode,
                        stderr=result.stderr.decode(errors='replace')[:200],
                    )
            except Exception as e:
                log.warning('webm conversion failed, using original', error=str(e))

        # Core audio features (BPM, mood via ML model, energy, MFCCs, key …)
        audio_service = AudioAnalysisService()
        audio_features = await audio_service.analyze(audio_path)

        # --- Song identification: ACRCloud -> Shazam -> AcoustID -> filename -> iTunes ---
        song_info = None
        spotify_features = None
        ext = AcoustIDService.extension_from_path(audio_path)
        real_ext = _detect_audio_format(audio_path) or ext
        pre_sample_bytes = AcoustIDService.read_30s_start_sample(audio_path)
        fallback_sample_bytes = AcoustIDService.read_fingerprint_sample(audio_path)
        acoustid_service = AcoustIDService()
        loop = asyncio.get_event_loop()

        is_mic_recording = _is_mic_recording(req.original_filename)

        # ACRCloud first when configured. It is the only identifier here that
        # works on a microphone recording — AcoustID needs the exact audio, so
        # room noise defeats it — and it returns metadata for short clips,
        # which AcoustID often cannot even when the fingerprint is a hit.
        acrcloud = ACRCloudService()
        if acrcloud.enabled:
            try:
                song_info = await acrcloud.identify(pre_sample_bytes)
            except Exception as e:
                log.warning("ACRCloud lookup failed", error=str(e))
                song_info = None

        # Shazam next: same noise-robust matching, no account needed, but an
        # unofficial endpoint — so it sits behind ACRCloud when that is paid
        # for, and ahead of AcoustID always. Takes the decoded path rather
        # than raw bytes so mic captures go in as the converted wav.
        shazam = ShazamService()
        if not song_info and shazam.enabled:
            try:
                song_info = await shazam.identify(audio_path)
            except Exception as e:
                log.warning("Shazam lookup failed", error=str(e))
                song_info = None

        if not song_info and is_mic_recording and not (acrcloud.enabled or shazam.enabled):
            log.info(
                "No noise-robust identifier available — a microphone recording "
                "cannot be identified by AcoustID fingerprinting alone",
                hint="install shazamio-core, or set ACRCLOUD_ACCESS_KEY / ACRCLOUD_SECRET_KEY",
            )

        # AcoustID fingerprinting. Works when the uploaded audio is the exact
        # release audio; expected to miss on mic captures and preview clips.
        if not song_info:
            try:
                song_info = await loop.run_in_executor(
                    None,
                    acoustid_service.identify_from_start_sample,
                    pre_sample_bytes,
                    real_ext,
                )
            except Exception as e:
                log.warning("AcoustID start-sample lookup failed", error=str(e))
                song_info = None

        # Fallback: acoustid mid-file sample
        if not song_info:
            try:
                song_info = await loop.run_in_executor(
                    None,
                    acoustid_service.identify_from_bytes,
                    fallback_sample_bytes,
                    real_ext,
                )
            except Exception as e:
                log.warning("AcoustID mid-file lookup failed", error=str(e))
                song_info = None

        # Fallback: acoustid full file (better for longer recordings)
        if not song_info:
            try:
                with open(audio_path, 'rb') as f:
                    full_bytes = f.read()
                song_info = await loop.run_in_executor(
                    None,
                    acoustid_service.identify_from_bytes,
                    full_bytes,
                    real_ext,
                )
            except Exception as e:
                log.warning("AcoustID full-file lookup failed", error=str(e))
                song_info = None

        # For non-mic recordings, try filename and iTunes fallbacks
        if not song_info and not is_mic_recording:
            # Fallback: filename parse
            if req.original_filename:
                try:
                    song_info = parse_filename(req.original_filename)
                    if song_info and song_info.get("title"):
                        song_info["title"] = clean_title(song_info["title"])
                    if song_info:
                        log.info("Used local filename fallback", extracted=song_info)
                except Exception as e:
                    log.warning("Filename parse fallback failed", error=str(e))
                    song_info = None

            # Fallback: iTunes search using filename
            if not song_info and req.original_filename:
                basename = os.path.splitext(req.original_filename)[0].replace("_", " ").strip()
                if basename:
                    try:
                        itunes = iTunesService()
                        hit = await itunes.enrich(title=clean_title(basename))
                        if hit:
                            song_info = {
                                "title": hit.get("title"),
                                "artist": hit.get("artist"),
                                "source": "itunes",
                                "isrc": None,
                            }
                            log.info("Used iTunes filename search fallback", extracted=song_info)
                    except Exception as e:
                        log.warning("iTunes filename fallback failed", error=str(e))

        # If no song identified (mic recording of unknown audio), use fallback
        if not song_info:
            song_info = {
                "title": "Live Recording",
                "artist": "Unknown",
                "source": "microphone",
                "isrc": None,
            }
            spotify_features = None

        # YAMNet classification
        yamnet = request.app.state.yamnet
        yamnet_result = await yamnet.classify(audio_path)

        # Spotify enrichment (iTunes fallback when Spotify dev app is restricted)
        spotify_service = SpotifyService()
        if song_info.get("isrc"):
            spotify_features = await spotify_service.enrich(
                isrc=song_info.get("isrc"),
                title=song_info.get("title"),
                artist=song_info.get("artist"),
            )
        if not spotify_features and song_info.get("title") and song_info.get("source") != "microphone":
            itunes = iTunesService()
            itunes_hit = await itunes.enrich(
                title=clean_title(song_info.get("title")),
                artist=song_info.get("artist"),
            )
            if itunes_hit:
                spotify_features = {
                    "spotify_track_id": itunes_hit.get("spotify_id"),
                    "spotify_url": itunes_hit.get("spotify_url"),
                    "cover_url": itunes_hit.get("cover_url"),
                    "preview_url": itunes_hit.get("preview_url"),
                    "title": itunes_hit.get("title"),
                    "artist": itunes_hit.get("artist"),
                    "album": itunes_hit.get("album"),
                    "release_date": itunes_hit.get("release_date"),
                    "duration_ms": itunes_hit.get("duration_ms"),
                    "source": "itunes",
                }

        # Lyrics (after title/artist resolved)
        lyrics = None
        if song_info.get("title") and song_info.get("source") != "microphone":
            try:
                lyrics_service = LyricsService()
                lyrics = await lyrics_service.fetch_lyrics(
                    artist=song_info.get("artist"),
                    title=clean_title(song_info.get("title") or ""),
                )
            except Exception as e:
                log.warning("Lyrics fetch failed", error=str(e))

        result = {
            "job_id": req.job_id,
            "song": song_info,
            "audio": audio_features,
            "yamnet": yamnet_result,
            "spotify": spotify_features,
            "lyrics": lyrics,
        }

        log.info(
            "Analysis complete",
            bpm=audio_features.get("bpm"),
            mood=audio_features.get("mood"),
            mood_confidence=audio_features.get("mood_confidence"),
            spotify_match=bool(spotify_features),
        )
        return result

    except AudioInputError as e:
        # The audio itself is unusable (undecodable, silent, too short). 422
        # tells the worker a retry cannot help, and the detail reaches the user.
        log.warning("Audio rejected", error=str(e))
        raise HTTPException(status_code=422, detail=str(e)) from e
    except Exception as e:
        log.error("Analysis failed", error=str(e))
        raise HTTPException(status_code=500, detail="Audio analysis failed")
    finally:
        for path in temp_paths:
            storage.cleanup(path)
