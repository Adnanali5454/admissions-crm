import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeQr, qrSvg } from './qr';

/**
 * A QR encoder is easy to get subtly wrong: a code that looks like a QR code,
 * renders cleanly, and scans to nothing — or worse, to the wrong thing. So the
 * matrix is decoded back with a real scanner rather than compared to a golden
 * fixture, because a golden fixture proves only that the output has not changed,
 * not that it was ever right.
 *
 * jsQR is a dev-only dependency: it verifies the encoder and ships with nothing.
 */

/** Render the matrix to RGBA the way a camera would see it, at 4× for clean edges. */
async function scan(text: string): Promise<string | null> {
  const { default: jsQR } = await import('jsqr');
  const { size, modules } = encodeQr(text);
  const quiet = 4, scale = 4;
  const dim = (size + quiet * 2) * scale;
  const data = new Uint8ClampedArray(dim * dim * 4).fill(255);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!modules[r][c]) continue;
      for (let y = 0; y < scale; y++) {
        for (let x = 0; x < scale; x++) {
          const px = (((r + quiet) * scale + y) * dim + ((c + quiet) * scale + x)) * 4;
          data[px] = 0; data[px + 1] = 0; data[px + 2] = 0;
        }
      }
    }
  }
  return jsQR(data, dim, dim)?.data ?? null;
}

test('a short URL scans back to exactly what went in', async () => {
  const url = 'https://school.example/f/ui-ux-enquiry';
  assert.equal(await scan(url), url);
});

test('a long URL scans back unchanged', async () => {
  const url = `https://crm.example.com/f/${'a'.repeat(70)}`;
  assert.equal(await scan(url), url);
});

test('a very short payload scans', async () => {
  assert.equal(await scan('HELLO'), 'HELLO');
});

test('a URL with query parameters survives, character for character', async () => {
  const url = 'https://school.example/f/x?utm_source=poster&utm_medium=walk-in';
  assert.equal(await scan(url), url);
});

test('text too long is refused rather than truncated into a code that scans wrong', () => {
  assert.throws(() => encodeQr('x'.repeat(2000)), /too much text/);
});

test('the matrix is square and the right size for its version', () => {
  const m = encodeQr('https://school.example/f/x');
  assert.equal(m.modules.length, m.size);
  assert.ok(m.modules.every((r) => r.length === m.size));
  assert.equal((m.size - 17) % 4, 0);
});

test('the three finder patterns are present in their corners', () => {
  const { size, modules } = encodeQr('https://school.example/f/x');
  for (const [r, c] of [[0, 0], [0, size - 7], [size - 7, 0]] as [number, number][]) {
    assert.equal(modules[r][c], true);
    assert.equal(modules[r + 1][c + 1], false);
    assert.equal(modules[r + 3][c + 3], true);
  }
});

test('the SVG is one path, scales to any size, and needs no external anything', () => {
  const svg = qrSvg('https://school.example/f/x');
  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.includes('viewBox='));
  assert.equal((svg.match(/<path/g) ?? []).length, 1);
  assert.equal(/<script|href=|url\(/.test(svg), false);
});

test('the SVG carries a quiet zone, without which many scanners refuse it', () => {
  const svg = qrSvg('https://school.example/f/x', { quiet: 4 });
  const m = encodeQr('https://school.example/f/x');
  assert.ok(svg.includes(`viewBox="0 0 ${m.size + 8} ${m.size + 8}"`));
});
