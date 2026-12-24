# syntax=docker/dockerfile:1.7
ARG NODE_IMAGE=node:24.23.0-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54

FROM ${NODE_IMAGE} AS build
ARG APP=api
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @resumable/${APP}... build
RUN pnpm --filter @resumable/${APP} deploy --prod --legacy /out
RUN rm -rf /out/src /out/test /out/vitest.config.ts /out/tsconfig.json /out/tsconfig.build.json

FROM ${NODE_IMAGE} AS runtime
ARG APP=api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
COPY --from=build /app/LICENSE ./LICENSE
USER node
EXPOSE 4000
LABEL org.opencontainers.image.title="Resumable ${APP}"
LABEL org.opencontainers.image.description="Resumable ${APP} service"
CMD ["node", "dist/main.js"]
