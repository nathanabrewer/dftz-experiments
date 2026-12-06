#!/usr/bin/env bash
# Builds every Rust crate that a page loads as WebAssembly, writing the .wasm
# and its JavaScript glue next to the page that uses it. The output is
# committed, since GitHub Pages serves the repository as-is with no build step.
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)

want=$(sed -n 's/^wasm-bindgen = "=\(.*\)"/\1/p' "$repo_root/Cargo.toml")
have=$(wasm-bindgen --version | awk '{print $2}')
if [[ "$want" != "$have" ]]; then
  echo "wasm-bindgen CLI is $have but the workspace pins $want; install it with: cargo install wasm-bindgen-cli --version $want" >&2
  exit 1
fi

# Prefer rustup's toolchain: a Homebrew Rust earlier on PATH has no wasm32
# standard library, and cargo would otherwise pick up that rustc.
if command -v rustup >/dev/null 2>&1; then
  cargo=("$(rustup which cargo)")
  export RUSTC="$(rustup which rustc)"
else
  cargo=(cargo)
fi

# package, library file name, output folder (relative to the repo root)
build() {
  local package=$1 lib=$2 out="$repo_root/$3"
  "${cargo[@]}" build --release --target wasm32-unknown-unknown -p "$package" --manifest-path "$repo_root/Cargo.toml"
  wasm-bindgen --target web --no-typescript --out-dir "$out" \
    "$repo_root/target/wasm32-unknown-unknown/release/$lib.wasm"
  if command -v wasm-opt >/dev/null 2>&1; then
    wasm-opt "$4" --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
      "$out/${lib}_bg.wasm" -o "$out/${lib}_bg.wasm"
  fi
  ls -l "$out"
}

build dftz-sim dftz_sim js-vs-wasm-3d/pkg -O3
build dftz-boot3d dftz_boot3d minimal-boot/pkg -Oz
