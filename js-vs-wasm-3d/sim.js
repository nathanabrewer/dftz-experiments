// The particle fountain in plain JavaScript. It mirrors crates/sim/src/lib.rs
// step for step (same constants, same grid, same order of operations) so the
// two can be timed against each other fairly. Change one, change both.

const R = 0.1;
const D = 2 * R;
const CELL = D;
const HEIGHT = 8;
const GRAVITY = -9.8;
const WALL_BOUNCE = 0.4;
const RESTITUTION = 0.3;
const DAMPING = 0.998;

export const pitHalfWidth = (n) => Math.max(2, Math.sqrt(n * 0.0133 / 6));
export const BALL_RADIUS = R;
export const PIT_HEIGHT = HEIGHT;

export class JsSim {
  constructor(n, seed) {
    this.n = n;
    this.half = Math.fround(pitHalfWidth(n));
    this.fountain = Math.max(0.6, 0.18 * this.half);
    this.gx = Math.ceil((2 * this.half) / CELL);
    this.gy = Math.ceil(HEIGHT / CELL);
    this.gz = this.gx;
    const cells = this.gx * this.gy * this.gz;

    // xorshift32, matching the Rust version bit for bit.
    let s = (seed >>> 0) || 1;
    const rnd = () => {
      s = (s ^ (s << 13)) >>> 0;
      s = (s ^ (s >>> 17)) >>> 0;
      s = (s ^ (s << 5)) >>> 0;
      return s / 4294967296;
    };
    const lim = this.half - R;
    this.positions = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      this.positions[i * 3] = (rnd() * 2 - 1) * lim;
      this.positions[i * 3 + 1] = 1 + rnd() * (HEIGHT - 1 - R);
      this.positions[i * 3 + 2] = (rnd() * 2 - 1) * lim;
    }
    this.vel = new Float32Array(n * 3);
    this.cellOf = new Uint32Array(n);
    this.start = new Uint32Array(cells);
    this.count = new Uint32Array(cells);
    this.sorted = new Uint32Array(n);
  }

  step(dt) {
    this.integrate(dt);
    this.buildGrid();
    this.collide();
  }

  free() {}

  integrate(dt) {
    const f2 = this.fountain * this.fountain;
    const lim = this.half - R;
    const top = HEIGHT - R;
    const pos = this.positions, vel = this.vel;
    for (let i = 0; i < this.n; i++) {
      const k = i * 3;
      let x = pos[k], y = pos[k + 1], z = pos[k + 2];
      let vx = vel[k], vy = vel[k + 1], vz = vel[k + 2];

      if (x * x + z * z < f2 && y < HEIGHT * 0.75) vy += 28 * dt;
      if (y < 1) { vx -= x * 1.5 * dt; vz -= z * 1.5 * dt; }
      vx += -z * 0.5 * dt;
      vz += x * 0.5 * dt;
      vy += GRAVITY * dt;
      vx *= DAMPING; vy *= DAMPING; vz *= DAMPING;
      x += vx * dt; y += vy * dt; z += vz * dt;

      if (x < -lim) { x = -lim; vx = -vx * WALL_BOUNCE; } else if (x > lim) { x = lim; vx = -vx * WALL_BOUNCE; }
      if (z < -lim) { z = -lim; vz = -vz * WALL_BOUNCE; } else if (z > lim) { z = lim; vz = -vz * WALL_BOUNCE; }
      if (y < R) { y = R; vy = -vy * WALL_BOUNCE; } else if (y > top) { y = top; vy = -vy * WALL_BOUNCE; }

      pos[k] = x; pos[k + 1] = y; pos[k + 2] = z;
      vel[k] = vx; vel[k + 1] = vy; vel[k + 2] = vz;
    }
  }

  cellIndex(x, y, z) {
    const cx = Math.min(this.gx - 1, Math.max(0, ((x + this.half) / CELL) | 0));
    const cy = Math.min(this.gy - 1, Math.max(0, (y / CELL) | 0));
    const cz = Math.min(this.gz - 1, Math.max(0, ((z + this.half) / CELL) | 0));
    return (cy * this.gz + cz) * this.gx + cx;
  }

  // Counting sort of ball indices by grid cell. `start` first holds each
  // cell's end offset; placing balls walks it back to the true start.
  buildGrid() {
    const { n, positions: pos, cellOf, start, count, sorted } = this;
    count.fill(0);
    for (let i = 0; i < n; i++) {
      const k = i * 3;
      const c = this.cellIndex(pos[k], pos[k + 1], pos[k + 2]);
      cellOf[i] = c;
      count[c]++;
    }
    let acc = 0;
    for (let c = 0; c < start.length; c++) { acc += count[c]; start[c] = acc; }
    for (let i = 0; i < n; i++) {
      const c = cellOf[i];
      start[c]--;
      sorted[start[c]] = i;
    }
  }

  collide() {
    const d2min = D * D;
    const { n, gx, gy, gz, positions: pos, vel, cellOf, start, count, sorted } = this;
    for (let i = 0; i < n; i++) {
      const c = cellOf[i];
      const cx = c % gx;
      const cz = ((c / gx) | 0) % gz;
      const cy = (c / (gx * gz)) | 0;
      const a = i * 3;
      const y0 = Math.max(cy - 1, 0), y1 = Math.min(cy + 1, gy - 1);
      const z0 = Math.max(cz - 1, 0), z1 = Math.min(cz + 1, gz - 1);
      const x0 = Math.max(cx - 1, 0), x1 = Math.min(cx + 1, gx - 1);
      for (let ny = y0; ny <= y1; ny++) {
        for (let nz = z0; nz <= z1; nz++) {
          for (let nx = x0; nx <= x1; nx++) {
            const cc = (ny * gz + nz) * gx + nx;
            const s = start[cc], e = s + count[cc];
            for (let k = s; k < e; k++) {
              const j = sorted[k];
              if (j <= i) continue;
              const b = j * 3;
              const dx = pos[b] - pos[a], dy = pos[b + 1] - pos[a + 1], dz = pos[b + 2] - pos[a + 2];
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 >= d2min || d2 <= 1e-10) continue;
              const d = Math.sqrt(d2);
              const nxv = dx / d, nyv = dy / d, nzv = dz / d;
              const push = (D - d) * 0.5;
              pos[a] -= nxv * push; pos[a + 1] -= nyv * push; pos[a + 2] -= nzv * push;
              pos[b] += nxv * push; pos[b + 1] += nyv * push; pos[b + 2] += nzv * push;
              const vn = (vel[b] - vel[a]) * nxv + (vel[b + 1] - vel[a + 1]) * nyv + (vel[b + 2] - vel[a + 2]) * nzv;
              if (vn < 0) {
                const imp = -(1 + RESTITUTION) * vn * 0.5;
                vel[a] -= nxv * imp; vel[a + 1] -= nyv * imp; vel[a + 2] -= nzv * imp;
                vel[b] += nxv * imp; vel[b + 1] += nyv * imp; vel[b + 2] += nzv * imp;
              }
            }
          }
        }
      }
    }
  }
}
