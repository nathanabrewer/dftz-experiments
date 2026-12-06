// Times the particle fountain's physics with no rendering: the JavaScript
// version against the Rust/WebAssembly one, same seed, same steps. Node runs
// V8, the engine Chrome uses, so this is the CPU half of the browser test.
//   node scripts/bench-sim.mjs [counts...]
import fs from 'node:fs';
import { JsSim } from '../js-vs-wasm-3d/sim.js';
import { initSync, Sim } from '../js-vs-wasm-3d/pkg/dftz_sim.js';

const wasmUrl = new URL('../js-vs-wasm-3d/pkg/dftz_sim_bg.wasm', import.meta.url);
const t0 = performance.now();
initSync({ module: fs.readFileSync(wasmUrl) });
const initMs = performance.now() - t0;

const counts = process.argv.slice(2).map(Number).filter(Boolean);
const sizes = counts.length ? counts : [2000, 5000, 10000, 20000, 40000];
const DT = 1 / 120, WARM = 60, STEPS = 240, REPEATS = 5;

function time(make) {
  const sim = make();
  for (let i = 0; i < WARM; i++) sim.step(DT);
  const t = performance.now();
  for (let i = 0; i < STEPS; i++) sim.step(DT);
  const ms = (performance.now() - t) / STEPS;
  sim.free();
  return ms;
}

console.log(`WebAssembly module ready in ${initMs.toFixed(1)} ms (${fs.statSync(wasmUrl).size} bytes)`);
// Other work on the machine only ever adds time, so alternate the engines
// and keep each one's best run.
console.log(`best of ${REPEATS}, alternating`);
console.log('balls     JS ms/step   Rust/WASM ms/step   faster');
for (const n of sizes) {
  let js = Infinity, rs = Infinity;
  for (let r = 0; r < REPEATS; r++) {
    js = Math.min(js, time(() => new JsSim(n, 7)));
    rs = Math.min(rs, time(() => new Sim(n, 7)));
  }
  console.log(`${String(n).padStart(6)}   ${js.toFixed(2).padStart(9)}   ${rs.toFixed(2).padStart(17)}   ${(js / rs).toFixed(2)}x`);
}
