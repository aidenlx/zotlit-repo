#!/usr/bin/env bash
set -euo pipefail
if [ $# -ne 2 ]; then
  echo "Usage: bash scripts/build-engine.sh <out> <toolchain cache>" >&2
  exit 2
fi
package=$(cd "$(dirname "$0")/.." && pwd)
node=$(command -v node)
mkdir -p "$1" "$2"
out=$(cd "$1" && pwd)
cache=$(cd "$2" && pwd)
pin() { "$node" -p "require('$package/$1').$2"; }
sqlite_url=$(pin toolchain.json sqlite.source.url)
emsdk_commit=$(pin toolchain.json emsdk.commit)
emsdk_version=$(pin toolchain.json emsdk.version)
archive=$cache/$(basename "$sqlite_url")
if [ ! -f "$archive" ]; then
  curl --fail --silent --show-error --location --output "$archive" "$sqlite_url"
fi
echo "$(pin toolchain.json sqlite.source.sha256)  $archive" | sha256sum --check --quiet
emsdk=$cache/emsdk-$emsdk_commit
archives() {
  local pinned
  pinned=$("$node" -e "for (const [name, sha256] of Object.entries(require('$package/toolchain.json').emsdk.archives)) console.log(sha256 + '  ' + name)")
  if [ "$(ls "$emsdk/downloads")" != "$(echo "$pinned" | cut -c67- | sort)" ] ||
    ! (cd "$emsdk/downloads" && echo "$pinned" | sha256sum --check --quiet); then
    echo "The archives of the Emscripten SDK in $emsdk/downloads differ from emsdk.archives in toolchain.json:" >&2
    (cd "$emsdk/downloads" && sha256sum -- *) >&2
    return 1
  fi
}
if [ ! -d "$emsdk" ]; then
  git init --quiet "$emsdk"
  git -C "$emsdk" fetch --quiet --depth 1 "$(pin toolchain.json emsdk.repository)" "$emsdk_commit"
  git -C "$emsdk" checkout --quiet --detach FETCH_HEAD
  EMSDK_KEEP_DOWNLOADS=1 "$emsdk/emsdk" install "$emsdk_version"
  if ! archives; then
    rm -rf "$emsdk"
    exit 1
  fi
  "$emsdk/emsdk" activate "$emsdk_version"
fi
test "$(git -C "$emsdk" rev-parse HEAD)" = "$emsdk_commit"
archives
set +u
EMSDK_QUIET=1 source "$emsdk/emsdk_env.sh"
set -u
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
unzip -q "$archive" -d "$work"
sqlite=$work/$(basename "$sqlite_url" .zip)
(cd "$sqlite" && CCACHE=none ./configure --with-emsdk="$emsdk" >/dev/null && make sqlite3.c >/dev/null)
mkdir "$work/headers"
"$node" -e "import('$package/scripts/sqlite-headers.ts').then(({ unpackSqliteHeaders }) => unpackSqliteHeaders('$work/headers'))"
cmp "$work/headers/sqlite3.h" "$sqlite/sqlite3.h"
cmp "$work/headers/sqlite3ext.h" "$sqlite/src/sqlite3ext.h"
export CARGO_TARGET_DIR=$work/target
(cd "$package" &&
  rustup target add wasm32-unknown-emscripten &&
  RUSTFLAGS="-C force-unwind-tables=no" cargo build --locked --release --target wasm32-unknown-emscripten --features extension-runtime)
cd "$sqlite/ext/wasm"
make jswasm/node/sqlite3-node.mjs jswasm/sqlite3-bundler-friendly.mjs \
  emcc_opt=-Oz "bin.wasm-strip=$node $package/scripts/strip-wasm.ts" \
  "sqlite3_wasm_extra_init.c=$package/c/engine-init.c" \
  "emcc.flags=-DSQLITE_CORE -Wl,--wrap=abort -I$sqlite $package/c/extension.c $CARGO_TARGET_DIR/wasm32-unknown-emscripten/release/libzotlit_search_tokenizer.a" >/dev/null
cp jswasm/bundler/sqlite3-bundler-friendly.wasm "$out/sqlite3.wasm"
cp jswasm/node/sqlite3-node.mjs "$out/sqlite3-node.mjs"
sha256sum "$out/sqlite3.wasm"
