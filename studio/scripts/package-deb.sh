#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

out=$(realpath "${1:-release}")
app="$out/linux-unpacked"
[[ -x "$app/phydb-studio" && -f "$app/resources/app.asar" ]] || {
  printf '%s\n' 'Build the Linux x64 application before creating the DEB.' >&2
  exit 1
}
version=$(node -p 'require("./package.json").version')
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT

install -d "$root/DEBIAN" "$root/opt/PhyDB Studio" "$root/usr/share/applications" "$root/usr/share/icons/hicolor/256x256/apps"
cp -a "$app/." "$root/opt/PhyDB Studio/"
chmod 4755 "$root/opt/PhyDB Studio/chrome-sandbox"
install -m 644 assets/studio.png "$root/usr/share/icons/hicolor/256x256/apps/phydb-studio.png"
cat > "$root/usr/share/applications/phydb-studio.desktop" <<'DESKTOP'
[Desktop Entry]
Name=PhyDB Studio
Comment=PhyDB database workbench
Comment[zh_CN]=PhyDB 数据库工作台
Comment[ja]=PhyDB のデータベースワークベンチ
Exec="/opt/PhyDB Studio/phydb-studio"
Icon=phydb-studio
StartupWMClass=phydb-studio
Terminal=false
Type=Application
Categories=Development;Database;
DESKTOP
cat > "$root/DEBIAN/control" <<EOF
Package: phydb-studio
Version: $version
Architecture: amd64
Section: devel
Priority: optional
Maintainer: PhyDB Studio <maintainers@phydb.invalid>
Depends: libgtk-3-0 | libgtk-3-0t64, libnotify4, libnss3, libxss1, libxtst6, xdg-utils, libatspi2.0-0 | libatspi2.0-0t64, libuuid1, libgbm1, libasound2 | libasound2t64, fonts-noto-cjk
Description: PhyDB desktop workbench
 SQL editor, physical-model solving, and Format-83 evidence verification.
EOF
dpkg-deb --root-owner-group -Zgzip -z3 --build "$root" "$out/PhyDB-Studio-$version-linux-amd64.deb"
