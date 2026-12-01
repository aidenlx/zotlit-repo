#!/usr/bin/env bash
set -euo pipefail
url=$1
target=$2
curl --fail --silent --show-error --location --retry 5 --retry-all-errors --retry-max-time 300 --output "$target.gz" "$url"
gunzip --force "$target.gz"
