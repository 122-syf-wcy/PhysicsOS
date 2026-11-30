# syntax=docker/dockerfile:1
#
# Isolated browser-acceptance worker for question code and visualizations.
#
# Why a separate image: the app image must never launch Chromium against
# student-authored JavaScript. The validator observes but never builds or publishes.
# It receives only public candidate assets and engine snapshots, holds no
# account cookie, session, model key or storage credential, and answers with
# observations the app re-checks before publishing anything.
#
# Frame planning: when the caller does not pin frames, the worker builds them
# from the persisted scene with the shared product-ui viewport runtime, so the
# drawn frame is compared against the same facts the student sees. That runtime
# imports `@physicsos/*` by package name; the build compiles those packages to
# JS and assembles a self-contained workspace (see build-validation-workspace).
#
# Security posture:
#   - Chromium's own sandbox stays ON (non-root user + the compose seccomp
#     profile that permits user namespaces). Never add `--no-sandbox`.
#   - The browser image tag and `playwright-core` are pinned together; drift
#     fails the build instead of failing at launch.
#   - No published port; the app reaches it over the compose network.

ARG NODE_IMAGE=node:24.7.0-bookworm-slim
ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.62.1-noble

FROM ${NODE_IMAGE} AS studio-toolchain
WORKDIR /app
# esbuild selects its pinned platform binary as an optional dependency; no
# npm lifecycle needs to run. Verify the binary before copying the toolchain.
RUN --mount=type=cache,target=/root/.npm \
    npm install --no-save --package-lock=false --no-audit --no-fund --ignore-scripts --include=optional \
      typescript@6.0.3 esbuild@0.25.12 three@0.180.0 \
    && node -e "const esbuild=require('esbuild'); if(esbuild.version!=='0.25.12'||require('typescript').version!=='6.0.3'||require('./node_modules/three/package.json').version!=='0.180.0')process.exit(1); esbuild.transformSync('let x: number = 1',{loader:'ts'})"

FROM ${NODE_IMAGE} AS studio-builder
WORKDIR /app
ENV NODE_ENV=production HOME=/tmp VISUAL_CODE_BUILDER_SOCKET=/run/visual-code/builder.sock
RUN install -d -o 999 -g 999 -m 0700 /run/visual-code
COPY --from=studio-toolchain /app/node_modules ./node_modules
COPY tools/validation-worker/visual-studio/builder.mjs ./tools/validation-worker/visual-studio/
USER 999:999
ENTRYPOINT ["node", "tools/validation-worker/visual-studio/builder.mjs"]

FROM ${NODE_IMAGE} AS studio-runner
WORKDIR /app/dist
ENV NODE_ENV=production
COPY tools/validation-worker/visual-studio/runner.mjs tools/validation-worker/visual-studio/shell.js ./tools/validation-worker/visual-studio/
USER 999:999
ENTRYPOINT ["node", "tools/validation-worker/visual-studio/runner.mjs"]

FROM ${NODE_IMAGE} AS build
WORKDIR /build
COPY packages ./packages
COPY tools/validation-worker ./tools/validation-worker
COPY scripts/deploy/build-validation-workspace.mjs ./build-workspace.mjs
COPY tools/validation-worker/tsconfig.worker.json ./tsconfig.worker.json
RUN npm install --no-audit --no-fund --ignore-scripts --save-exact \
      typescript@6.0.3 @types/node@24 @playwright/test@1.62.1 playwright-core@1.62.1 three@0.180.0 \
    && npx tsc -p tsconfig.worker.json \
    && node build-workspace.mjs --root /build \
    && node -e "const v=require('playwright-core/package.json').version; if(v!=='1.62.1'){console.error('playwright-core drift: '+v);process.exit(1)}" \
    && test -f dist/tools/validation-worker/src/server.js \
    && test -f dist/packages/product-ui/src/client/physics/mechanics-workspace-runtime.js \
    && test -f dist/node_modules/@physicsos/physics-scene/src/index.js

FROM ${PLAYWRIGHT_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PHYSICSOS_VALIDATION_PORT=8099 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PHYSICSOS_FRAME_WORKSPACE=/app/dist
# `dist/` is the self-contained workspace: server.js and its siblings, the
# compiled viewport module, and node_modules/@physicsos/<pkg>.
COPY --from=build /build/node_modules ./node_modules
COPY --from=build /build/dist ./dist
COPY --from=build /build/tools/validation-worker/src/declarative-magnetic-renderer.mjs ./dist/tools/validation-worker/src/
COPY --from=build /build/tools/validation-worker/visual-studio/validate.mjs \
    /build/tools/validation-worker/visual-studio/frames.mjs \
    /build/tools/validation-worker/visual-studio/runner.mjs \
    /build/tools/validation-worker/visual-studio/shell.js \
    ./dist/tools/validation-worker/visual-studio/
COPY --from=build /build/packages/product-ui/src/client/experiments/visual-lesson-*.mjs ./dist/packages/product-ui/src/client/experiments/
# The official image ships `pwuser`; running as it keeps the Chromium sandbox.
USER pwuser
WORKDIR /app/dist
EXPOSE 8099
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8099/healthz',{headers:{authorization:'Bearer '+process.env.PHYSICSOS_VALIDATION_TOKEN}}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "tools/validation-worker/src/server.js"]
