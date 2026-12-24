# Compatibility and migration

Add draft and published-layout storage. Apply the additive migration before updating API and web. Existing definition hashes, versions, runs and worker contracts remain intact. Auto-layout versions without stored positions. Roll back application binaries while retaining the added tables.

Legacy programmatic publication ignores draft storage. Visual publication checks the same
published-version allocator under its existing lock, including when a concurrent legacy publisher
wins the lock. Compatibility tests compare canonical hashes across both publication paths.
