FROM ghcr.io/astral-sh/uv:0.10.12@sha256:72ab0aeb448090480ccabb99fb5f52b0dc3c71923bffb5e2e26517a1c27b7fec AS uv
FROM public.ecr.aws/docker/library/python:3.12.13-slim-bookworm@sha256:4766d8b510c428e595d74b9cc5bbb2fae8e26316fffb4adc89908d79aacd58a2 AS python-base

ENV PATH="/opt/venv/bin:${PATH}" \
    PYTHONPATH="/app/src" \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
WORKDIR /app

FROM python-base AS runtime-deps
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy \
    UV_BUILD_CONSTRAINT=/tmp/build-constraints.txt
COPY pyproject.toml uv.lock ./

# The lock covers installed dependencies. Pin the isolated builders for jieba too.
RUN printf '%s\n' \
    'hatchling==1.27.0' 'packaging==25.0' 'pathspec==0.12.1' 'pluggy==1.6.0' \
    'trove-classifiers==2025.3.19.19' 'setuptools==80.9.0' 'wheel==0.45.1' > "$UV_BUILD_CONSTRAINT"
RUN --mount=type=cache,target=/root/.cache/uv \
    uv export --locked --no-dev --no-emit-project --output-file /tmp/runtime-requirements.txt \
    && uv venv /opt/venv \
    && uv pip sync --python /opt/venv/bin/python --require-hashes /tmp/runtime-requirements.txt

FROM runtime-deps AS verify-deps
RUN --mount=type=cache,target=/root/.cache/uv \
    uv export --locked --group dev --no-emit-project --output-file /tmp/verify-requirements.txt \
    && uv pip install --python /opt/venv/bin/python --no-deps --require-hashes -r /tmp/verify-requirements.txt

FROM python-base AS service
RUN groupadd --gid 999 physicsos \
    && useradd --system --uid 999 --gid 999 --create-home --no-log-init physicsos

FROM service AS verify
COPY --from=verify-deps /opt/venv /opt/venv
COPY alembic.ini pyproject.toml ./
COPY migrations ./migrations
COPY src ./src
COPY tests ./tests
USER 999:999
CMD ["python", "-m", "pytest", "-q", "-p", "no:cacheprovider"]

FROM service AS runtime
COPY --from=runtime-deps /opt/venv /opt/venv
COPY alembic.ini ./
COPY migrations ./migrations
COPY src ./src
USER 999:999
# The same image can run the worker with python -m physicsos_api.agent.worker.
CMD ["uvicorn", "physicsos_api.app:app", "--host", "0.0.0.0", "--port", "8000"]
