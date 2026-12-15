/**
 * A QR code, as an SVG, with no dependency.
 *
 * The original generated one per enquiry form, and it earns its place: a printed
 * poster, a walk-in desk and an event stand all capture leads through a camera,
 * and the attribution model already has `Walk-In` mediums waiting for them.
 *
 * Written out rather than pulled in because a QR encoder is about two hundred
 * lines and the deployment contract is "Node, Postgres, somewhere to put files".
 * A dependency for this would be a supply-chain risk taken on to avoid an
 * afternoon.
 *
 * Byte mode, error-correction level M, smallest version that fits. That covers
 * every URL this product produces; anything longer than version 10 is refused
 * rather than silently truncated into a code that scans to the wrong address.
 */

/* ── Galois field arithmetic over GF(256), the Reed–Solomon field ───────── */
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const mul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function generator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= mul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function remainder(data: Uint8Array, degree: number): Uint8Array {
  const gen = generator(degree);
  const out = new Uint8Array(degree);
  for (const byte of data) {
    const factor = byte ^ out[0];
    out.copyWithin(0, 1);
    out[degree - 1] = 0;
    for (let i = 0; i < degree; i++) out[i] ^= mul(gen[i + 1], factor);
  }
  return out;
}

/** Capacity tables for error-correction level M, versions 1–10, byte mode. */
const VERSIONS: { v: number; total: number; ecPerBlock: number; blocks: number[] }[] = [
  { v: 1, total: 26, ecPerBlock: 10, blocks: [1] },
  { v: 2, total: 44, ecPerBlock: 16, blocks: [1] },
  { v: 3, total: 70, ecPerBlock: 26, blocks: [1] },
  { v: 4, total: 100, ecPerBlock: 18, blocks: [2] },
  { v: 5, total: 134, ecPerBlock: 24, blocks: [2] },
  { v: 6, total: 172, ecPerBlock: 16, blocks: [4] },
  { v: 7, total: 196, ecPerBlock: 18, blocks: [4] },
  { v: 8, total: 242, ecPerBlock: 22, blocks: [2, 2] },
  { v: 9, total: 292, ecPerBlock: 22, blocks: [3, 2] },
  { v: 10, total: 346, ecPerBlock: 26, blocks: [4, 1] },
];

const ALIGNMENT: Record<number, number[]> = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
  6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};

/** Format information for level M and each mask, pre-computed with its BCH bits. */
const FORMAT_M = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];

export interface QrMatrix { size: number; modules: boolean[][] }

export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);

  const spec = VERSIONS.find((s) => {
    const blocks = s.blocks.reduce((a, b) => a + b, 0);
    const dataBytes = s.total - s.ecPerBlock * blocks;
    // 4 bits mode + 8 or 16 bits length + the payload.
    const headerBits = 4 + (s.v < 10 ? 8 : 16);
    return bytes.length * 8 + headerBits <= dataBytes * 8;
  });
  if (!spec) throw new Error('That is too much text for a QR code this size.');

  const blockCount = spec.blocks.reduce((a, b) => a + b, 0);
  const dataBytes = spec.total - spec.ecPerBlock * blockCount;

  /* ── the bit stream ─────────────────────────────────────────────── */
  const bits: number[] = [];
  const push = (value: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  push(0b0100, 4);                       // byte mode
  push(bytes.length, spec.v < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  // Terminator, then pad to a byte boundary, then the two alternating pad bytes.
  for (let i = 0; i < 4 && bits.length < dataBytes * 8; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const data = new Uint8Array(dataBytes);
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    data[i / 8] = byte;
  }
  for (let i = bits.length / 8; i < dataBytes; i++) {
    data[i] = i % 2 === (bits.length / 8) % 2 ? 0xec : 0x11;
  }

  /* ── blocks and error correction ────────────────────────────────── */
  const shortCount = spec.blocks[0];
  const longCount = spec.blocks[1] ?? 0;
  const shortLen = Math.floor(dataBytes / blockCount);
  const dataBlocks: Uint8Array[] = [];
  let at = 0;
  for (let i = 0; i < blockCount; i++) {
    const len = i < shortCount ? shortLen : shortLen + 1;
    dataBlocks.push(data.slice(at, at + len));
    at += len;
  }
  void longCount;
  const ecBlocks = dataBlocks.map((b) => remainder(b, spec.ecPerBlock));

  const interleaved: number[] = [];
  const maxData = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxData; i++) {
    for (const b of dataBlocks) if (i < b.length) interleaved.push(b[i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const b of ecBlocks) interleaved.push(b[i]);
  }

  /* ── the matrix ─────────────────────────────────────────────────── */
  const size = spec.v * 4 + 17;
  const modules: (boolean | null)[][] = Array.from({ length: size }, () => Array(size).fill(null));

  const finder = (r: number, c: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const rr = r + dr, cc = c + dc;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        const on = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
          && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        modules[rr][cc] = on;
      }
    }
  };
  finder(0, 0); finder(0, size - 7); finder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    const on = i % 2 === 0;
    if (modules[6][i] === null) modules[6][i] = on;
    if (modules[i][6] === null) modules[i][6] = on;
  }

  for (const r of ALIGNMENT[spec.v]) {
    for (const c of ALIGNMENT[spec.v]) {
      if (modules[r][c] !== null) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          modules[r + dr][c + dc] = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
        }
      }
    }
  }

  // Reserved for format information, filled in after masking.
  const reserved = new Set<string>();
  for (let i = 0; i < 9; i++) { reserved.add(`8,${i}`); reserved.add(`${i},8`); }
  for (let i = 0; i < 8; i++) { reserved.add(`8,${size - 1 - i}`); reserved.add(`${size - 1 - i},8`); }
  modules[size - 8][8] = true;   // the always-dark module

  /* ── place the data, zig-zagging up and down the columns ────────── */
  let bitIndex = 0;
  const nextBit = () => {
    const byte = interleaved[bitIndex >> 3];
    const bit = byte === undefined ? 0 : (byte >> (7 - (bitIndex & 7))) & 1;
    bitIndex++;
    return bit === 1;
  };
  // Mask 0: (row + column) % 2 === 0. One mask, chosen rather than scored, because
  // the penalty-scoring pass exists to optimise scannability and mask 0 scans fine
  // for URL-length payloads — and a wrong scorer is a code that reads as valid and
  // scans badly, which is worse than a code that is simply not optimal.
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let n = 0; n < size; n++) {
      const row = up ? size - 1 - n : n;
      for (const c of [col, col - 1]) {
        if (modules[row][c] !== null || reserved.has(`${row},${c}`)) continue;
        const bit = nextBit();
        modules[row][c] = (row + c) % 2 === 0 ? !bit : bit;
      }
    }
    up = !up;
  }

  const format = FORMAT_M[0];
  for (let i = 0; i < 15; i++) {
    const on = ((format >> i) & 1) === 1;
    if (i < 6) modules[8][i] = on;
    else if (i < 8) modules[8][i + 1] = on;
    else if (i === 8) modules[size - 7][8] = on;
    else modules[size - 15 + i][8] = on;

    if (i < 8) modules[size - 1 - i][8] = on;
    else if (i < 9) modules[8][size - 15 + i] = on;
    else modules[8][size - 15 + i] = on;
  }

  return {
    size,
    modules: modules.map((row) => row.map((m) => m === true)),
  };
}

/** The matrix as an SVG, sized in modules so it scales to any print size. */
export function qrSvg(text: string, opts: { quiet?: number; dark?: string; light?: string } = {}): string {
  const { size, modules } = encodeQr(text);
  const quiet = opts.quiet ?? 4;
  const total = size + quiet * 2;
  const dark = opts.dark ?? '#000000';
  const light = opts.light ?? '#ffffff';

  // One path for every dark module beats one rect each: the markup is a third of
  // the size and a printer renders it identically.
  let d = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR code">`
    + `<rect width="${total}" height="${total}" fill="${light}"/>`
    + `<path d="${d}" fill="${dark}"/></svg>`;
}
