#!/usr/bin/env bash
set -euo pipefail
studio=$(realpath "$1")
server=$(realpath "$2")
out=$(realpath -m "$3")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$out"
name=PhyDB-Community-1.0.0
cp -a "$studio" "$work/$name"
cd "$work/$name"
mv phydb-studio phydb-community
cp -a "$server" resources/Server
cp resources/README.md .
mkdir -p resources/Backup-Tools
tools="$PWD/resources/Backup-Tools"
tar -xf "$server/engine.tgz" -C "$tools" bin/pg_dump bin/pg_restore lib/libpq.so.5 lib/libpq.so.5.18 COPYRIGHT
for tool in pg_dump pg_restore; do
  cat > "$tools/$tool" <<'TOOL'
#!/usr/bin/env bash
base=$(dirname "$(realpath "$0")")
export LD_LIBRARY_PATH="$base/lib"
exec "$base/bin/$(basename "$0")" "$@"
TOOL
  chmod +x "$tools/$tool"
  "$tools/$tool" --version
done
chmod +x resources/Server/server.sh
cd "$work"
tar -czf "$out/$name-linux-x64.tar.gz" "$name"
