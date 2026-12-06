// 3D performance test: one particle fountain, two physics engines (plain
// JavaScript and Rust compiled to WebAssembly), the same three.js renderer.
// Physics runs a fixed two steps per frame whatever the frame rate, so both
// engines always do the same work and their times compare directly.
import * as THREE from 'three';
import { VRButton } from 'three/addons/webxr/VRButton.js';
import { JsSim, pitHalfWidth, BALL_RADIUS, PIT_HEIGHT } from './sim.js';
import initWasm, { Sim as WasmSim } from './pkg/dftz_sim.js';

const SIZES = [2000, 5000, 10000, 20000, 40000];
const DT = 1 / 120, STEPS_PER_FRAME = 2, SEED = 7;
const PALETTE = [0xe8c46a, 0xc515d7, 0x4cc9f0, 0xff7a1a, 0xd5ff36, 0xff3b30];
const QUEST_BUDGET_MS = 1000 / 72;
const params = new URLSearchParams(location.search);

// Load the Rust module and time it: this is the whole cost of adding it.
const wasmUrl = new URL('./pkg/dftz_sim_bg.wasm', import.meta.url);
const loadStart = performance.now();
const wasm = await initWasm({ module_or_path: wasmUrl });
const wasmReadyMs = performance.now() - loadStart;
const wasmBytes = performance.getEntriesByName(wasmUrl.href)[0]?.decodedBodySize || 0;

// Renderer, scene, light.
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.xr.enabled = true;
navigator.xr?.isSessionSupported('immersive-vr').then((ok) => { if (ok) document.body.append(VRButton.createButton(renderer)); }).catch(() => {});

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1b1430);
scene.fog = new THREE.Fog(0x1b1430, 10, 26);
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.05, 100);
scene.add(new THREE.HemisphereLight(0xcfd8ff, 0x2a1d3a, 1.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.8);
sun.position.set(3, 8, 4);
scene.add(sun);

// The pit is drawn in simulation metres inside `world`, which is scaled so
// it is always 4 m across and sits 3 m in front of someone standing in VR.
const world = new THREE.Group();
world.position.set(0, 0, -3);
scene.add(world);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ color: 0x2a2040, roughness: 0.9 }));
floor.rotation.x = -Math.PI / 2;
const glass = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x8fb8ff, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }));
const rim = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: 0x6a5a8a }));
const column = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 32, 1, true), new THREE.MeshBasicMaterial({ color: 0x4cc9f0, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false }));
world.add(floor, glass, rim, column);

const ballGeo = new THREE.IcosahedronGeometry(BALL_RADIUS, 1);
const ballMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.1 });
let balls = null;

function buildPit(n) {
  const half = pitHalfWidth(n);
  floor.scale.set(2 * half, 2 * half, 1);
  glass.scale.set(2 * half, 2, 2 * half);
  glass.position.y = 1;
  rim.scale.copy(glass.scale);
  rim.position.y = 1;
  const f = Math.max(0.6, 0.18 * half);
  column.scale.set(f, PIT_HEIGHT * 0.75, f);
  column.position.y = PIT_HEIGHT * 0.375;
  world.scale.setScalar(2 / half);

  if (balls) { world.remove(balls); balls.dispose(); }
  balls = new THREE.InstancedMesh(ballGeo, ballMat, n);
  balls.frustumCulled = false;
  balls.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const m = balls.instanceMatrix.array;
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    m[i * 16] = m[i * 16 + 5] = m[i * 16 + 10] = m[i * 16 + 15] = 1;
    balls.setColorAt(i, c.setHex(PALETTE[i % PALETTE.length]));
  }
  world.add(balls);
}

// Engines. The WebAssembly positions are a view straight into the module's
// memory: no copying between Rust and JavaScript. The view is taken after
// the simulation is built, since building may grow (and replace) memory.
let engine = params.get('engine') === 'js' ? 'js' : 'wasm';
let count = SIZES.includes(+params.get('n')) ? +params.get('n') : 10000;
let sim = null, positions = null;

function reset() {
  sim?.free();
  if (engine === 'wasm') {
    sim = new WasmSim(count, SEED);
    positions = new Float32Array(wasm.memory.buffer, sim.positions_ptr(), count * 3);
  } else {
    sim = new JsSim(count, SEED);
    positions = sim.positions;
  }
  buildPit(count);
  samples.physics.length = samples.frame.length = 0;
  syncControls();
}

function upload() {
  const m = balls.instanceMatrix.array;
  for (let i = 0, k = 0, o = 12; i < count; i++, k += 3, o += 16) {
    m[o] = positions[k];
    m[o + 1] = positions[k + 1];
    m[o + 2] = positions[k + 2];
  }
  balls.instanceMatrix.needsUpdate = true;
}

// Rolling measurements over the last 90 frames.
const samples = { physics: [], frame: [], draw: [] };
const push = (list, v) => { list.push(v); if (list.length > 90) list.shift(); };
const median = (list) => { if (!list.length) return 0; const s = [...list].sort((a, b) => a - b); return s[s.length >> 1]; };
const p95 = (list) => { if (!list.length) return 0; const s = [...list].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]; };

// Controls: engine buttons, count, drag to orbit, wheel to zoom.
const engineButtons = [...document.querySelectorAll('[data-engine]')];
const countSelect = document.getElementById('count');
function syncControls() {
  for (const b of engineButtons) b.setAttribute('aria-pressed', String(b.dataset.engine === engine));
  countSelect.value = String(count);
}
for (const b of engineButtons) b.addEventListener('click', () => { if (test.job) return; engine = b.dataset.engine; reset(); });
countSelect.addEventListener('change', () => { if (test.job) return; count = +countSelect.value; reset(); });

const orbit = { az: 0.6, el: 0.42, dist: 7.5, dragging: false, x: 0, y: 0 };
canvas.addEventListener('pointerdown', (e) => { orbit.dragging = true; orbit.x = e.clientX; orbit.y = e.clientY; canvas.setPointerCapture(e.pointerId); canvas.style.cursor = 'grabbing'; });
canvas.addEventListener('pointerup', () => { orbit.dragging = false; canvas.style.cursor = 'grab'; });
canvas.addEventListener('pointermove', (e) => {
  if (!orbit.dragging) return;
  orbit.az -= (e.clientX - orbit.x) * 0.006;
  orbit.el = THREE.MathUtils.clamp(orbit.el + (e.clientY - orbit.y) * 0.004, 0.05, 1.4);
  orbit.x = e.clientX; orbit.y = e.clientY;
});
canvas.addEventListener('wheel', (e) => { orbit.dist = THREE.MathUtils.clamp(orbit.dist * (1 + e.deltaY * 0.001), 3, 18); }, { passive: true });
// On wide screens, shift the view right so the readout panel doesn't cover
// the pit. (VR ignores this; the headset has its own cameras.)
function fitView() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  const shift = innerWidth > 900 ? -Math.min(210, innerWidth * 0.13) : 0;
  camera.setViewOffset(innerWidth, innerHeight, shift, 0, innerWidth, innerHeight);
  camera.updateProjectionMatrix();
}
fitView();
addEventListener('resize', fitView);

// VR: a floating readout, trigger switches engine, grip changes the count.
const vrCanvas = document.createElement('canvas');
vrCanvas.width = 640; vrCanvas.height = 300;
const vrTexture = new THREE.CanvasTexture(vrCanvas);
vrTexture.colorSpace = THREE.SRGBColorSpace;
const vrPanel = new THREE.Mesh(new THREE.PlaneGeometry(1.28, 0.6), new THREE.MeshBasicMaterial({ map: vrTexture, transparent: true }));
vrPanel.position.set(-1.7, 1.45, -1.9);
vrPanel.rotation.y = 0.55;
vrPanel.visible = false;
scene.add(vrPanel);
for (const i of [0, 1]) {
  const controller = renderer.xr.getController(i);
  controller.addEventListener('selectstart', () => { if (test.job) return; engine = engine === 'js' ? 'wasm' : 'js'; reset(); });
  controller.addEventListener('squeezestart', () => { if (test.job) return; count = SIZES[(SIZES.indexOf(count) + 1) % SIZES.length]; reset(); });
  scene.add(controller);
}

// The readout, in the page and in VR.
const label = (e) => (e === 'js' ? 'JavaScript' : 'Rust → WebAssembly');
const statsEl = document.getElementById('stats');
function readout() {
  const phys = median(samples.physics), fps = 1000 / (median(samples.frame) || 1);
  const info = renderer.info.render;
  return [
    ['Physics', `${label(engine)}`],
    ['Balls', count.toLocaleString()],
    ['Physics per frame', `<b>${phys.toFixed(2)} ms</b> (p95 ${p95(samples.physics).toFixed(2)})`],
    ['Of a Quest frame (72 Hz)', `${Math.round((phys / QUEST_BUDGET_MS) * 100)}%`],
    ['Draw call prep', `${median(samples.draw).toFixed(2)} ms`],
    ['Frame rate', `${fps.toFixed(0)} fps`],
    ['Triangles', info.triangles.toLocaleString()],
    ['Rust module', `${(wasmBytes / 1024).toFixed(0)} KB, ready in ${wasmReadyMs.toFixed(1)} ms`],
  ];
}
let lastReadout = 0;
function showReadout(now) {
  if (now - lastReadout < 250) return;
  lastReadout = now;
  const rows = readout();
  statsEl.innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  if (vrPanel.visible) {
    const g = vrCanvas.getContext('2d');
    g.fillStyle = 'rgba(18,12,28,0.92)';
    g.fillRect(0, 0, vrCanvas.width, vrCanvas.height);
    g.font = '600 26px ui-monospace, Menlo, monospace';
    rows.slice(0, 6).forEach(([k, v], i) => {
      g.fillStyle = '#a99cc4'; g.fillText(k, 22, 46 + i * 38);
      g.fillStyle = '#e8c46a'; g.fillText(v.replace(/<[^>]+>/g, ''), 330, 46 + i * 38);
    });
    g.fillStyle = '#cfc3aa'; g.font = '20px ui-monospace, Menlo, monospace';
    g.fillText('Trigger: switch engine   Grip: more balls', 22, 284);
    vrTexture.needsUpdate = true;
  }
}

// The full test: every size, both engines alternating, a warm-up and then
// measured frames for each.
const WARMUP = 30, MEASURE = 150;
const test = { queue: [], job: null, frames: 0, physics: [], frame: [], results: [] };
const runButton = document.getElementById('run');
const resultsEl = document.getElementById('results');
runButton.addEventListener('click', startTest);
function startTest() {
  if (test.job) return;
  test.queue = SIZES.flatMap((n) => [['js', n], ['wasm', n]]);
  test.results = [];
  runButton.disabled = true;
  nextJob();
}
function nextJob() {
  test.job = test.queue.shift() || null;
  if (!test.job) { finishTest(); return; }
  [engine, count] = test.job;
  test.frames = 0; test.physics = []; test.frame = [];
  reset();
  runButton.textContent = `Testing ${label(engine)} · ${count.toLocaleString()}…`;
}
function testFrame(physics, frame) {
  if (!test.job) return;
  test.frames++;
  if (test.frames > WARMUP) { test.physics.push(physics); test.frame.push(frame); }
  if (test.frames < WARMUP + MEASURE) return;
  test.results.push({ engine, n: count, physicsMs: median(test.physics), p95Ms: p95(test.physics), fps: 1000 / median(test.frame) });
  nextJob();
}
function finishTest() {
  runButton.disabled = false;
  runButton.textContent = 'Run the full test';
  const by = (e, n) => test.results.find((r) => r.engine === e && r.n === n);
  const rows = SIZES.map((n) => {
    const js = by('js', n), rs = by('wasm', n);
    return `<tr><td>${n.toLocaleString()}</td><td>${js.physicsMs.toFixed(2)}</td><td>${rs.physicsMs.toFixed(2)}</td><td>${(js.physicsMs / rs.physicsMs).toFixed(2)}×</td><td>${js.fps.toFixed(0)} / ${rs.fps.toFixed(0)}</td></tr>`;
  }).join('');
  resultsEl.innerHTML = `<table><thead><tr><th>Balls</th><th>JS ms</th><th>Rust ms</th><th>Faster</th><th>fps JS / Rust</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="note">Physics time per frame (median). The frame rate stops at the display's refresh rate, so physics time is the fairer number.</p>`;
  window.benchResults = { results: test.results, wasmBytes, wasmReadyMs, userAgent: navigator.userAgent };
  document.body.dataset.bench = 'done';
}

// The loop.
reset();
let lastFrame = performance.now();
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const frame = now - lastFrame;
  lastFrame = now;

  const t0 = performance.now();
  for (let s = 0; s < STEPS_PER_FRAME; s++) sim.step(DT);
  const physics = performance.now() - t0;
  upload();

  vrPanel.visible = renderer.xr.isPresenting;
  if (!renderer.xr.isPresenting) {
    if (!orbit.dragging) orbit.az += 0.0015;
    const target = new THREE.Vector3(0, 1.1, -3);
    camera.position.set(
      target.x + Math.sin(orbit.az) * Math.cos(orbit.el) * orbit.dist,
      target.y + Math.sin(orbit.el) * orbit.dist,
      target.z + Math.cos(orbit.az) * Math.cos(orbit.el) * orbit.dist,
    );
    camera.lookAt(target);
  }
  const t1 = performance.now();
  renderer.render(scene, camera);
  push(samples.draw, performance.now() - t1);
  push(samples.physics, physics);
  push(samples.frame, frame);
  testFrame(physics, frame);
  showReadout(now);
});
if (params.has('run')) startTest();
