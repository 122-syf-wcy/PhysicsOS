ARG NODE_BASE_IMAGE=node:24.13.1-bookworm-slim

FROM ${NODE_BASE_IMAGE} AS builder

WORKDIR /repo

# Install locked esbuild 0.28.1 in isolation before copying monorepo package.json.
RUN npm install --prefix /repo --no-save --no-package-lock --no-audit --no-fund esbuild@0.28.1

COPY package.json tsconfig.base.json ./
COPY packages/ ./packages/
COPY tools/physics-compute/ ./tools/physics-compute/

# Bundle only whitelisted pure-TS physics packages using locked esbuild 0.28.1.
RUN node tools/physics-compute/build.mjs

FROM ${NODE_BASE_IMAGE} AS runtime

RUN groupadd --gid 999 physicsos \
    && useradd --system --uid 999 --gid 999 --no-create-home physicsos
WORKDIR /app
COPY --from=builder /repo/tools/physics-compute/dist/server.mjs ./server.mjs

USER 999:999
ENV NODE_ENV=production \
    PHYSICSOS_PHYSICS_HOST=0.0.0.0 \
    PHYSICSOS_PHYSICS_PORT=8098

EXPOSE 8098
CMD ["node", "server.mjs"]
