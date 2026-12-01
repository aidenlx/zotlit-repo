#!/bin/bash
set -euo pipefail

target=$1
version=$(sed -n 's/^export const OBSIDIAN_VERSION = "\(.*\)";/\1/p' "$(dirname "$0")/../src/obsidian-version.ts")
base="https://github.com/obsidianmd/obsidian-releases/releases/download/v$version"
mkdir -p "$target"

case "$(uname -s)" in
  Darwin)
    sha=e05c7e3e2262b14c965bb246dcb74a30fc9098bd669e42957c4d9f788d04fdf4
    curl --fail --silent --show-error --location --retry 5 --retry-all-errors --retry-max-time 300 "$base/Obsidian-$version.dmg" -o "$target/obsidian.dmg"
    echo "$sha  $target/obsidian.dmg" | shasum -a 256 -c - >&2
    hdiutil attach -nobrowse -readonly -mountpoint "$target/dmg" "$target/obsidian.dmg" >&2
    cp -R "$target/dmg/Obsidian.app" "$target/Obsidian.app"
    hdiutil detach "$target/dmg" >&2
    echo "$target/Obsidian.app/Contents/MacOS/Obsidian"
    ;;
  MINGW* | MSYS*)
    sha=218c7d30acc065355ce94719dd996d5e2a2347cde3811ea5dc29380583f02b58
    curl --fail --silent --show-error --location --retry 5 --retry-all-errors --retry-max-time 300 "$base/Obsidian-$version.exe" -o "$target/obsidian-setup.exe"
    echo "$sha  $target/obsidian-setup.exe" | sha256sum -c - >&2
    powershell -NoProfile -Command "Start-Process -Wait -FilePath '$(cygpath -w "$target/obsidian-setup.exe")' -ArgumentList '/S'"
    taskkill //IM Obsidian.exe //F >&2 || true
    exe=$(find "$(cygpath -u "$LOCALAPPDATA")/Programs" "$(cygpath -u "$PROGRAMFILES")" -maxdepth 3 -iname Obsidian.exe 2>/dev/null | head -n 1 || true)
    if [[ -z $exe ]]; then
      echo "The installer left no Obsidian.exe" >&2
      exit 1
    fi
    cygpath -w "$exe"
    ;;
  *)
    echo "The native End-to-end Run installs Obsidian on macOS and Windows" >&2
    exit 1
    ;;
esac
