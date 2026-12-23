#!/bin/sh
# Builds the runtime from its source and compares it with model/pageline.wasm.
set -eu
package=$(cd "$(dirname "$0")/.." && pwd)
cd "$package/runtime"
rustup target add wasm32-unknown-unknown
rustup component add rust-src
# The binary holds the path of the Rust library source on the Mac that built it.
sysroot=$(rustc --print sysroot)
export RUSTFLAGS="-C target-feature=+simd128 --remap-path-prefix=$sysroot=/Users/aidenlx/.rustup/toolchains/1.99.0-aarch64-apple-darwin"
cargo build --locked --offline --release
built=target/wasm32-unknown-unknown/release/pageline.wasm
if ! cmp "$built" "$package/model/pageline.wasm"; then
  echo "The build differs from model/pageline.wasm. To ship it, copy $PWD/$built there and change the pin of pdf-outline-runtime in apps/resources/package.json." >&2
  exit 1
fi
echo "model/pageline.wasm is the build of runtime/"
