# Security design

Use independent 256-bit keys, fresh 96-bit GCM nonces, 128-bit tags, and authenticated connection, workspace, provider and generation metadata. Mount the keyring read-only and keep it out of Git, databases and container images. Reject unavailable keys and authentication failures before credential use. Keep backup key versions separately from database snapshots.

Use session and CSRF guards with fresh transactional owner checks for management. Worker reads use the claim workspace. Allow only fixed official HTTPS destinations for managed credentials. Reject redirects. Keep credentials out of API responses, logs, exports, journals and evidence. Encryption addresses database-only exposure. Trusted process or host compromise can expose decrypted data.
