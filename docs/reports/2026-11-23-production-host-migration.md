# Production host migration (2026-11-22)

The production Web system and official website now run on `38.76.190.166`. Both DNS A records point there; host Nginx terminates TLS with the transferred certificates and proxies the unchanged Compose app image to loopback port 3080. TLS verification and real-browser loading passed for both domains.

The production checkout is `52807cf17afaf720e048f96f3596e58c58050e12`, with Harness submodule `477b4f420553e8a52c2fbccc464d7561b239c443`. The running app image is `sha256:0504c123652350f74cb197c75086019505d4b730dbc132f2249f2c0beef0066f`. The five Compose services are `app`, `postgres`, `redis`, `searxng`, and `validation-worker`; all are healthy. The new host is Ubuntu 24.04 amd64 with Docker Engine 29.10 and Compose 5.8. The host OS does not need Node.js.

## Data and recovery

A coordinated final snapshot was captured on the old host with the app stopped, Redis saved and stopped, and the PostgreSQL advisory writer lease verified empty. PostgreSQL restore counts matched across 123 tables, the application volume contains 222 session files, and the Redis archive passed integrity verification. The same snapshot was encrypted as a full `.pbackup` at `/opt/physicsos/backups/full/physicsos-20261122T212530762Z.pbackup`; its SHA-256 is `26195b4329fab8b05cffec2cb1e6d56b3de9c941d73017e75c8280e8d6bf4fe3`.

`restore-full.mjs` restored that artifact into a separate, internal-only Compose project. Its report verified all PostgreSQL table counts, all 222 sessions, and decryption of all four stored model-provider keys. After verification, the isolated containers, volumes, and extracted plaintext secret files were removed; the report remains at `/var/lib/physicsos-drills/migration-20261122.restore-report.json`. The permanent backup decryption key is stored outside Git on the Mac at `/Users/dongsiwei/.config/physicsos/backup.key` and on the server at `/etc/physicsos/backup.key`; file contents must never be printed or committed.

An encrypted full-backup cron is installed for 02:15 host time through `server-node.sh`; Fail2ban protects SSH, log rotation is installed, Certbot renewal is enabled, and the Nginx security-header script passed `nginx -t`. The first `.pbackup` was restored successfully. The old host `107.151.246.59` has its app stopped, while its production PostgreSQL/Redis and original data volumes are preserved as a rollback point; do not direct traffic back to it without a forward data-sync plan because the new host has accepted writes.

## Release scope

This migration deliberately kept the existing production code and database schema; it did not publish local Android handoff, workbench, generator-budget, or lightweight product-runtime changes. The independent Web/API/validation-worker architecture remains a separate, incomplete T10/T11 release and is not the running product runtime.

The migration surfaced a pre-existing startup behavior in the Harness `learning-host`: startup synchronously replayed owned Session usage history before registering its learning and canvas routes. Consequently `/readyz` could be healthy while product routes were temporarily absent after app restart. An overlay-only background-replay fix now has focused unit coverage, but the source was not included in the production image. Keep the route check in release acceptance until that fix is committed from a frozen source revision, built as a candidate, and deployed.
