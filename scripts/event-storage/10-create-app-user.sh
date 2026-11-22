#!/usr/bin/env bash
# Executed once by the PostgreSQL official entrypoint on an empty data volume.
set -Eeuo pipefail
set +x

careDeskPassword="$(cat /run/secrets/postgres-app-password)"
if [[ ! "$careDeskPassword" =~ ^[a-f0-9]{64}$ ]]; then
  printf 'Invalid CareDesk application password file.\n' >&2
  exit 1
fi

# The secret is sent through stdin, never as an argument. Disable statement
# logging in this bootstrap session before the password-bearing statement.
{
  printf "SET log_statement = 'none';\nSET log_min_error_statement = 'panic';\n"
  printf "CREATE ROLE caredesk WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '%s';\n" "$careDeskPassword"
  printf 'CREATE DATABASE caredesk OWNER caredesk;\n'
  printf 'REVOKE ALL ON DATABASE caredesk FROM PUBLIC;\n'
} | psql --no-psqlrc --quiet --username postgres --dbname postgres --set ON_ERROR_STOP=1
unset careDeskPassword
