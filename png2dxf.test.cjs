const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { PNG } = require('pngjs');

function fixture(t, draw = true) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'png2dxf-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'input.png');
  const output = join(dir, 'output.dxf');
  const preview = join(dir, 'preview.png');
  const png = new PNG({ width: 48, height: 32 });
  png.data.fill(255);
  if (draw) {
    for (let x = 3; x <= 27; x++) png.data.fill(0, (9 * 48 + x) * 4, (9 * 48 + x) * 4 + 3);
    for (let y = 6; y <= 23; y++) {
      const i = (y * 48 + 35) * 4;
      png.data.set([0, 0, 200], i);
    }
  }
  fs.writeFileSync(input, PNG.sync.write(png));
  return { input, output, preview };
}

function run(...args) {
  const result = spawnSync(process.execPath, [join(__dirname, 'png2dxf.js'), ...args], {
    encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(result.error);
  return result;
}

test('traces two synthetic centerlines and renders a PNG preview', t => {
  const { input, output, preview } = fixture(t);
  const result = run(input, output, preview);
  assert.equal(result.status, 0, result.stderr);
  const stats = JSON.parse(result.stdout);
  assert.equal(stats.polylines, 2);
  assert.deepEqual(stats.extents, ['3', '8', '35', '25']);
  const dxf = fs.readFileSync(output, 'ascii');
  assert.match(dxf, /\$ACADVER\r\n1\r\nAC1009/);
  assert.match(dxf, /POLYLINE\r\n8\r\nWIREFRAME/);
  assert.match(dxf, /POLYLINE\r\n8\r\nTEXT/);
  const rendered = PNG.sync.read(fs.readFileSync(preview));
  assert.equal(rendered.data[(9 * 48 + 10) * 4], 0);
  assert.equal(rendered.data[(2 * 48 + 2) * 4], 255);
});

test('rejects a blank image without writing output', t => {
  const { input, output, preview } = fixture(t, false);
  const result = run(input, output, preview);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no usable strokes/);
  assert.ok(!fs.existsSync(output) && !fs.existsSync(preview));
});

test('does not overwrite a destination', t => {
  const { input, output } = fixture(t);
  fs.writeFileSync(output, 'keep');
  const result = run(input, output);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /new, distinct/);
  assert.equal(fs.readFileSync(output, 'utf8'), 'keep');
});

test('rejects two outputs that resolve to the same file', t => {
  const { input, output } = fixture(t);
  const result = run(input, output, output);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /new, distinct/);
  assert.ok(!fs.existsSync(output));
});

test('rejects invalid PNG data before producing a DXF', t => {
  const { input, output } = fixture(t);
  fs.writeFileSync(input, 'not PNG data');
  const result = run(input, output);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid PNG/);
  assert.ok(!fs.existsSync(output));
});

test('rejects oversized dimensions before decoding the image', t => {
  const { input, output } = fixture(t);
  const data = fs.readFileSync(input);
  data.writeUInt32BE(4_000_001, 16);
  fs.writeFileSync(input, data);
  const result = run(input, output);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /4,000,000 pixels/);
  assert.ok(!fs.existsSync(output));
});
