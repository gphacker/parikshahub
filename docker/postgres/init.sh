#!/bin/sh
# Postgres first-start initialisation: roles, then the same per-service schemas in ph and ph_test.
set -eu
run() { psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" "$@"; }
run --dbname ph -f /initdb-sql/roles.sql
run --dbname ph -c 'CREATE DATABASE ph_test'
for db in ph ph_test; do run --dbname "$db" -f /initdb-sql/schemas.sql; done
