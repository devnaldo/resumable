# Architecture decisions

Use workspace-owned connection UUIDs and pin the adapter kind and model in immutable workflow versions. Preserve name-based legacy providers. PostgreSQL remains the authority for connection lifecycle, diagnostic leases and model-call admission.

Recheck connection state and credential generation inside the fenced admission transaction. Dispatch outside that transaction. Disable and revocation block new calls while admitted calls settle under existing lease and budget rules. Recorded replay reads receipts without resolving credentials.

Use an installation keyring shared between API and worker. Sealed ingress would narrow API custody and introduce a second protocol. An external secret service would add an infrastructure dependency.
