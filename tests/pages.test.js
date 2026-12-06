import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pages = fs.readdirSync(root).filter((f) => f.endsWith('.html'));

test('every page points only at files that exist', () => {
  assert.ok(pages.includes('index.html') && pages.includes('js-vs-wasm-3d.html') && pages.includes('minimal-boot.html'));
  for (const page of pages) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="([^"#?]+)"/g)].map((m) => m[1]);
    refs.push(...[...html.matchAll(/(?:from |module_or_path: )'(\.\/[^']+)'/g)].map((m) => m[1]));
    const map = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
    if (map) {
      const imports = JSON.parse(map[1]).imports;
      refs.push(imports.three, `${imports['three/addons/']}webxr/VRButton.js`);
    }
    for (const ref of refs.filter((r) => !/^(https?:|mailto:)/.test(r))) {
      assert.ok(fs.existsSync(path.resolve(root, ref)), `${page}: ${ref} is missing`);
    }
  }
});

test('the index links to every experiment', () => {
  const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  for (const page of pages.filter((p) => p !== 'index.html')) assert.match(index, new RegExp(`href="${page}"`));
});

test('the minimal boot page is only comments and a WebAssembly start', () => {
  const html = fs.readFileSync(path.join(root, 'minimal-boot.html'), 'utf8');
  const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1].trim().split('\n').map((l) => l.trim());
  assert.deepEqual(script, [
    "import start from './minimal-boot/pkg/dftz_boot3d.js';",
    "start({ module_or_path: './minimal-boot/pkg/dftz_boot3d_bg.wasm' });",
  ]);
  assert.doesNotMatch(html, /<style|<canvas|<div|importmap/);
  const wasm = fs.readFileSync(path.join(root, 'minimal-boot/pkg/dftz_boot3d_bg.wasm'));
  assert.ok(WebAssembly.validate(wasm));
});
