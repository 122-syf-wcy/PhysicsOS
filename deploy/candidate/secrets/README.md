# Candidate Environment Secrets

Do not commit any secret files here. All secret files on host must be private regular files (`chmod 0600` or stricter).

Generate required candidate secret files (run on the candidate host):

```sh
umask 077
mkdir -p deploy/candidate/secrets
openssl rand -hex 24 > deploy/candidate/secrets/pg_password
PG_PASS=$(cat deploy/candidate/secrets/pg_password)
printf 'postgresql+asyncpg://physicsos:%s@pg:5432/physicsos\n' "$PG_PASS" > deploy/candidate/secrets/database_url
cp deploy/candidate/secrets/database_url deploy/candidate/secrets/legacy_database_url
openssl rand -hex 32 > deploy/candidate/secrets/physics_runtime_token
openssl rand -hex 32 > deploy/candidate/secrets/owner_status_token
openssl rand -hex 32 > deploy/candidate/secrets/model_api_key
chmod 0600 deploy/candidate/secrets/*
```

Pi v1 candidate mode (`PHYSICSOS_CANDIDATE_PI=1`) also needs independent `pi_service_token`
and `pi_ticket_key` files. Generate each with `openssl rand -hex 32`, keep them outside Git,
and set `999:999` ownership and mode `0400` as for the other mounted files. Only the service
token is mounted in the Pi container; the API and worker also need the separate signing key.
Do not reuse a production credential for this candidate. Preserve both files when taking down
and reopening the same candidate with in-flight runs.
