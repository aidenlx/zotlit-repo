#!/bin/sh
# Measures the newest next on each device, against the build of the last night that passed there.
# It judges the cells that have a baseline there: a cell without one has no band, so a night could say nothing about it.
# When all of them passed, the next night compares with this build. After an update of the system or WebView of a device,
# its nights end with 3 (no baseline) and keep their base until --store has added runs.
# It needs a checkout of its own, made once: wt switch --create reader-nightly --base origin/next --no-cd
# Install it in that checkout with one line:
#   (crontab -l 2>/dev/null; echo "0 3 * * * $PWD/packages/e2e/src/reader-bench/nightly.sh") | crontab -
set -eu
PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
root=$(cd "$(dirname "$0")/../../../.." && pwd)
cd "$root"
logs=$root/.scratch/reader-bench/nightly
mkdir -p "$logs"
exec >>"$logs/$(date +%F).log" 2>&1

if [ "$(git branch --show-current)" != reader-nightly ]; then
  echo "nightly: $root is not on the branch reader-nightly, so it stays as it is"
  exit 2
fi
git fetch --quiet origin next
git merge --quiet --ff-only origin/next
mise trust --quiet
mise run init
new=$(git rev-parse HEAD)

for device in iphone ipad pixel; do
  last=$logs/$device
  [ -f "$last" ] || echo "$new" >"$last"
  base=$(cat "$last")
  if mise run reader-bench -- --device "$device" --baselined --base "$base" --new . --wait 1m --settle 30; then
    echo "$new" >"$last"
  else
    echo "nightly: $device ended with $?"
  fi
done
