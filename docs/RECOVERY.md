# Recovery and runtime limitations

## Model artifacts

Excluded mood model Git blob: 51a891d3a9339bb9228d7885c602dff4ee217116. Never deserialize the historical joblib artifact. Rebuild any future classifier from reviewed training code and authorized data in a separate trusted environment; qualify provenance, formats, dependencies and hashes independently.

YAMNet integration retains its interface with explicit unavailable results. To restore it, independently obtain model code, labels and weights from an authoritative source using a separate trusted acquisition workflow, record hashes, review loader behavior and offline dependencies, then seek separate implementation/runtime approval. No hub.load call or automatic download remains.

MediaPipe model and WASM automatic downloads and camera startup are removed; the hook retains its public API with an unavailable state. Restoring it requires separately qualified local artifacts and explicit user activation.

## Data and transport

No binary/audio sample is approved. Header validation is a preliminary filter, not proof an audio file is safe; decoders remain unqualified. ML downloads use isolated temporary directories, bounded copies and cleanup, and reject traversal keys. HTTP polling is authenticated and ownership-scoped; Socket.IO uses JWT validation, active-user lookup, owner rooms and expiry disconnect. No SSE source existed in the candidate.

## Runtime caveats

Dependency installation, model execution, audio decoding, networking, billing and migrations were not performed. Preserve candidate API contracts wherever possible; source-only checks cannot prove end-to-end behavior. Audio uploads are buffered in memory and need load/resource testing; the current per-plan upload limits do not substitute for deployment-level concurrency controls.

Native media libraries, frontend external fonts, optional provider endpoints and dependency install hooks require separate supply-chain/runtime verification. No runtime tests or requests have been used to validate this package. Historical model and binary content are excluded rather than claimed safe.

## Publication gates

Owner-confirmed Actions/webhooks/environments/protection/hosting containment is recorded separately. Before publication recheck exact refs, Actions disabled, Render suspension and autoDeploy off, Blueprint autoSync disabled if any association exists, Vercel/Railway source connections and all other hosting scopes. Leave beatzy-redis untouched. No hosting configuration is applied by this package.

Root workspace package.json and package-lock.json are omitted: their dependency declarations disagree and duplicate independently retained backend/frontend dependency manifests. Use the component directories for any separately authorized future dependency work.

Global idempotency replay is disabled because it previously ran before authentication and could replay responses with expired credentials. Restore it only behind authenticated route middleware, with validated identity and request-body binding.

Migration 011 upgrades all free users and changes the default plan to pro. It is retained as reviewed historical business logic, but must be independently approved or deliberately skipped before any database migration. Migrations are disabled by default in the reconstructed startup path.
