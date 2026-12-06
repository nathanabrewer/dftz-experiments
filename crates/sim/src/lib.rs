//! A particle fountain: balls fall into a square pit, collide with each
//! other, and get carried back up a column in the middle. It exists to time
//! Rust compiled to WebAssembly against the same algorithm written in
//! JavaScript (js-vs-wasm-3d/sim.js). The two must stay step-for-step
//! equivalent, or the comparison means nothing.
//!
//! Collisions use a uniform grid built by counting sort each step, so the
//! cost grows with the number of balls rather than its square.

use wasm_bindgen::prelude::*;

const R: f32 = 0.1;
const D: f32 = 2.0 * R;
const CELL: f32 = D;
const HEIGHT: f32 = 8.0;
const GRAVITY: f32 = -9.8;
const WALL_BOUNCE: f32 = 0.4;
const RESTITUTION: f32 = 0.3;
const DAMPING: f32 = 0.998;

#[wasm_bindgen]
pub struct Sim {
    n: usize,
    half: f32,
    fountain: f32,
    gx: usize,
    gy: usize,
    gz: usize,
    pos: Vec<f32>,
    vel: Vec<f32>,
    cell_of: Vec<u32>,
    start: Vec<u32>,
    count: Vec<u32>,
    sorted: Vec<u32>,
}

/// Half-width of the pit, sized so the balls settle about 1.5 m deep.
pub fn pit_half_width(n: usize) -> f32 {
    (2.0f64).max((n as f64 * 0.0133 / 6.0).sqrt()) as f32
}

#[wasm_bindgen]
impl Sim {
    #[wasm_bindgen(constructor)]
    pub fn new(n: usize, seed: u32) -> Sim {
        let half = pit_half_width(n);
        let fountain = (0.6f32).max(0.18 * half);
        let gx = ((2.0 * half) / CELL).ceil() as usize;
        let gy = (HEIGHT / CELL).ceil() as usize;
        let gz = gx;
        let cells = gx * gy * gz;

        // xorshift32, matching the JavaScript version bit for bit.
        let mut s: u32 = if seed == 0 { 1 } else { seed };
        let mut rnd = move || {
            s ^= s << 13;
            s ^= s >> 17;
            s ^= s << 5;
            s as f64 / 4294967296.0
        };
        let lim = (half - R) as f64;
        let mut pos = vec![0.0f32; n * 3];
        for i in 0..n {
            pos[i * 3] = ((rnd() * 2.0 - 1.0) * lim) as f32;
            pos[i * 3 + 1] = (1.0 + rnd() * (HEIGHT as f64 - 1.0 - R as f64)) as f32;
            pos[i * 3 + 2] = ((rnd() * 2.0 - 1.0) * lim) as f32;
        }

        Sim {
            n,
            half,
            fountain,
            gx,
            gy,
            gz,
            pos,
            vel: vec![0.0; n * 3],
            cell_of: vec![0; n],
            start: vec![0; cells],
            count: vec![0; cells],
            sorted: vec![0; n],
        }
    }

    pub fn step(&mut self, dt: f32) {
        self.integrate(dt);
        self.build_grid();
        self.collide();
    }

    /// Where the x, y, z triples live in WebAssembly memory, so JavaScript
    /// can read them in place instead of copying.
    pub fn positions_ptr(&self) -> *const f32 {
        self.pos.as_ptr()
    }

    pub fn len(&self) -> usize {
        self.n
    }

    pub fn half_width(&self) -> f32 {
        self.half
    }
}

impl Sim {
    pub fn positions(&self) -> &[f32] {
        &self.pos
    }

    fn integrate(&mut self, dt: f32) {
        let f2 = self.fountain * self.fountain;
        let lim = self.half - R;
        let top = HEIGHT - R;
        let (pos, vel) = (&mut self.pos, &mut self.vel);
        for i in 0..self.n {
            let k = i * 3;
            let (mut x, mut y, mut z) = (pos[k], pos[k + 1], pos[k + 2]);
            let (mut vx, mut vy, mut vz) = (vel[k], vel[k + 1], vel[k + 2]);

            // The column in the middle lifts balls; near the floor they are
            // drawn toward it; everything swirls a little.
            if x * x + z * z < f2 && y < HEIGHT * 0.75 {
                vy += 28.0 * dt;
            }
            if y < 1.0 {
                vx -= x * 1.5 * dt;
                vz -= z * 1.5 * dt;
            }
            vx += -z * 0.5 * dt;
            vz += x * 0.5 * dt;
            vy += GRAVITY * dt;
            vx *= DAMPING;
            vy *= DAMPING;
            vz *= DAMPING;
            x += vx * dt;
            y += vy * dt;
            z += vz * dt;

            if x < -lim {
                x = -lim;
                vx = -vx * WALL_BOUNCE;
            } else if x > lim {
                x = lim;
                vx = -vx * WALL_BOUNCE;
            }
            if z < -lim {
                z = -lim;
                vz = -vz * WALL_BOUNCE;
            } else if z > lim {
                z = lim;
                vz = -vz * WALL_BOUNCE;
            }
            if y < R {
                y = R;
                vy = -vy * WALL_BOUNCE;
            } else if y > top {
                y = top;
                vy = -vy * WALL_BOUNCE;
            }

            pos[k] = x;
            pos[k + 1] = y;
            pos[k + 2] = z;
            vel[k] = vx;
            vel[k + 1] = vy;
            vel[k + 2] = vz;
        }
    }

    fn cell_index(&self, x: f32, y: f32, z: f32) -> usize {
        let cx = (((x + self.half) / CELL) as i32).clamp(0, self.gx as i32 - 1) as usize;
        let cy = ((y / CELL) as i32).clamp(0, self.gy as i32 - 1) as usize;
        let cz = (((z + self.half) / CELL) as i32).clamp(0, self.gz as i32 - 1) as usize;
        (cy * self.gz + cz) * self.gx + cx
    }

    /// Counting sort of ball indices by grid cell. `start` first holds each
    /// cell's end offset; placing balls walks it back to the true start.
    fn build_grid(&mut self) {
        self.count.fill(0);
        for i in 0..self.n {
            let k = i * 3;
            let c = self.cell_index(self.pos[k], self.pos[k + 1], self.pos[k + 2]);
            self.cell_of[i] = c as u32;
            self.count[c] += 1;
        }
        let mut acc = 0u32;
        for c in 0..self.start.len() {
            acc += self.count[c];
            self.start[c] = acc;
        }
        for i in 0..self.n {
            let c = self.cell_of[i] as usize;
            self.start[c] -= 1;
            self.sorted[self.start[c] as usize] = i as u32;
        }
    }

    fn collide(&mut self) {
        let d2min = D * D;
        let (gx, gy, gz) = (self.gx as i32, self.gy as i32, self.gz as i32);
        let (pos, vel) = (&mut self.pos, &mut self.vel);
        for i in 0..self.n {
            let c = self.cell_of[i] as i32;
            let cx = c % gx;
            let cz = (c / gx) % gz;
            let cy = c / (gx * gz);
            let a = i * 3;
            for ny in (cy - 1).max(0)..=(cy + 1).min(gy - 1) {
                for nz in (cz - 1).max(0)..=(cz + 1).min(gz - 1) {
                    for nx in (cx - 1).max(0)..=(cx + 1).min(gx - 1) {
                        let cc = ((ny * gz + nz) * gx + nx) as usize;
                        let s = self.start[cc] as usize;
                        let e = s + self.count[cc] as usize;
                        for k in s..e {
                            let j = self.sorted[k] as usize;
                            if j <= i {
                                continue;
                            }
                            let b = j * 3;
                            let dx = pos[b] - pos[a];
                            let dy = pos[b + 1] - pos[a + 1];
                            let dz = pos[b + 2] - pos[a + 2];
                            let d2 = dx * dx + dy * dy + dz * dz;
                            if d2 >= d2min || d2 <= 1e-10 {
                                continue;
                            }
                            let d = d2.sqrt();
                            let (nxv, nyv, nzv) = (dx / d, dy / d, dz / d);
                            let push = (D - d) * 0.5;
                            pos[a] -= nxv * push;
                            pos[a + 1] -= nyv * push;
                            pos[a + 2] -= nzv * push;
                            pos[b] += nxv * push;
                            pos[b + 1] += nyv * push;
                            pos[b + 2] += nzv * push;
                            let vn = (vel[b] - vel[a]) * nxv
                                + (vel[b + 1] - vel[a + 1]) * nyv
                                + (vel[b + 2] - vel[a + 2]) * nzv;
                            if vn < 0.0 {
                                let imp = -(1.0 + RESTITUTION) * vn * 0.5;
                                vel[a] -= nxv * imp;
                                vel[a + 1] -= nyv * imp;
                                vel[a + 2] -= nzv * imp;
                                vel[b] += nxv * imp;
                                vel[b + 1] += nyv * imp;
                                vel[b + 2] += nzv * imp;
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn balls_stay_inside_the_pit() {
        let mut sim = Sim::new(3000, 7);
        for _ in 0..240 {
            sim.step(1.0 / 120.0);
        }
        let lim = sim.half_width() - R + 1e-3;
        for p in sim.positions().chunks(3) {
            assert!(p.iter().all(|v| v.is_finite()));
            assert!(p[0].abs() <= lim + D && p[2].abs() <= lim + D);
            assert!(p[1] >= 0.0 && p[1] <= HEIGHT + D);
        }
    }
}
