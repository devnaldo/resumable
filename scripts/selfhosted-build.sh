#!/usr/bin/env sh
# Build the three self-hosted images without requiring Compose buildx support.
# Respect the same image names used by compose.selfhosted.yaml.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"
API_IMAGE=${RESUMABLE_API_IMAGE:-resumable-api:local}
WORKER_IMAGE=${RESUMABLE_WORKER_IMAGE:-resumable-worker:local}
WEB_IMAGE=${RESUMABLE_WEB_IMAGE:-resumable-web:local}

docker build -f docker/node.Dockerfile --build-arg APP=api -t "$API_IMAGE" .
docker build -f docker/node.Dockerfile --build-arg APP=worker -t "$WORKER_IMAGE" .
docker build -f docker/web.Dockerfile -t "$WEB_IMAGE" .
printf 'Built %s %s %s\n' "$API_IMAGE" "$WORKER_IMAGE" "$WEB_IMAGE"
