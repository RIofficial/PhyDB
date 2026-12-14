#!/usr/bin/env bash
set -euo pipefail
prefix=$(realpath "$1")
copyright=$(realpath "$2")
out=$(realpath -m "$3")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$out" "$work/bin" "$work/lib"
cd "$prefix"
test "$(bin/pg_config --version)" = "PostgreSQL 18.7"
test -f share/postgresql/extension/phydb_evidence--1.14--1.15.sql
cp -a bin/{postgres,pg_ctl,psql,initdb,createdb,pg_dump,pg_restore,pg_isready} "$work/bin/"
cp -a lib/postgresql lib/libpq.so* "$work/lib/"
cp -a share "$work/"
cp "$copyright" "$work/COPYRIGHT"
cp "$copyright" "$out/THIRD-PARTY-NOTICES.txt"
cd "$work"
export LD_LIBRARY_PATH="$work/lib:$work/lib/postgresql"
for binary in bin/* lib/postgresql/phydb*.so; do
  if ldd "$binary" | grep -E 'not found|/home/[^/]+/(stage85|phydb-study\.)'; then exit 1; fi
done
tar --sort=name --owner=0 --group=0 -czf "$out/engine.tgz" bin lib share COPYRIGHT
cd "$out"
sha256sum engine.tgz > SHA256SUMS
