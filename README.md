# Beatzy

Beatzy contains a React/Vite frontend, an Express API/backend, and a FastAPI audio-analysis service.

The recovered source preserves librosa feature analysis, rule-based mood estimation, waveform visualization, optional ACRCloud/AcoustID/Spotify integrations, authenticated Socket.IO progress and owner-scoped HTTP polling. No SSE implementation was found in the inspected source; this recovery does not introduce a new transport.

## Source recovery boundaries

No real model, audio sample or binary image is included. Artist artwork uses a neutral local SVG. YAMNet and MediaPipe hand tracking explicitly report unavailable until their artifacts and loaders are independently qualified. Mood is labelled as a rule-based heuristic, not trained-model inference.

CI, automatic hosting configuration, the Hugging Face deployment script and the historical mood-model training helper are excluded from the initial tree. Candidate ancestry is not retained: reconstruction must use only the reviewed root plus the reconstructed commit. Runtime correctness and dependencies have not been qualified.

## Configuration

Use the blank environment templates. Backend JWT, refresh and shared ML secrets must be distinct where applicable and at least 32 characters; configure an explicit database URL, Redis URL, ML URL, storage mode and CORS origins. ML service tokens must match on both services. Do not expose secrets through VITE_* settings.

Local storage must use the same protected shared directory on the backend and ML service; cloud storage requires explicit S3 mode, bucket and credentials. Missing credentials must not silently select another storage provider. Redis failures require explicit fallback permission, and production must not use in-memory fallback. Migrations and workers require separate explicit flags.

External recognition sends audio to providers when independently configured and invoked; this review authorizes no recognition, enrichment, playback, camera access or sending. Keep optional Shazam disabled unless separately approved.

Read RUNNING_GUIDE.md and docs/RECOVERY.md before any runtime work.
