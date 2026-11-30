# syntax=docker/dockerfile:1.7
ARG NODE_IMAGE=node:24.7.0-bookworm-slim
FROM ${NODE_IMAGE}
ENV CI=true \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:${PATH} \
    NODE_OPTIONS=--dns-result-order=ipv4first
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates git python3 \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global pnpm@11.9.0
WORKDIR /workspace
LABEL physicsos.role=product-development-builder
CMD ["sleep", "infinity"]
