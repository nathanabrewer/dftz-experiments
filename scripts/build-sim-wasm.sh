#!/usr/bin/env bash
# Builds the Rust particle fountain (crates/sim) into js-vs-wasm-3d/pkg, the
# WebAssembly module and its JavaScript glue. The output is committed, since
# GitHub Pages serves the repository as-is with no build step.
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
crate="$repo_root/crates/sim"
out="$repo_root/js-vs-wasm-3d/pkg"

want=$(sed -n 's/^wasm-bindgen = "=\(.*\)"/\1/p' "$crate/Cargo.toml")
have=$(wasm-bindgen --version | awk '{print $2}')
if [[ "$want" != "$have" ]]; then
  echo "wasm-bindgen CLI is $have but the crate pins $want; install it with: cargo install wasm-bindgen-cli --version $want" >&2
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
"${cargo[@]}" build --release --target wasm32-unknown-unknown --manifest-path "$crate/Cargo.toml"
wasm-bindgen --target web --no-typescript --out-dir "$out" \
  "$repo_root/target/wasm32-unknown-unknown/release/dftz_sim.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -O3 --enable-bulk-memory --enable-nontrapping-float-to-int \
    "$out/dftz_sim_bg.wasm" -o "$out/dftz_sim_bg.wasm"
fi
ls -l "$out"
