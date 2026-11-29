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
sqlite_url=$(pin sqlite/provenance.json url)
emsdk_commit=$(pin toolchain.json emsdk.commit)
emsdk_version=$(pin toolchain.json emsdk.version)
archive=$cache/$(basename "$sqlite_url")
if [ ! -f "$archive" ]; then
  curl --fail --silent --show-error --location --output "$archive" "$sqlite_url"
fi
echo "$(pin sqlite/provenance.json sha256)  $archive" | sha256sum --check --quiet
emsdk=$cache/emsdk-$emsdk_commit
if [ ! -d "$emsdk" ]; then
  git init --quiet "$emsdk"
  git -C "$emsdk" fetch --quiet --depth 1 "$(pin toolchain.json emsdk.repository)" "$emsdk_commit"
  git -C "$emsdk" checkout --quiet --detach FETCH_HEAD
  "$emsdk/emsdk" install "$emsdk_version"
  "$emsdk/emsdk" activate "$emsdk_version"
fi
test "$(git -C "$emsdk" rev-parse HEAD)" = "$emsdk_commit"
set +u
EMSDK_QUIET=1 source "$emsdk/emsdk_env.sh"
set -u
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
unzip -q "$archive" -d "$work"
sqlite=$work/$(basename "$sqlite_url" .zip)
(cd "$sqlite" && CCACHE=none ./configure --with-emsdk="$emsdk" >/dev/null && make sqlite3.c >/dev/null)
cmp "$package/sqlite/sqlite3.h" "$sqlite/sqlite3.h"
cmp "$package/sqlite/sqlite3ext.h" "$sqlite/src/sqlite3ext.h"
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
