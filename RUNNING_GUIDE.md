# Beatzy execution prerequisites

This package is ready for source review only. Do not install dependencies, launch services or run migrations as part of reviewing it.

Before separate runtime authorization:
1. Use a trusted environment and independently review package lockfiles and Python dependencies.
2. Populate local environment files from blank templates. Generate JWT and ML secrets locally; never commit or share them.
3. Configure the database, Redis, exact CORS origins and explicit local/S3 storage. Do not reuse historical credential values.
4. Review migration SQL and take owner-approved database backups before explicitly enabling RUN_MIGRATIONS.
5. Explicitly authorize processing and ENABLE_ANALYSIS_WORKER. The worker and inline paths contact the ML service and can remove source uploads after successful persistence.
6. Review audio decoder isolation, request memory limits, provider consent, billing and storage lifecycle before processing files.
7. Qualify models independently before restoring any loader. The current YAMNet/hand-tracking interfaces return unavailable and do not download anything.

No compose or Render blueprint is included initially. Existing live hosting settings must remain contained; source review does not authorize deployment. The ML /health response is degraded while models are unavailable and performs no storage or model network probe.
