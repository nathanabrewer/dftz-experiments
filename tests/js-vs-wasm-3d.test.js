import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
