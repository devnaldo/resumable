# Testing plan

Cover encryption tamper and key mismatch, workspace isolation, owner guards, redaction, revision conflicts, stale diagnostic results, rotation and revocation races, model admission and budgets, legacy hashes, replay and migration rollback.

Use isolated PostgreSQL and deterministic provider fixtures. In headed Chromium, create a workspace, configure Gemini, discover a model, author and run a calculator agent, rotate and run again with the same worker, then disable, revoke, delete and replay. Verify packaged Compose and run repository verification. Live paid inference requires separate authorization.
