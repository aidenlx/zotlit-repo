#!/usr/bin/env bash
# usage: forward-port.sh <before> <after> <next>
# For each commit of the push <before>..<after> to stable that <next> lacks, commit its change
# on the branch forward-port/<sha12> from <next>, and print "<verdict> <sha> <branch> <conflicts>":
# same-patch, or needs-verify with the files that conflicted (committed with their markers).
# A version file whose diff changes only version numbers stays as it is on <next>.
# The patch ids compare the changed lines without context, which can differ between the branches.
# Print "skip <sha> <reason>" when nothing is left to port.
# The body is one block, so bash has read all of it before the first branch switch.
{
set -euo pipefail
before=$1 after=$2 next=$3
version_files=(':(glob)apps/*/package.json' ':(glob)apps/*/versions.json' manifest.json versions.json)
version_line='^[-+][[:space:]]*("version"|"minAppVersion"|"[0-9][^"]*")[[:space:]]*:[[:space:]]*"[^"]*",?$|^[-+][[:space:]]*[{}],?$'
patch_id() { git patch-id --stable | cut -d' ' -f1; }
only_versions() {
  ! git diff -U0 "$1^" "$1" -- "$2" | sed -n '/^[-+][^-+]/p' | grep -Eqv "$version_line"
}

for sha in $(git rev-list --reverse --no-merges "$before..$after" --not "$next"); do
  bumps=() rest=(.)
  for path in $(git diff --name-only "$sha^" "$sha" -- "${version_files[@]}"); do
    if only_versions "$sha" "$path"; then bumps+=("$path") rest+=(":(exclude,literal)$path"); fi
  done
  if git diff --quiet "$sha^" "$sha" -- "${rest[@]}"; then
    echo "skip $sha version-numbers-only"
    continue
  fi
  branch=forward-port/$(git rev-parse --short=12 "$sha")
  git switch -q --discard-changes -C "$branch" "$next"
  git cherry-pick --no-commit "$sha" >/dev/null 2>&1 || true
  for path in "${bumps[@]+"${bumps[@]}"}"; do
    if git cat-file -e "$next:$path" 2>/dev/null; then git checkout -q "$next" -- "$path"; else git rm -q -f --ignore-unmatch -- "$path"; fi
  done
  conflicts=$(git diff --name-only --diff-filter=U | paste -sd, -)
  git add -A
  git cherry-pick --quit 2>/dev/null || true
  if git diff --cached --quiet "$next"; then
    echo "skip $sha already-on-next"
    continue
  fi
  git log -1 --format=%B "$sha" | git interpret-trailers --trailer "Forward-ported-from: $sha" |
    GIT_AUTHOR_NAME=$(git log -1 --format=%an "$sha") GIT_AUTHOR_EMAIL=$(git log -1 --format=%ae "$sha") GIT_AUTHOR_DATE=$(git log -1 --format=%aI "$sha") \
    git commit -q --no-verify -F -
  verdict=needs-verify
  if [ -z "$conflicts" ] && [ "$(git diff -U0 "$sha^" "$sha" -- "${rest[@]}" | patch_id)" = "$(git diff -U0 "$next" HEAD | patch_id)" ]; then
    verdict=same-patch
  fi
  echo "$verdict $sha $branch ${conflicts:--}"
done
exit
}
