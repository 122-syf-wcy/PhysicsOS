#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
COMPOSE_FILE="$SCRIPT_DIR/compose.candidate.yml"
SECRETS_DIR="$SCRIPT_DIR/secrets"
CANDIDATE_STATE_DIR=${PHYSICSOS_CANDIDATE_STATE_DIR:-/opt/physicsos-candidate}
DUMPS_DIR="$CANDIDATE_STATE_DIR/dumps"
REPORTS_DIR="$CANDIDATE_STATE_DIR/reports"
PROD_PROJECT_DIR=${PHYSICSOS_PROD_DIR:-/opt/physicsos}
PG_PORT=${PHYSICSOS_CANDIDATE_PG_PORT:-15432}
API_PORT=${PHYSICSOS_CANDIDATE_API_PORT:-18000}
PHYSICS_PORT=${PHYSICSOS_CANDIDATE_PHYSICS_PORT:-18098}

compose() {
  local args=(-f "$COMPOSE_FILE")
  if [[ ${PHYSICSOS_CANDIDATE_PI:-0} == 1 ]]; then
    args+=(-f "$SCRIPT_DIR/compose.pi.yml")
  fi
  docker compose "${args[@]}" "$@"
}

require_secrets() {
  local missing=0
  local files=(pg_password database_url legacy_database_url physics_runtime_token owner_status_token model_api_key)
  if [[ ${PHYSICSOS_CANDIDATE_PI:-0} == 1 ]]; then
    files+=(pi_service_token pi_ticket_key)
  fi
  for name in "${files[@]}"; do
    if [[ ! -s "$SECRETS_DIR/$name" ]]; then
      printf 'candidate.sh: missing secret file %s (see %s/README.md)\n' "$SECRETS_DIR/$name" "$SECRETS_DIR" >&2
      missing=1
    fi
  done
  if ((missing)); then
    exit 1
  fi
  if [[ $(id -u) -eq 0 ]]; then
    chmod 0700 "$SECRETS_DIR"
    for name in "${files[@]}"; do
      chown 999:999 "$SECRETS_DIR/$name"
      chmod 0400 "$SECRETS_DIR/$name"
    done
  fi
}

cmd_up() {
  require_secrets
  compose up -d --build
}

cmd_down() {
  compose down
}

cmd_snapshot_and_restore() {
  require_secrets
  umask 077
  install -d -m 0700 "$DUMPS_DIR"
  local stamp partial dump
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  partial="$DUMPS_DIR/$stamp.dump.partial"
  dump="$DUMPS_DIR/$stamp.dump"
  trap 'rm -f -- "$partial"' RETURN

  local t_start t_end
  t_start=$(date +%s)
  printf '[candidate] capturing online read-only pg_dump from %s -> %s\n' "$PROD_PROJECT_DIR" "$dump"
  docker compose --project-directory "$PROD_PROJECT_DIR" exec -T postgres sh -c '
    PGPASSWORD="$(cat /run/secrets/postgres_password)" exec pg_dump \
      --username="$POSTGRES_USER" \
      --dbname="$POSTGRES_DB" \
      --format=custom \
      --no-owner \
      --no-acl
  ' >"$partial"
  chmod 0600 "$partial"
  if [[ ! -s "$partial" ]]; then
    printf 'candidate.sh: online pg_dump produced empty file\n' >&2
    exit 1
  fi

  t_end=$(date +%s)
  printf '[candidate] pg_dump completed in %ds (%s)\n' "$((t_end - t_start))" "$(ls -lh "$partial" | awk '{print $5}')"

  printf '[candidate] verifying dump TOC inside candidate pg container...\n'
  if ! compose exec -T pg pg_restore --list <"$partial" >/dev/null; then
    printf 'candidate.sh: pg_restore --list failed on %s\n' "$partial" >&2
    exit 1
  fi
  mv "$partial" "$dump"
  chmod 0600 "$dump"

  printf '[candidate] preparing candidate pg roles and pgvector extension...\n'
  compose exec -T pg psql -v ON_ERROR_STOP=1 -U physicsos -d physicsos <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'physicsos') THEN
    CREATE ROLE physicsos NOLOGIN;
  END IF;
END
$$;
CREATE EXTENSION IF NOT EXISTS vector;
SQL

  printf '[candidate] restoring %s into candidate pg...\n' "$dump"
  compose exec -T pg pg_restore --no-owner --no-acl -U physicsos -d physicsos <"$dump"

  printf '[candidate] physicsos schema table count:\n'
  compose exec -T pg psql -At -U physicsos -d physicsos -c \
    "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'physicsos';"

  # Retain only the latest 2 dumps.
  local count=0 old
  while IFS= read -r old; do
    count=$((count + 1))
    if ((count > 2)); then
      rm -f -- "$old"
    fi
  done < <(ls -1t "$DUMPS_DIR"/*.dump 2>/dev/null || true)
}

cmd_migrate() {
  require_secrets
  compose exec -T api alembic upgrade head
  compose exec -T api alembic current
}

cmd_reconcile() {
  require_secrets
  install -d -m 0700 "$REPORTS_DIR"
  compose exec -T api python -m physicsos_api.legacy.cli etl \
    --domain framework-probe \
    --report /tmp/framework-probe-etl.md
  compose exec -T api python -m physicsos_api.legacy.cli reconcile \
    --domain framework-probe \
    --report /tmp/framework-probe-reconcile.md
  compose cp api:/tmp/framework-probe-etl.md "$REPORTS_DIR/framework-probe-etl.md"
  compose cp api:/tmp/framework-probe-etl.json "$REPORTS_DIR/framework-probe-etl.json"
  compose cp api:/tmp/framework-probe-reconcile.md "$REPORTS_DIR/framework-probe-reconcile.md"
  compose cp api:/tmp/framework-probe-reconcile.json "$REPORTS_DIR/framework-probe-reconcile.json"
  chmod 0600 "$REPORTS_DIR"/framework-probe-*
  cat "$REPORTS_DIR/framework-probe-reconcile.md"
}

cmd_status() {
  require_secrets
  compose ps
  compose exec -T api alembic current || true
  printf 'healthz: '
  curl -sf "http://127.0.0.1:$API_PORT/healthz" && printf '\n' || printf 'FAIL\n'
  printf 'readyz: '
  curl -sf "http://127.0.0.1:$API_PORT/readyz" && printf '\n' || printf 'FAIL\n'
  printf 'physics capabilities: '
  local token
  token=$(tr -d '\r\n' <"$SECRETS_DIR/physics_runtime_token")
  curl -sf -H "Authorization: Bearer $token" "http://127.0.0.1:$PHYSICS_PORT/physics/v1/capabilities" \
    | head -c 400 && printf '\n' || printf 'FAIL\n'
}

usage() {
  printf 'Usage: %s {up|down|snapshot-and-restore|migrate|reconcile|status}\n' "$0" >&2
  exit 2
}

case "${1:-}" in
  up) cmd_up ;;
  down) cmd_down ;;
  snapshot-and-restore) cmd_snapshot_and_restore ;;
  migrate) cmd_migrate ;;
  reconcile) cmd_reconcile ;;
  status) cmd_status ;;
  *) usage ;;
esac
