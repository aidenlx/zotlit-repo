#!/usr/bin/env bash
set -euo pipefail
dockerfile=packages/e2e/container/Dockerfile
sha=$(grep -oE "[0-9a-f]{64}  /opt/obsidian/resources/obsidian\.asar" "$dockerfile" | cut -d " " -f 1) || true
if ! [[ $sha =~ ^[0-9a-f]{64}$ ]]; then
  echo "::error::$dockerfile must hold the SHA-256 of the Obsidian archive once, as \"<64 hex characters>  /opt/obsidian/resources/obsidian.asar\"." >&2
  exit 1
fi
echo "$sha"
