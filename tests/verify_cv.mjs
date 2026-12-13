import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StampCounterEngine } from '../public/src/cv/engine.js';

const EXPECTED_IDS = [3, 4, 6, 7, 8, 9, 10, 13, 14, 15, 16, 17, 18, 21, 22];

function loadImageAsRgba(imagePath) {
  const tmpBmp = `/tmp/chopped_test_${Date.now()}.bmp`;
  execFileSync('sips', ['-s', 'format', 'bmp', imagePath, '--out', tmpBmp], { stdio: 'ignore' });
  const buf = fs.readFileSync(tmpBmp);
  fs.unlinkSync(tmpBmp);

  const dataOffset = buf.readUInt32LE(10);
  const width = buf.readInt32LE(18);
  const heightRaw = buf.readInt32LE(22);
  const height = Math.abs(heightRaw);
  const topDown = heightRaw < 0;
  const bpp = buf.readUInt16LE(28);
  const bytesPerPixel = bpp / 8;
  const rowStride = Math.floor((width * bpp + 31) / 32) * 4;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : height - 1 - y;
    for (let x = 0; x < width; x++) {
      const s = dataOffset + srcRow * rowStride + x * bytesPerPixel;
      const d = (y * width + x) * 4;
      data[d] = buf[s + 2];
      data[d + 1] = buf[s + 1];
      data[d + 2] = buf[s];
      data[d + 3] = 255;
    }
  }
  return { width, height, data };
}

/**
 * Create a synthetic camera scene: place card onto a background with rotation, scale,
 * optional 3D perspective keystone, brightness, shadow gradient, and color cast.
 */
function synthesizeCameraFrame(card, opts) {
  const {
    outW = 720,
    outH = 960,
    scale = 0.68,
    angleDeg = 0,
    keystone = 0, // perspective trapezoid factor
    bgColor = [95, 72, 54], // wooden desk
    brightness = 1.0,
    shadowGrad = 0, // 0..0.45 diagonal shadow
    warmCast = [1, 1, 1],
  } = opts;

  const out = new Uint8ClampedArray(outW * outH * 4);
  const rad = (-angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const cx = outW * 0.52;
  const cy = outH * 0.51;
  const targetH = outH * scale;
  const targetW = targetH * (card.width / card.height);

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const dx = x - cx;
      const dy = y - cy;
      // Rotate into card space
      let rx = dx * cos - dy * sin;
      let ry = dx * sin + dy * cos;

      // Inverse keystone
      const vNorm = ry / targetH + 0.5;
      const perspScale = 1 + keystone * (vNorm - 0.5);
      rx /= perspScale;

      const u = rx / targetW + 0.5;
      const v = vNorm;

      let r, g, b;
      if (u >= 0 && u < 1 && v >= 0 && v < 1) {
        const sx = Math.min(card.width - 1, Math.floor(u * card.width));
        const sy = Math.min(card.height - 1, Math.floor(v * card.height));
        const si = (sy * card.width + sx) * 4;
        r = card.data[si];
        g = card.data[si + 1];
        b = card.data[si + 2];
      } else {
        // Textured background
        const grain = ((x * 7 + y * 13) % 19) - 9;
        r = bgColor[0] + grain;
        g = bgColor[1] + grain;
        b = bgColor[2] + grain;
      }

      const grad = 1 - shadowGrad * ((x / outW + y / outH) * 0.5);
      const mult = brightness * grad;
      const di = (y * outW + x) * 4;
      out[di] = Math.max(0, Math.min(255, Math.round(r * mult * warmCast[0])));
      out[di + 1] = Math.max(0, Math.min(255, Math.round(g * mult * warmCast[1])));
      out[di + 2] = Math.max(0, Math.min(255, Math.round(b * mult * warmCast[2])));
      out[di + 3] = 255;
    }
  }
  return { width: outW, height: outH, data: out };
}

function runTest(name, frame) {
  const engine = new StampCounterEngine('budai-music-23');
  const res = engine.processFrame(frame.data, frame.width, frame.height, { singleShot: true });
  const gotIds = res.cells.filter((c) => c.isStamped).map((c) => c.id);
  const exactMatch =
    res.locked &&
    gotIds.length === EXPECTED_IDS.length &&
    gotIds.every((id, i) => id === EXPECTED_IDS[i]);

  console.log(
    `${exactMatch ? 'PASS' : 'FAIL'} | ${name.padEnd(42)} | locked=${res.locked} | count=${String(res.stampedCount).padStart(2)}/15 | ${res.elapsedMs.toFixed(1)}ms`
  );
  if (!exactMatch) {
    console.log('   Expected:', EXPECTED_IDS.join(','));
    console.log('   Got     :', gotIds.join(','));
    if (res.panelQuad) {
      console.log('   Quad    :', JSON.stringify(res.panelQuad));
    }
    for (const c of res.cells) {
      const exp = EXPECTED_IDS.includes(c.id);
      if (exp !== c.isStamped) {
        console.log(`   Mismatch cell ${c.label}: exp=${exp}, got=${c.isStamped}, conf=${c.confidence.toFixed(2)}, metrics=`, c.metrics);
      }
    }
  }
  return exactMatch;
}

function runNoCardTest(name) {
  const outW = 640, outH = 840;
  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const grain = ((x * 5 + y * 11) % 21) - 10;
      const i = (y * outW + x) * 4;
      out[i] = 105 + grain;
      out[i + 1] = 82 + grain;
      out[i + 2] = 62 + grain;
      out[i + 3] = 255;
    }
  }
  const engine = new StampCounterEngine('budai-music-23');
  const res = engine.processFrame(out, outW, outH, { singleShot: true });
  const ok = !res.locked && res.stampedCount === 0;
  console.log(
    `${ok ? 'PASS' : 'FAIL'} | ${name.padEnd(42)} | locked=${res.locked} | count=${String(res.stampedCount).padStart(2)}/0  | ${res.elapsedMs.toFixed(1)}ms`
  );
  return ok;
}

function runVideoSequenceTest(name, cardImg) {
  const engine = new StampCounterEngine('budai-music-23');
  const counts = [];
  let totalMs = 0;
  for (let f = 0; f < 10; f++) {
    const jitterAngle = Math.sin(f * 0.9) * 3.5;
    const jitterScale = 0.68 + Math.cos(f * 0.7) * 0.025;
    const frame = synthesizeCameraFrame(cardImg, {
      scale: jitterScale,
      angleDeg: jitterAngle,
      bgColor: [75, 62, 50],
    });
    const res = engine.processFrame(frame.data, frame.width, frame.height, { singleShot: false });
    counts.push(res.stampedCount);
    totalMs += res.elapsedMs;
  }
  const ok = counts.every((c) => c === 15);
  console.log(
    `${ok ? 'PASS' : 'FAIL'} | ${name.padEnd(42)} | frames=[${counts.join(',')}] | avg ${(totalMs / counts.length).toFixed(1)}ms`
  );
  return ok;
}

const samplePath = fileURLToPath(new URL('../public/assets/sample-card.jpg', import.meta.url));
const card = loadImageAsRgba(samplePath);

const results = [
  runTest('1. Original sample photo (767x1024)', card),
  runTest(
    '2. Wooden desk + 62% scale + 11° rot',
    synthesizeCameraFrame(card, { scale: 0.62, angleDeg: 11, bgColor: [92, 68, 48] })
  ),
  runTest(
    '3. Bright white table + 68% + -8° rot',
    synthesizeCameraFrame(card, { scale: 0.68, angleDeg: -8, bgColor: [238, 238, 236] })
  ),
  runTest(
    '4. 3D keystone tilt + dim booth (0.55x)',
    synthesizeCameraFrame(card, { scale: 0.72, angleDeg: 4, keystone: 0.16, brightness: 0.55, bgColor: [55, 58, 65] })
  ),
  runTest(
    '5. Diagonal shadow + cool LED light cast',
    synthesizeCameraFrame(card, { scale: 0.70, angleDeg: -5, shadowGrad: 0.38, warmCast: [0.92, 0.98, 1.06], bgColor: [120, 125, 130] })
  ),
  runNoCardTest('6. Empty wooden desk (no false lock)'),
  runVideoSequenceTest('7. 10-frame handheld live video jitter', card),
  runTest(
    '8. Small angled card on white desk (0.48x)',
    synthesizeCameraFrame(card, {
      outW: 720,
      outH: 540,
      scale: 0.78,
      angleDeg: 2,
      keystone: 0.22,
      bgColor: [204, 196, 188],
      brightness: 0.92,
    })
  ),
];

const passed = results.filter(Boolean).length;
console.log(`\nSummary: ${passed}/${results.length} scenarios passed.`);
if (passed !== results.length) process.exit(1);
