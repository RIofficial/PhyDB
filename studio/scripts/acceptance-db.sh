#!/usr/bin/env bash
set -euo pipefail
umask 077
install=$(realpath "${1:?Pass the PostgreSQL 18.7 prefix with installed PhyDB extensions}")
base=$(realpath -m "${2:?Pass an unused private Linux data directory}")
port=${3:-55629}
[[ $port =~ ^[0-9]+$ && ! -e $base ]]
mkdir -p "$base"
user=$(id -un)
openssl rand -hex 24 > "$base/credential"
"$install/bin/initdb" -D "$base/data" --locale=C.UTF-8 --auth-local=trust --auth-host=scram-sha-256 --pwfile="$base/credential" > "$base/init.log"
"$install/bin/pg_ctl" -D "$base/data" -l "$base/server.log" -o "-k '$base' -p $port -c listen_addresses=127.0.0.1" -w start
export PGHOST=$base PGPORT=$port PGUSER=$user PGDATABASE=postgres
"$install/bin/createdb" studio_acceptance
"$install/bin/psql" -d studio_acceptance -X -v ON_ERROR_STOP=1 \
  -c 'CREATE EXTENSION phydb;' -c "CREATE EXTENSION phydb_evidence VERSION '1.15';"
printf '%s\n' 127.0.0.1 > "$base/host"
printf '%s\n' "$user" > "$base/user"
printf 'PostgreSQL acceptance database listening on %s:%s\n' 127.0.0.1 "$port"
