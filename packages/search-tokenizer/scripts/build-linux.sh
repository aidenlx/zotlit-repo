#!/usr/bin/env bash
set -euo pipefail
target=$1
rustup_version=$2
rustup_sha256=$3
export RUSTUP_HOME=/tmp/rustup CARGO_HOME=/tmp/cargo CARGO_TARGET_DIR=/tmp/target
export PATH=/tmp/cargo/bin:$PATH
curl --fail --silent --show-error --location --output /tmp/rustup-init \
  "https://static.rust-lang.org/rustup/archive/$rustup_version/$target/rustup-init"
echo "$rustup_sha256  /tmp/rustup-init" | sha256sum --check --quiet
chmod +x /tmp/rustup-init
/tmp/rustup-init -y --quiet --no-modify-path --profile minimal --default-toolchain none
cd /src
RUSTFLAGS="-C force-unwind-tables=no" cargo build --locked --release --target "$target" --features extension-runtime
library=/out/search-tokenizer.so
gcc -O2 -Wall -Wextra -Werror -fPIC -fvisibility=hidden -ffunction-sections -fdata-sections -fno-asynchronous-unwind-tables \
  -I/src/sqlite /src/c/extension.c "$CARGO_TARGET_DIR/$target/release/libzotlit_search_tokenizer.a" \
  -shared -Wl,--gc-sections,--exclude-libs,ALL,-z,defs,-s -lgcc_s -o "$library"
exports=$(nm -D --defined-only "$library" | awk '{print $3}')
if [ "$exports" != sqlite3_zotlit_init ]; then
  echo "The library exports more than sqlite3_zotlit_init: $exports" >&2
  exit 1
fi
objdump -p "$library" > /report/objdump.txt
