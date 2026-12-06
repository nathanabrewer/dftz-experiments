# DFTZ Experiments

Small tests of web 3D, Rust compiled to WebAssembly, and WebXR. Each one is a
single static page that runs in a desktop browser or on a Meta Quest and
shows its own measurements. Live at <https://experiments.dftz.org/>.

## Experiments

| Page | What it tests |
|---|---|
| [`js-vs-wasm-3d.html`](https://experiments.dftz.org/js-vs-wasm-3d.html) | The same ball physics in JavaScript and in Rust compiled to WebAssembly, drawn by three.js. Up to 40,000 balls, with WebXR. |

### JavaScript vs WebAssembly in 3D

A fountain of colliding balls: they fall into a pit, bump each other, and a
column in the middle carries them back up. The physics is written twice, in
[`js-vs-wasm-3d/sim.js`](js-vs-wasm-3d/sim.js) and
[`crates/sim/src/lib.rs`](crates/sim/src/lib.rs), with the same constants,
the same collision grid and the same order of operations. Both run two fixed
steps per frame, so they always do the same work. three.js draws one
`InstancedMesh` from either, and reads the Rust positions straight out of
WebAssembly memory with no copying.

First results (December 2026, an M-series Mac that was busy with other work,
physics time per frame, median):

| Balls | JavaScript | Rust → WebAssembly | Faster |
|---:|---:|---:|---:|
| 2,000 | 1.5 ms | 1.2 ms | 1.25× |
| 5,000 | 4.4 ms | 3.6 ms | 1.22× |
| 10,000 | 9.4 ms | 7.8 ms | 1.21× |
| 20,000 | 21.1 ms | 17.5 ms | 1.21× |
| 40,000 | 44.4 ms | 37.8 ms | 1.17× |

Node, which runs the same JavaScript engine as Chrome, agrees: about 1.25×,
best of five alternating runs (`npm run bench`). Turning on WebAssembly SIMD
changed nothing, since collision code jumps around memory instead of working
through long runs of numbers.

What this says so far:

- Modern JavaScript engines are good at tight typed-array loops, so Rust wins,
  but modestly, on the same single-threaded algorithm.
- Drawing costs the same either way: both go through WebGL to the GPU.
- The Rust module is 20 KB (9 KB gzipped) and is ready in a few
  milliseconds, so adding it costs almost nothing.
- Bigger wins would come from things JavaScript can't do: threads (which
  need cross-origin isolation headers that GitHub Pages can't set), whole
  Rust libraries such as the Rapier physics engine, and sharing one Rust
  core between native apps and the web.

To try it on a Quest, open the page in the Quest Browser and press Enter VR.
The trigger switches engine and the grip changes the ball count.

## Run it locally

```sh
npm run serve        # http://127.0.0.1:43241/
npm test             # page references, and both engines in Node
npm run bench        # physics timing without rendering
```

## Rebuild the WebAssembly

Needs Rust with the `wasm32-unknown-unknown` target, `wasm-bindgen-cli` at
the exact version pinned in `crates/sim/Cargo.toml`, and optionally
`wasm-opt` (Binaryen).

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.129
npm run build:wasm
```

The built files in `js-vs-wasm-3d/pkg/` are committed, because GitHub Pages
serves the repository as it is, with no build step.

## Layout

| Path | What |
|---|---|
| `*.html` | One page per experiment, plus the index |
| `<experiment>/` | That page's scripts and built WebAssembly |
| `crates/` | Rust crates, one Cargo workspace |
| `vendor/three/` | three.js r160 and the add-ons used, MIT ([license](vendor/three/LICENSE)) |
| `scripts/` | Build and benchmark scripts |
| `tests/` | `node --test` checks run by CI |

No bundler and no npm dependencies: pages load ES modules through an import
map, the way they are served.

## License

MIT. See [LICENSE](LICENSE). three.js is MIT, © three.js authors.
