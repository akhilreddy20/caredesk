#!/usr/bin/env bash
# Operate only the event Compose project prepared by setup-event-storage.sh.
set -Eeuo pipefail

careDeskEventDir="${CAREDESK_EVENT_DIR:-${HOME}/.local/share/caredesk-event}"
careDeskOperation="${1:-status}"
careDeskRoot="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"

for careDeskFile in compose.yml images.env local.env state.json; do
  if [[ ! -f "$careDeskEventDir/$careDeskFile" || -L "$careDeskEventDir/$careDeskFile" ]]; then
    printf 'Event setup is incomplete. Run scripts/setup-event-storage.sh first.\n' >&2
    exit 1
  fi
done

careDeskSudo=(sudo -n)
if [[ "$(id -u)" == 0 ]]; then careDeskSudo=(); fi
careDeskDocker=("${careDeskSudo[@]}" docker)
"${careDeskDocker[@]}" info >/dev/null
careDeskCompose=("${careDeskDocker[@]}" compose --env-file "$careDeskEventDir/images.env" -f "$careDeskEventDir/compose.yml")

# Recheck private-file integrity before creating or using storage connections.
# Stopping services remains possible even if a certificate has expired.
case "$careDeskOperation" in
  start|migrate|verify)
    "${careDeskSudo[@]}" python3 "$careDeskRoot/scripts/event-storage/manage.py" verify \
      "$careDeskEventDir" "$careDeskRoot/docker-compose.event.yml"
    ;;
esac

case "$careDeskOperation" in
  start)
    "${careDeskCompose[@]}" config --quiet
    "${careDeskCompose[@]}" up -d --wait --wait-timeout 120 postgres redis
    "${careDeskCompose[@]}" ps
    ;;
  migrate)
    "${careDeskCompose[@]}" run --rm --no-deps migrate
    ;;
  verify)
    "${careDeskCompose[@]}" run --rm --no-deps verify
    for careDeskService in postgres redis; do
      careDeskContainer="$("${careDeskCompose[@]}" ps -q "$careDeskService")"
      [[ -n "$careDeskContainer" ]] || { printf '%s is not running.\n' "$careDeskService" >&2; exit 1; }
      careDeskBindings="$("${careDeskDocker[@]}" inspect --format '{{json .HostConfig.PortBindings}}' "$careDeskContainer")"
      if [[ "$careDeskBindings" != '{}' && "$careDeskBindings" != 'null' ]]; then
        printf 'FAIL: %s has a published host port.\n' "$careDeskService" >&2
        exit 1
      fi
      printf 'PASS: %s has no published host ports.\n' "$careDeskService"
    done
    ;;
  status)
    "${careDeskCompose[@]}" ps
    ;;
  stop)
    "${careDeskCompose[@]}" --profile app stop
    printf 'Event containers stopped; named data volumes and private configuration retained.\n'
    ;;
  *)
    printf 'Usage: bash scripts/event-storage-run.sh {start|migrate|verify|status|stop}\n' >&2
    exit 2
    ;;
esac
