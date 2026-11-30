ARG NODE_BASE_IMAGE=node:24.13.1-bookworm-slim
FROM ${NODE_BASE_IMAGE}

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && groupadd --gid 999 physicsos \
    && useradd --system --uid 999 --gid 999 --no-create-home physicsos
COPY src/ ./src/

USER 999:999
ENV NODE_ENV=production \
    PHYSICSOS_PI_HOST=0.0.0.0 \
    PHYSICSOS_PI_PORT=8100
EXPOSE 8100
CMD ["node", "src/server.mjs"]
