# Dependency and license inventory

The Node.js workspace graph is pinned by `pnpm-lock.yaml`. Container builds run a frozen install,
deploy only production dependencies to the API and worker, and reference versioned image digests.
The audited development graph uses Testcontainers 12.2.2, which requires `archiver@^7.0.1`.

## Registry audit

| Check                               | Observed result                                     |
| ----------------------------------- | --------------------------------------------------- |
| `corepack pnpm audit --prod --json` | 152 dependency entries and zero reported advisories |
| `corepack pnpm audit --json`        | 612 dependency entries and four moderate advisories |

All four advisories resolve through Testcontainers → archiver → archiver-utils → glob, with two
in `minimatch` below `glob`. The pinned test helpers pass repository-controlled paths and do not
expose these packages through the runtime API. The current upstream Testcontainers release still
uses archiver 7, and archiver-utils 5 has no compatible upgrade that takes the dependency chain to
the fully patched glob version. Re-evaluate on a compatible upstream release. A forced glob or
minimatch major replacement carries a compatibility risk in the test gate.

- Minimatch pattern amplification and escaping. [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) · [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)
- Glob traversal abort and ignore handling. [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) · [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g)

## Generate the inventory

Run after `corepack pnpm install --frozen-lockfile` with the repository's Node version. The first
command reports license declarations for the installed production tree. The second builds and
schema-validates a CycloneDX 1.7 application SBOM from the workspace graph, including optional and
development entries. The output uses the local toolchain, and may include local file paths and
generation metadata. Review it before sharing. Container operating-system packages require a
separate per-image inventory.

```bash
corepack pnpm licenses list --prod --json > /tmp/resumable-production-licenses.json
FETCH_LICENSE=false npm exec --yes --ignore-scripts --omit=optional \
  --package=@cyclonedx/cdxgen@12.9.3 -- cdxgen -t js --no-babel \
  --no-install-deps --fail-on-error -o /tmp/resumable-v1.cdx.json .
```

The Stage 15 host generated 602 CycloneDX components. The production license command reported
MIT (102), ISC (13), BSD-3-Clause (5), BSD-2-Clause (2), Apache-2.0 (2), and 0BSD (1) across
package name groups. These licenses permit redistribution subject to their terms. Preserve
upstream license and copyright notices, including those for compiled browser dependencies and
the base images, when distributing release artifacts. Resumable's own code is MIT licensed.
[CycloneDX generator](https://github.com/cdxgen/cdxgen) · [Resumable license](../../LICENSE)
