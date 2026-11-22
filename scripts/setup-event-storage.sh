#!/usr/bin/env bash
# Prepare local, TLS-protected event storage. This does not start services.
set -Eeuo pipefail
umask 077

trap 'printf "CareDesk storage setup stopped at line %s. No secrets were printed.\n" "$LINENO" >&2' ERR

if [[ "$(uname -s)" != Linux ]]; then
  printf 'Run this script in the Linux AWS Session Manager terminal.\n' >&2
  exit 1
fi
if [[ $# -gt 1 ]]; then
  printf 'Usage: bash scripts/setup-event-storage.sh [private-output-directory]\n' >&2
  exit 1
fi
for careDeskCommand in python3 openssl; do
  if ! command -v "$careDeskCommand" >/dev/null 2>&1; then
    printf 'Required command is missing: %s\n' "$careDeskCommand" >&2
    exit 1
  fi
done

careDeskRoot="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
careDeskOutput="$(python3 -c 'import os,sys; print(os.path.abspath(os.path.expanduser(sys.argv[1])))' "${1:-$HOME/.local/share/caredesk-event}")"
careDeskHelper="$careDeskRoot/scripts/event-storage/manage.py"
careDeskCompose="$careDeskRoot/docker-compose.event.yml"
careDeskSudo=()
if [[ "$(id -u)" != 0 ]]; then
  sudo -n true
  careDeskSudo=(sudo -n)
fi
careDeskDocker=("${careDeskSudo[@]}" docker)
"${careDeskDocker[@]}" info --format '{{.ServerVersion}}' >/dev/null

if [[ -e "$careDeskOutput" || -L "$careDeskOutput" ]]; then
  "${careDeskSudo[@]}" python3 "$careDeskHelper" verify "$careDeskOutput" "$careDeskCompose"
  printf 'Existing CareDesk event storage configuration verified; secrets and certificates preserved.\n'
  printf 'Configuration directory: %s\n' "$careDeskOutput"
  exit 0
fi

if [[ ! -f "$careDeskCompose" ]]; then
  printf 'Missing docker-compose.event.yml. Use the complete event storage update.\n' >&2
  exit 1
fi
if ! "${careDeskDocker[@]}" image inspect caredesk:event-no-rds --format '{{.Id}}' >/dev/null 2>&1; then
  printf 'Build the CareDesk image tagged caredesk:event-no-rds before storage setup.\n' >&2
  exit 1
fi

careDeskPostgresTag='postgres:17.12-bookworm'
careDeskRedisTag='redis:7.4.12-bookworm'
"${careDeskDocker[@]}" pull "$careDeskPostgresTag"
"${careDeskDocker[@]}" pull "$careDeskRedisTag"
careDeskPostgresImage="$("${careDeskDocker[@]}" image inspect "$careDeskPostgresTag" --format '{{index .RepoDigests 0}}')"
careDeskRedisImage="$("${careDeskDocker[@]}" image inspect "$careDeskRedisTag" --format '{{index .RepoDigests 0}}')"
if [[ ! "$careDeskPostgresImage" =~ ^(docker\.io/library/)?postgres@sha256:[a-f0-9]{64}$ ]] ||
   [[ ! "$careDeskRedisImage" =~ ^(docker\.io/library/)?redis@sha256:[a-f0-9]{64}$ ]]; then
  printf 'Docker did not return the expected official-image digests. Nothing was configured.\n' >&2
  exit 1
fi

# These disposable containers run only id, with networking disabled. They do
# not start PostgreSQL or Redis and avoid assumptions about image UID/GID values.
careDeskPostgresUid="$("${careDeskDocker[@]}" run --rm --network none --read-only --entrypoint id "$careDeskPostgresImage" -u postgres)"
careDeskPostgresGid="$("${careDeskDocker[@]}" run --rm --network none --read-only --entrypoint id "$careDeskPostgresImage" -g postgres)"
careDeskRedisUid="$("${careDeskDocker[@]}" run --rm --network none --read-only --entrypoint id "$careDeskRedisImage" -u redis)"
careDeskRedisGid="$("${careDeskDocker[@]}" run --rm --network none --read-only --entrypoint id "$careDeskRedisImage" -g redis)"
for careDeskId in "$careDeskPostgresUid" "$careDeskPostgresGid" "$careDeskRedisUid" "$careDeskRedisGid"; do
  if [[ ! "$careDeskId" =~ ^[0-9]+$ || "$careDeskId" == 0 ]]; then
    printf 'Expected non-root service identities in the official images.\n' >&2
    exit 1
  fi
done

mkdir -p -- "$(dirname -- "$careDeskOutput")"
"${careDeskSudo[@]}" python3 "$careDeskHelper" create \
  "$careDeskOutput" "$careDeskCompose" \
  "$careDeskPostgresImage" "$careDeskRedisImage" \
  "$(id -u)" "$(id -g)" \
  "$careDeskPostgresUid" "$careDeskPostgresGid" \
  "$careDeskRedisUid" "$careDeskRedisGid"

printf 'CareDesk event storage configuration prepared. No database service was started.\n'
printf 'Configuration directory: %s\n' "$careDeskOutput"
printf 'Passwords remain in private files; image digests are pinned in images.env.\n'
