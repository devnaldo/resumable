# Compatibility and migration

Apply an additive migration before deploying compatible API and workers. Preserve legacy configuration, provider names, simulated runs, versions, hashes and SDK/CLI contracts. Managed exports contain connection IDs only. Imports into other workspaces require remapping.

Before binary rollback, withhold managed runs and drain active work. Retain tables and keyrings. During master key rotation, distribute the replacement key version before selecting it for writes and retain old versions for backups that require them.
