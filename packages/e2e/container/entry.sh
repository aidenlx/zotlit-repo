#!/bin/bash
set -euo pipefail

make_home() {
  mkdir -m 700 "$HOME"
  git config --global --add safe.directory "$PWD"
  mkdir -p "$HOME/.cache/zotlit" /pnpm-store/pinned-files
  ln -s /pnpm-store/pinned-files "$HOME/.cache/zotlit/pinned-files"
}
make_home

step=source
host_results=${ZOTLIT_E2E_HOST_RESULTS:-$ZOTLIT_E2E_RESULTS}
exec 3>&2
trap 'if [[ -r /sys/fs/cgroup/memory.peak ]]; then cat /sys/fs/cgroup/memory.peak >"$ZOTLIT_E2E_RESULTS/memory-peak.bytes"; fi' EXIT
trap 'code=$?
  if [[ $step != run || ! -f "$ZOTLIT_E2E_RESULTS/results.json" ]]; then
    printf "Run Container failed at %s (exit %s). See %s/%s.log\n" "$step" "$code" "$host_results" "$step" >&3
  fi
  exit "$code"' ERR

{
  cat >/tmp/files
  # The worktree volume keeps node_modules of the last run. Remove its other files and folders.
  rm -rf .git
  find . -mindepth 1 -name node_modules -prune -o ! -type d -print0 | xargs -0r rm -f
  find . -mindepth 1 -name node_modules -prune -o -type d -print0 | sort -rz | xargs -0r rmdir --ignore-fail-on-non-empty
  tar --create --directory=/source --no-recursion --null --files-from=/tmp/files |
    tar --extract --no-same-owner
  # A link and not TURBO_CACHE_DIR: Turbo filters the environment of a journey, and a journey can start turbo.
  mkdir .turbo
  ln -s /turbo-cache .turbo/cache
  git init -q
  # Supply the copied files to Turbo and the bundle freshness check.
  git -c core.compression=0 add -f --pathspec-from-file=/tmp/files --pathspec-file-nul
  # After git add, so that the index and the digest of the walk keep the committed file. This one lets Turbo cache the dev builds of the apps.
  echo '{ "extends": ["//"], "tasks": {} }' >packages/dev-vault-build/turbo.json
  # The system trash refuses a file on the worktree volume, so the vaults in .scratch live on the container's own file system.
  mkdir /workspace/.scratch
  ln -s /workspace/.scratch .scratch
} 2>"$ZOTLIT_E2E_RESULTS/source.log"

step=install
pnpm install --frozen-lockfile --prefer-offline --store-dir=/pnpm-store 2>&1 |
  tee "$ZOTLIT_E2E_RESULTS/install.log"

step=display
mkdir -m 700 "$XDG_RUNTIME_DIR"
Xvfb "$DISPLAY" -screen 0 1280x1024x24 -noreset >"$ZOTLIT_E2E_RESULTS/display.log" 2>&1 &
for ((attempt=0; attempt<100; attempt++)); do
  if xwd -root -silent -out /dev/null >/dev/null 2>&1; then break; fi
  sleep 0.1
done
xwd -root -silent -out /dev/null >>"$ZOTLIT_E2E_RESULTS/display.log" 2>&1
herbstluftwm --autostart /bin/true >>"$ZOTLIT_E2E_RESULTS/display.log" 2>&1 &
for ((attempt=0; attempt<100; attempt++)); do
  if herbstclient version >/dev/null 2>&1; then break; fi
  sleep 0.1
done
herbstclient version >>"$ZOTLIT_E2E_RESULTS/display.log" 2>&1
# Keep the vault's viewport stable when Obsidian opens a pop-out.
herbstclient floating on >>"$ZOTLIT_E2E_RESULTS/display.log" 2>&1
herbstclient rule focus=on >>"$ZOTLIT_E2E_RESULTS/display.log" 2>&1
herbstclient rule class=Zotero focus=off >>"$ZOTLIT_E2E_RESULTS/display.log" 2>&1
if [[ "${ZOTLIT_E2E_VNC:-}" ]]; then
  x11vnc -display "$DISPLAY" -rfbport 5900 -nopw -forever -shared >>"$ZOTLIT_E2E_RESULTS/display.log" 2>&1 &
fi

step=build
export ZOTLIT_RUN_CONTAINER=1 ZOTLIT_E2E_REQUIRED=1 TURBO_TELEMETRY_DISABLED=1
export ZOTLIT_TOOLCHAIN="node-$(node --version)"
# Turbo hashes the arguments after --, so build the prerequisites without the Vitest arguments.
prerequisites=$(pnpm exec turbo run e2e --filter=@zotlit/e2e --dry-run=json |
  node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => console.log(JSON.parse(s).tasks.filter((t) => t.command !== "<NONEXISTENT>" && t.taskId !== "@zotlit/e2e#e2e").map((t) => t.taskId).join(" ")))')
node packages/scripts/scripts/memory-gate.ts -- pnpm exec turbo run $prerequisites 2>&1 |
  tee "$ZOTLIT_E2E_RESULTS/build.log"

step=run
repeat=${ZOTLIT_E2E_REPEAT:-1}
if ((repeat == 1)); then
  node packages/scripts/scripts/memory-gate.ts -- pnpm exec turbo run e2e --filter=@zotlit/e2e --only -- "$@" 2>&1 |
    tee "$ZOTLIT_E2E_RESULTS/run.log"
  exit 0
fi

# Give each repeated run the state of a new container: no apps, profiles, sockets or vaults of the run before.
reset_guest() {
  local proc pid alive pids=()
  for proc in /proc/[0-9]*; do
    case $(tr '\0' ' ' 2>/dev/null <"$proc/cmdline" || true) in
      */opt/obsidian/* | */opt/zotero/*) pids+=("${proc#/proc/}") ;;
    esac
  done
  if ((${#pids[@]} > 0)); then
    kill "${pids[@]}" 2>/dev/null || true
    for ((attempt=0; attempt<100; attempt++)); do
      alive=0
      for pid in "${pids[@]}"; do
        if kill -0 "$pid" 2>/dev/null; then alive=1; fi
      done
      ((alive)) || break
      sleep 0.1
    done
    kill -KILL "${pids[@]}" 2>/dev/null || true
  fi
  rm -rf "$HOME" "$XDG_RUNTIME_DIR" /workspace/.scratch
  make_home
  mkdir -m 700 "$XDG_RUNTIME_DIR"
  mkdir /workspace/.scratch
}

failed=0
for ((run=1; run<=repeat; run++)); do
  ((run == 1)) || reset_guest
  mkdir -p "$ZOTLIT_E2E_RESULTS/run-$run"
  if ZOTLIT_E2E_RESULTS="$ZOTLIT_E2E_RESULTS/run-$run" node packages/scripts/scripts/memory-gate.ts -- pnpm exec turbo run e2e --filter=@zotlit/e2e --only -- "$@" 2>&1 |
    tee "$ZOTLIT_E2E_RESULTS/run-$run/run.log"; then
    echo "Run $run of $repeat passed."
  else
    failed=$((failed + 1))
    echo "Run $run of $repeat failed. See $host_results/run-$run"
  fi
done
echo "$failed of $repeat runs failed."
exit $((failed > 0))
