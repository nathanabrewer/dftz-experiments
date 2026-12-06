import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const page = 'js-vs-wasm-3d.html';

test('the JavaScript vs WebAssembly page points only at files that exist', () => {
  const html = fs.readFileSync(path.join(root, page), 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="([^"#?]+)"/g)].map((m) => m[1]);
  const map = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
  refs.push(map.three, `${map['three/addons/']}webxr/VRButton.js`);
  const local = refs.filter((r) => !/^(https?:|mailto:)/.test(r));
  assert.ok(local.length >= 4);
  for (const ref of local) {
    const target = path.resolve(path.dirname(path.join(root, page)), ref);
    assert.ok(fs.existsSync(target), `${ref} is missing`);
  }
});

test('both physics engines load in Node and keep every ball in the pit', async () => {
  const dir = path.join(root, 'js-vs-wasm-3d');
  const { JsSim, pitHalfWidth, BALL_RADIUS, PIT_HEIGHT } = await import(path.join(dir, 'sim.js'));
  const { initSync, Sim } = await import(path.join(dir, 'pkg/dftz_sim.js'));
  const wasm = initSync({ module: fs.readFileSync(path.join(dir, 'pkg/dftz_sim_bg.wasm')) });

  const n = 2000;
  const half = pitHalfWidth(n);
  const js = new JsSim(n, 7);
  const rs = new Sim(n, 7);
  assert.equal(rs.len(), n);
  assert.ok(Math.abs(rs.half_width() - half) < 1e-5);
  for (let i = 0; i < 120; i++) { js.step(1 / 120); rs.step(1 / 120); }

  const rsPositions = new Float32Array(wasm.memory.buffer, rs.positions_ptr(), n * 3);
  const slack = 2 * BALL_RADIUS + 1e-3;
  for (const positions of [js.positions, rsPositions]) {
    for (let i = 0; i < n * 3; i += 3) {
      const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]];
      assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z));
      assert.ok(Math.abs(x) <= half + slack && Math.abs(z) <= half + slack);
      assert.ok(y >= 0 && y <= PIT_HEIGHT + slack);
    }
  }
  rs.free();
});
