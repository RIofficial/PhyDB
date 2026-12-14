#!/usr/bin/env bash
# PhyDB Server 1.0 — single-user instance, shared with the Community launcher.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
package=$PWD
action=${1:-menu}
if [[ $action == setup ]]; then export LC_ALL=C.UTF-8; fi
if [[ $action == menu ]]; then
  printf 'PhyDB Server 1.0\n1  Start / set up\n2  Status\n3  Stop\n> '
  read -r choice
  case $choice in 1) action=start;; 2) action=status;; 3) action=stop;; *) exit 1;; esac
fi
if [[ $action == version ]]; then echo 'PhyDB Server 1.0'; exit; fi
fail(){ echo "PHYDB_ERROR $1" >&2; exit 1; }
[[ $action =~ ^(status|start|stop|setup)$ ]] || fail invalid-action
# An optional, machine-local account selection for distributions that start as root.
if [[ $EUID == 0 && -n ${WSL_DISTRO_NAME:-} && -f wsl-user ]]; then
  account=$(tr -d '\r\n' < wsl-user)
  [[ $account =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$ ]] || fail unsupported-username
  [[ $(id -u "$account") -ge 1000 && $(id -u "$account") -lt 65534 ]] || fail need-regular-x64-user
  exec /usr/sbin/runuser -u "$account" -- /bin/bash ./server.sh "$action"
fi
[[ $EUID != 0 && $(uname -m) == x86_64 ]] || fail need-regular-x64-user
[[ $(id -un) =~ ^[a-zA-Z0-9_.-]+$ ]] || fail unsupported-username
instance=${PHYDB_INSTANCE:-main}
[[ $instance =~ ^[a-zA-Z0-9_-]{1,40}$ ]] || fail invalid-instance
home=$HOME/.local/share/phydb/server-1/$instance
[[ $home =~ ^/[a-zA-Z0-9_./-]+$ && ${#home} -lt 92 ]] || fail unsupported-home
mkdir -p "$home"
chmod 700 "$home"
exec 9>"$home/control.lock"
flock -w 15 9 || fail busy
data=$home/data
port=55483
[[ ! -f $home/port ]] || read -r port < "$home/port"
[[ $port == 55483 ]] || fail invalid-port
for key in $(compgen -e | grep '^PG' || :); do unset "$key"; done
unset LD_PRELOAD PSQLRC
runtime=$home/runtime
export LD_LIBRARY_PATH="$runtime/lib:$runtime/lib/postgresql"
bin=$runtime/bin
state(){ echo "PHYDB $1 $port"; if [[ -t 1 ]]; then echo "PhyDB Server 1.0  |  127.0.0.1:$port  |  database: phydb  |  user: phydb"; fi; }
running(){ [[ -f $data/postmaster.pid && -x $bin/pg_ctl ]] && "$bin/pg_ctl" -D "$data" status >/dev/null; }
stop(){ "$bin/pg_ctl" -D "$data" -m fast -w stop >> "$home/service.log" 2>&1 9>&-; }
if [[ $action == status ]]; then
  if running; then state running; elif [[ -f $home/ready ]]; then state stopped; elif [[ -e $data ]]; then fail incomplete; else state new; fi
  exit
fi
if [[ $action == stop ]]; then
  if running; then stop || fail stop-failed; fi
  state stopped; exit
fi
if [[ -f $home/ready ]]; then
  [[ $action != setup ]] || fail already-initialized
  [[ -f $data/PG_VERSION && -x $bin/pg_ctl ]] || fail missing-runtime
  if running; then state running; exit; fi
else
  [[ ! -e $data ]] || fail incomplete
  if [[ -t 0 ]]; then
    IFS= read -r -s -p 'Choose a local password (12+ characters): ' password; echo
    IFS= read -r -s -p 'Confirm password: ' check; echo
    [[ $password == "$check" ]] || fail mismatch
    unset check
  else
    [[ $action == setup ]] || fail setup-required
    IFS= read -r password || fail missing-password
  fi
  [[ ${#password} -ge 12 && ${#password} -le 128 && $password != *$'\r'* ]] || fail invalid-password
  sha256sum -c --status SHA256SUMS || fail damaged-package
  if [[ ! -d $runtime ]]; then
    tmp=$(mktemp -d "$home/unpack.XXXXXXXX")
    tar --no-same-owner -xzf engine.tgz -C "$tmp"
    mv "$tmp" "$runtime"
  fi
  "$bin/postgres" --version >> "$home/service.log" 2>&1 || fail missing-library
  export PGUSER=phydb_owner PGHOST=$home PGPORT=$port PGDATABASE=postgres
  "$bin/initdb" -D "$data" --locale=C.UTF-8 -U "$PGUSER" --auth-host=scram-sha-256 --auth-local=peer >> "$home/service.log" 2>&1 || fail init-failed
  printf 'phydb_local %s phydb_owner\n' "$(id -un)" > "$data/pg_ident.conf"
  printf 'local all phydb_owner peer map=phydb_local\nhost phydb phydb 127.0.0.1/32 scram-sha-256\n' > "$data/pg_hba.conf"
  printf "\nlisten_addresses = '127.0.0.1'\nport = %s\nunix_socket_directories = '%s'\ncluster_name = 'PhyDB Server 1.0'\n" "$port" "$home" >> "$data/postgresql.conf"
  trap 'if running; then stop || :; fi' EXIT
  "$bin/pg_ctl" -D "$data" -l "$home/server.log" -o "-c listen_addresses=''" -w start >> "$home/service.log" 2>&1 9>&- || fail init-start
  "$bin/psql" -X -v ON_ERROR_STOP=1 -f "$package/initialize.sql" >> "$home/service.log" 2>&1 || fail init-schema
  PHYDB_NEW_SECRET="$password" "$bin/psql" -X -v ON_ERROR_STOP=1 >> "$home/service.log" 2>&1 <<'SQL' || fail init-password
SET log_statement='none';
SET log_min_error_statement='panic';
\getenv secret PHYDB_NEW_SECRET
ALTER ROLE phydb PASSWORD :'secret';
SQL
  unset password
  stop
  trap - EXIT
  echo "$port" > "$home/port"
  echo 'PhyDB Server 1.0' > "$home/ready"
fi
"$bin/pg_ctl" -D "$data" -l "$home/server.log" -w start >> "$home/service.log" 2>&1 9>&- || fail start-failed
state running
