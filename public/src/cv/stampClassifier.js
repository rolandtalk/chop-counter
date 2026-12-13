import { projectPoint } from './homography.js';

/**
 * Classify each template cell as stamped (chopped) or empty by sampling
 * perspective-rectified pixels directly from the full-resolution RGBA frame.
 *
 * Tuned for black circular ink stamps on a light card background:
 * - Local paper luminance (85th percentile) handles shadows & lighting gradients
 * - Neutral-chroma black-ink filter rejects red/colored marks & glare
 * - Edge transition density & spatial span reject flat finger shadows & stray specks
 */
export function classifyCells(rgba, srcW, srcH, H, template, options = {}) {
  // sensitivity in [-1..+1]: 0 = balanced default, + = catches fainter ink, - = stricter
  const sensitivity = options.sensitivity ?? 0;
  const PATCH = 26;
  const PAD = 2; // inner 22x22 (~85% inner region) avoids dashed cell borders
  const INNER = PATCH - PAD * 2;
  const INNER_PIXELS = INNER * INNER;

  // Adaptive contrast multiplier adjusted by sensitivity slider
  // Dashed borders sit around 0.55..0.72 * bgLuma; black stamp ink sits below 0.45 * bgLuma
  const contrastMult = Math.max(0.22, Math.min(0.48, 0.36 - sensitivity * 0.09));
  const minContrastAbs = Math.max(32, 54 - sensitivity * 16);
  const maxInkLumaFrac = Math.max(0.48, Math.min(0.75, 0.62 + sensitivity * 0.1));
  const inkRatioThreshold = Math.max(0.035, 0.068 - sensitivity * 0.022);

  const lumaBuf = new Float32Array(INNER_PIXELS);
  const chromaBuf = new Float32Array(INNER_PIXELS);
  const sortedLuma = new Float32Array(INNER_PIXELS);
  const inkMask = new Uint8Array(INNER_PIXELS);

  const results = [];

  for (const cell of template.cells) {
    const cellW = cell.u1 - cell.u0;
    const cellH = cell.v1 - cell.v0;

    // Project 4 corners of this cell for live AR overlay rendering
    const corners = {
      tl: projectPoint(H, cell.u0, cell.v0),
      tr: projectPoint(H, cell.u1, cell.v0),
      br: projectPoint(H, cell.u1, cell.v1),
      bl: projectPoint(H, cell.u0, cell.v1),
    };

    // Sample inner 22x22 patch directly from full-res image via homography
    let idx = 0;
    for (let py = PAD; py < PATCH - PAD; py++) {
      const v = cell.v0 + ((py + 0.5) / PATCH) * cellH;
      for (let px = PAD; px < PATCH - PAD; px++) {
        const u = cell.u0 + ((px + 0.5) / PATCH) * cellW;
        const pt = projectPoint(H, u, v);
        const sx = Math.round(pt.x);
        const sy = Math.round(pt.y);
        if (sx < 0 || sx >= srcW || sy < 0 || sy >= srcH) {
          lumaBuf[idx] = 200;
          chromaBuf[idx] = 0;
          sortedLuma[idx] = 200;
        } else {
          const p = (sy * srcW + sx) * 4;
          const r = rgba[p];
          const g = rgba[p + 1];
          const b = rgba[p + 2];
          const l = 0.299 * r + 0.587 * g + 0.114 * b;
          const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
          const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
          lumaBuf[idx] = l;
          chromaBuf[idx] = mx - mn;
          sortedLuma[idx] = l;
        }
        idx++;
      }
    }

    sortedLuma.sort();
    const bgLuma = sortedLuma[Math.floor(INNER_PIXELS * 0.85)];
    const p05Luma = sortedLuma[Math.floor(INNER_PIXELS * 0.05)];
    const minLuma = sortedLuma[0];

    const contrastNeed = Math.max(minContrastAbs, bgLuma * contrastMult);
    const maxChroma = Math.max(62, bgLuma * 0.34);

    let inkCount = 0;
    let sumX = 0;
    let sumY = 0;
    let minInkX = INNER, maxInkX = -1, minInkY = INNER, maxInkY = -1;

    for (let y = 0; y < INNER; y++) {
      const rowOff = y * INNER;
      for (let x = 0; x < INNER; x++) {
        const i = rowOff + x;
        const l = lumaBuf[i];
        const c = chromaBuf[i];
        const contrast = bgLuma - l;
        const isBlackInk =
          contrast >= contrastNeed && c <= maxChroma && l < bgLuma * maxInkLumaFrac;
        if (isBlackInk) {
          inkMask[i] = 1;
          inkCount++;
          sumX += x;
          sumY += y;
          if (x < minInkX) minInkX = x;
          if (x > maxInkX) maxInkX = x;
          if (y < minInkY) minInkY = y;
          if (y > maxInkY) maxInkY = y;
        } else {
          inkMask[i] = 0;
        }
      }
    }

    const inkRatio = inkCount / INNER_PIXELS;

    // Count internal 0<->1 stroke transitions (circular stamp ring + text has many transitions;
    // a solid dark finger/object blocking the cell has very few transitions!)
    let transitions = 0;
    for (let y = 0; y < INNER; y++) {
      const rowOff = y * INNER;
      for (let x = 0; x < INNER; x++) {
        const v = inkMask[rowOff + x];
        if (x + 1 < INNER && v !== inkMask[rowOff + x + 1]) transitions++;
        if (y + 1 < INNER && v !== inkMask[rowOff + x + INNER]) transitions++;
      }
    }
    const transitionDensity = transitions / (INNER_PIXELS * 2);

    // Spatial span of ink pixels (reject tiny isolated dots or thin border slivers)
    let spanRatio = 0;
    let stampCenter = null;
    if (inkCount > 0) {
      const bw = (maxInkX - minInkX + 1) / INNER;
      const bh = (maxInkY - minInkY + 1) / INNER;
      spanRatio = Math.hypot(bw, bh) / Math.SQRT2;
      const cxFrac = (sumX / inkCount + PAD + 0.5) / PATCH;
      const cyFrac = (sumY / inkCount + PAD + 0.5) / PATCH;
      stampCenter = projectPoint(H, cell.u0 + cxFrac * cellW, cell.v0 + cyFrac * cellH);
    }

    const coreDarkDrop = bgLuma > 10 ? (bgLuma - p05Luma) / bgLuma : 0;

    // Compute structured confidence score (0..1)
    // Reject completely dark/occluded cells (inkRatio > 0.78) or empty cells (inkRatio < threshold)
    const inkScore = Math.min(1, inkRatio / (inkRatioThreshold * 2.2));
    const darknessScore = Math.min(1, coreDarkDrop / 0.55);
    const structureScore = Math.min(1, transitionDensity / 0.07);
    const spanScore = Math.min(1, spanRatio / 0.35);

    let confidence = 0;
    let isStamped = false;

    if (
      bgLuma >= 55 &&
      inkRatio >= inkRatioThreshold &&
      inkRatio <= 0.78 &&
      spanRatio >= 0.24 &&
      transitionDensity >= 0.032 &&
      coreDarkDrop >= 0.26
    ) {
      confidence = Math.min(
        1,
        inkScore * 0.42 + darknessScore * 0.26 + structureScore * 0.2 + spanScore * 0.12
      );
      isStamped = confidence >= 0.48;
    } else {
      confidence = Math.min(0.4, inkScore * 0.5 * structureScore);
      isStamped = false;
    }

    results.push({
      id: cell.id,
      label: cell.label,
      row: cell.row,
      col: cell.col,
      corners,
      stampCenter,
      isStamped,
      confidence,
      metrics: {
        inkRatio,
        bgLuma,
        minLuma,
        coreDarkDrop,
        transitionDensity,
        spanRatio,
      },
    });
  }

  return results;
}
