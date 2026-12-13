import {
  homographyFromUnitSquare,
  isValidConvexQuad,
  quadArea,
  dist,
  projectPoint,
} from './homography.js';

/**
 * Downsample RGBA image to a small working buffer for fast panel segmentation (<3ms).
 */
function downsample(rgba, srcW, srcH, maxDim = 220) {
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(32, Math.round(srcW * scale));
  const h = Math.max(32, Math.round(srcH * scale));
  const luma = new Uint8Array(w * h);
  const warmth = new Int16Array(w * h); // R - B
  const sat = new Uint8Array(w * h); // 0..255

  const invScaleX = srcW / w;
  const invScaleY = srcH / h;

  for (let y = 0; y < h; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y + 0.5) * invScaleY));
    const rowOff = sy * srcW;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x + 0.5) * invScaleX));
      const idx = (rowOff + sx) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const i = y * w + x;
      luma[i] = (77 * r + 150 * g + 29 * b) >> 8;
      warmth[i] = r - b;
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      sat[i] = mx > 0 ? Math.round(((mx - mn) * 255) / mx) : 0;
    }
  }

  return { w, h, scaleX: srcW / w, scaleY: srcH / h, luma, warmth, sat };
}

/**
 * Compute percentile (0..1) of a Uint8Array using a 256-bin histogram.
 */
function histogramPercentile(arr, p) {
  const hist = new Int32Array(256);
  for (let i = 0; i < arr.length; i++) hist[arr[i]]++;
  const target = arr.length * p;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target) return v;
  }
  return 255;
}

/**
 * Fast 3x3 morphological closing (dilate then erode) on binary mask.
 * Bridges thin text underlines inside the cream panel without crossing the wide outer frame.
 */
function morphClose3x3(mask, w, h) {
  const dil = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (
        mask[i] ||
        mask[i - 1] ||
        mask[i + 1] ||
        mask[i - w] ||
        mask[i + w]
      ) {
        dil[i] = 1;
      }
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (
        dil[i] &&
        dil[i - 1] &&
        dil[i + 1] &&
        dil[i - w] &&
        dil[i + w]
      ) {
        out[i] = 1;
      }
    }
  }
  return out;
}

/**
 * Connected components on binary mask (0/1), returning candidate component stats.
 */
function findConnectedComponents(mask, w, h) {
  const labels = new Int32Array(w * h);
  const parent = [0];
  let nextLabel = 1;

  function find(a) {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  }

  function union(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  }

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (!mask[i]) continue;
      const left = x > 0 ? labels[i - 1] : 0;
      const up = y > 0 ? labels[i - w] : 0;
      if (!left && !up) {
        labels[i] = nextLabel;
        parent.push(nextLabel);
        nextLabel++;
      } else if (left && !up) {
        labels[i] = left;
      } else if (!left && up) {
        labels[i] = up;
      } else {
        labels[i] = left < up ? left : up;
        if (left !== up) union(left, up);
      }
    }
  }

  const stats = new Map();
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const l = labels[row + x];
      if (!l) continue;
      const root = find(l);
      labels[row + x] = root;
      let s = stats.get(root);
      if (!s) {
        s = { id: root, area: 0, minX: x, maxX: x, minY: y, maxY: y };
        stats.set(root, s);
      }
      s.area++;
      if (x < s.minX) s.minX = x;
      if (x > s.maxX) s.maxX = x;
      if (y < s.minY) s.minY = y;
      if (y > s.maxY) s.maxY = y;
    }
  }

  return { labels, components: Array.from(stats.values()) };
}

/**
 * Fill internal holes of a single component (stamps, text) via flood-fill from image border.
 */
function buildFilledComponentMask(labels, compId, w, h) {
  const filled = new Uint8Array(w * h);
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  // Seed flood-fill from all border pixels that are NOT part of compId
  for (let x = 0; x < w; x++) {
    const top = x;
    const bot = (h - 1) * w + x;
    if (labels[top] !== compId && !visited[top]) {
      visited[top] = 1;
      queue[tail++] = top;
    }
    if (labels[bot] !== compId && !visited[bot]) {
      visited[bot] = 1;
      queue[tail++] = bot;
    }
  }
  for (let y = 1; y < h - 1; y++) {
    const left = y * w;
    const right = y * w + (w - 1);
    if (labels[left] !== compId && !visited[left]) {
      visited[left] = 1;
      queue[tail++] = left;
    }
    if (labels[right] !== compId && !visited[right]) {
      visited[right] = 1;
      queue[tail++] = right;
    }
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) {
      const n = idx - 1;
      if (!visited[n] && labels[n] !== compId) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
    if (x + 1 < w) {
      const n = idx + 1;
      if (!visited[n] && labels[n] !== compId) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
    if (y > 0) {
      const n = idx - w;
      if (!visited[n] && labels[n] !== compId) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
    if (y + 1 < h) {
      const n = idx + w;
      if (!visited[n] && labels[n] !== compId) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
  }

  let area = 0;
  for (let i = 0; i < w * h; i++) {
    if (!visited[i]) {
      filled[i] = 1;
      area++;
    }
  }
  return { filled, area };
}

/**
 * Robust Theil-Sen line fit y = m * x + b (resistant to outliers like rounded corners or horn).
 */
function fitLineTheilSen(points) {
  if (points.length < 3) return null;
  const slopes = [];
  const n = points.length;
  // Subsample pairs if many points
  const step = n > 28 ? Math.ceil(n / 28) : 1;
  for (let i = 0; i < n; i += step) {
    for (let j = i + 1; j < n; j += step) {
      const dx = points[j][0] - points[i][0];
      if (Math.abs(dx) < 1e-4) continue;
      slopes.push((points[j][1] - points[i][1]) / dx);
    }
  }
  if (slopes.length === 0) return null;
  slopes.sort((a, b) => a - b);
  const m = slopes[slopes.length >> 1];

  const intercepts = points.map(([x, y]) => y - m * x);
  intercepts.sort((a, b) => a - b);
  const b = intercepts[intercepts.length >> 1];

  // Refine with inliers (Huber-like trimmed OLS)
  const residuals = points.map(([x, y]) => Math.abs(y - (m * x + b)));
  const sortedRes = residuals.slice().sort((a, b2) => a - b2);
  const mad = Math.max(0.8, sortedRes[Math.floor(sortedRes.length * 0.65)] * 2.2);

  let sx = 0, sy = 0, sxx = 0, sxy = 0, cnt = 0;
  for (let i = 0; i < n; i++) {
    if (residuals[i] <= mad) {
      const [x, y] = points[i];
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
      cnt++;
    }
  }
  if (cnt >= 3) {
    const denom = cnt * sxx - sx * sx;
    if (Math.abs(denom) > 1e-6) {
      const mRef = (cnt * sxy - sx * sy) / denom;
      const bRef = (sy - mRef * sx) / cnt;
      return { m: mRef, b: bRef, inliers: cnt / n };
    }
  }
  return { m, b, inliers: 0.5 };
}

/**
 * Intersect horizontal line q = mH * p + bH with vertical line p = mV * q + bV.
 */
function intersectHV(lineH, lineV) {
  // p = mV * (mH * p + bH) + bV  =>  p * (1 - mV * mH) = mV * bH + bV
  const denom = 1 - lineV.m * lineH.m;
  if (Math.abs(denom) < 1e-6) return null;
  const p = (lineV.m * lineH.b + lineV.b) / denom;
  const q = lineH.m * p + lineH.b;
  return { p, q };
}

function inAnyRange(val, ranges) {
  for (const [lo, hi] of ranges) {
    if (val >= lo && val <= hi) return true;
  }
  return false;
}

/**
 * Fit the 4 corners of the cream panel from its hole-filled binary mask.
 */
function fitPanelQuad(filled, w, h, template) {
  // 1. Compute centroid & 2nd moments for PCA orientation
  let m00 = 0, m10 = 0, m01 = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (filled[row + x]) {
        m00++;
        m10 += x;
        m01 += y;
      }
    }
  }
  if (m00 < 200) return null;
  const cx = m10 / m00;
  const cy = m01 / m00;

  let mu20 = 0, mu02 = 0, mu11 = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      if (filled[row + x]) {
        const dx = x - cx;
        mu20 += dx * dx;
        mu02 += dy * dy;
        mu11 += dx * dy;
      }
    }
  }

  // Major axis angle (along the longer side = vertical axis of the portrait panel!)
  let majorAngle = 0.5 * Math.atan2(2 * mu11, mu20 - mu02);
  let vx = Math.cos(majorAngle);
  let vy = Math.sin(majorAngle);

  // Ensure v-axis points downward (portrait vertical) and u-axis points rightward
  if (Math.abs(vy) < Math.abs(vx)) {
    // Swap if major axis ended up roughly horizontal (e.g. heavy tilt)
    const tx = vx;
    vx = -vy;
    vy = tx;
  }
  if (vy < 0) {
    vx = -vx;
    vy = -vy;
  }
  // Right-handed screen axes: u = (vy, -vx) points right when v = (0, 1)
  const ux = vy;
  const uy = -vx;

  // 2. Project mask pixels into rotated (p, q) frame and find extents
  let pMin = Infinity, pMax = -Infinity;
  let qMin = Infinity, qMax = -Infinity;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      if (!filled[row + x]) continue;
      const dx = x - cx;
      const p = dx * ux + dy * uy;
      const q = dx * vx + dy * vy;
      if (p < pMin) pMin = p;
      if (p > pMax) pMax = p;
      if (q < qMin) qMin = q;
      if (q > qMax) qMax = q;
    }
  }

  const spanP = pMax - pMin;
  const spanQ = qMax - qMin;
  if (spanP < 25 || spanQ < 25) return null;

  // 3. Bin boundary extremes along p and q
  const BINS = 56;
  const leftP = new Float32Array(BINS).fill(Infinity);
  const rightP = new Float32Array(BINS).fill(-Infinity);
  const topQ = new Float32Array(BINS).fill(Infinity);
  const botQ = new Float32Array(BINS).fill(-Infinity);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      if (!filled[row + x]) continue;
      const dx = x - cx;
      const p = dx * ux + dy * uy;
      const q = dx * vx + dy * vy;
      const bp = Math.min(BINS - 1, Math.max(0, Math.floor(((p - pMin) / spanP) * BINS)));
      const bq = Math.min(BINS - 1, Math.max(0, Math.floor(((q - qMin) / spanQ) * BINS)));
      if (p < leftP[bq]) leftP[bq] = p;
      if (p > rightP[bq]) rightP[bq] = p;
      if (q < topQ[bp]) topQ[bp] = q;
      if (q > botQ[bp]) botQ[bp] = q;
    }
  }

  const edges = template.cleanEdges || {
    topRanges: [[0.1, 0.9]],
    bottomRanges: [[0.1, 0.9]],
    leftRanges: [[0.12, 0.88]],
    rightRanges: [[0.12, 0.88]],
  };

  // Collect clean edge points:
  // Vertical lines fitted as p = m * q + b  -> points [q, p]
  // Horizontal lines fitted as q = m * p + b -> points [p, q]
  const leftPts = [];
  const rightPts = [];
  const topPts = [];
  const botPts = [];

  for (let i = 0; i < BINS; i++) {
    const frac = (i + 0.5) / BINS;
    const qCenter = qMin + frac * spanQ;
    const pCenter = pMin + frac * spanP;

    if (leftP[i] < Infinity && inAnyRange(frac, edges.leftRanges)) {
      leftPts.push([qCenter, leftP[i]]);
    }
    if (rightP[i] > -Infinity && inAnyRange(frac, edges.rightRanges)) {
      rightPts.push([qCenter, rightP[i]]);
    }
    if (topQ[i] < Infinity && inAnyRange(frac, edges.topRanges)) {
      topPts.push([pCenter, topQ[i]]);
    }
    if (botQ[i] > -Infinity && inAnyRange(frac, edges.bottomRanges)) {
      botPts.push([pCenter, botQ[i]]);
    }
  }

  const lineLeft = fitLineTheilSen(leftPts);
  const lineRight = fitLineTheilSen(rightPts);
  const lineBot = fitLineTheilSen(botPts);

  if (!lineLeft || !lineRight || !lineBot) return null;

  // Guard top edge against downward erosion from header text / red "已兌換" stamps on the top-right:
  // Any text/stamp near the top edge can only push topQ[bp] DOWNWARD (larger q), never upward into the blue frame.
  // Measure each top sample's vertical offset relative to the clean bottom edge slope (lineBot.m):
  //   relQ = q - lineBot.m * p   (smaller = closer to the true top edge)
  let lineTop = null;
  if (topPts.length >= 3) {
    const withRel = topPts.map(([p, q]) => ({ p, q, rel: q - lineBot.m * p }));
    withRel.sort((a, b) => a.rel - b.rel);
    // Reference upper envelope (15th percentile of smallest rel values)
    const refRel = withRel[Math.floor(withRel.length * 0.15)].rel;
    const envelopeTol = Math.max(1.5, spanQ * 0.022);
    const cleanTopPts = withRel
      .filter((item) => item.rel <= refRel + envelopeTol)
      .map((item) => [item.p, item.q]);

    const rawTop = fitLineTheilSen(cleanTopPts);
    // Check if the clean top points span both sides (p width > 50% of panel) AND stay tightly parallel to bottom edge
    let pLo = Infinity, pHi = -Infinity;
    for (const [p] of cleanTopPts) {
      if (p < pLo) pLo = p;
      if (p > pHi) pHi = p;
    }
    const topSpanFrac = (pHi - pLo) / Math.max(1, spanP);
    const slopeDiff = rawTop ? Math.abs(Math.atan(rawTop.m) - Math.atan(lineBot.m)) : Infinity;

    if (rawTop && topSpanFrac >= 0.5 && slopeDiff <= 0.035) {
      lineTop = rawTop;
    } else if (cleanTopPts.length >= 2) {
      // One shoulder (typically top-right under red stamps/header text) was eroded:
      // anchor top edge through the clean upper-envelope points parallel to the bottom edge!
      const rels = cleanTopPts.map(([p, q]) => q - lineBot.m * p).sort((a, b) => a - b);
      const medB = rels[rels.length >> 1];
      lineTop = { m: lineBot.m, b: medB, inliers: cleanTopPts.length / topPts.length };
    }
  }
  if (!lineTop) return null;

  const tlPQ = intersectHV(lineTop, lineLeft);
  const trPQ = intersectHV(lineTop, lineRight);
  const brPQ = intersectHV(lineBot, lineRight);
  const blPQ = intersectHV(lineBot, lineLeft);
  if (!tlPQ || !trPQ || !brPQ || !blPQ) return null;

  const toImg = ({ p, q }) => ({
    x: cx + p * ux + q * vx,
    y: cy + p * uy + q * vy,
  });

  const quad = {
    tl: toImg(tlPQ),
    tr: toImg(trPQ),
    br: toImg(brPQ),
    bl: toImg(blPQ),
  };

  if (!isValidConvexQuad(quad)) return null;

  // Validate aspect ratio & side symmetry
  const topLen = dist(quad.tl, quad.tr);
  const botLen = dist(quad.bl, quad.br);
  const leftLen = dist(quad.tl, quad.bl);
  const rightLen = dist(quad.tr, quad.br);
  const avgW = (topLen + botLen) * 0.5;
  const avgH = (leftLen + rightLen) * 0.5;
  if (avgW < 24 || avgH < 24) return null;

  const aspect = avgW / avgH;
  const targetAspect = template.panelAspect || 0.858;
  const aspectRatioErr = Math.abs(aspect - targetAspect) / targetAspect;
  if (aspectRatioErr > 0.35) return null;

  // Opposite edges shouldn't be wildly skewed (> 1.45x difference)
  const wRatio = Math.max(topLen, botLen) / Math.max(1, Math.min(topLen, botLen));
  const hRatio = Math.max(leftLen, rightLen) / Math.max(1, Math.min(leftLen, rightLen));
  if (wRatio > 1.45 || hRatio > 1.45) return null;

  // Penalize non-parallel top/bottom or left/right drift beyond normal perspective
  const angleDiffTB = Math.abs(Math.atan(lineTop.m) - Math.atan(lineBot.m));
  const angleDiffLR = Math.abs(Math.atan(lineLeft.m) - Math.atan(lineRight.m));
  // Under real 3D table tilt, left/right edges naturally converge (keystone), while top/bottom stay nearly parallel
  if (angleDiffTB > 0.16 || angleDiffLR > 0.36) return null;

  const parallelScore = Math.max(0.25, 1 - angleDiffTB * 2.2 - angleDiffLR * 0.6);
  const fitQuality =
    ((lineLeft.inliers + lineRight.inliers + lineTop.inliers + lineBot.inliers) * 0.25) *
    Math.max(0.2, 1 - aspectRatioErr) *
    parallelScore;

  return { quad, fitQuality, area: quadArea(quad) };
}

/**
 * Evaluate whether the border immediately outside the quad's left & right sides
 * is cooler / darker (matching the steel-blue card frame surrounding the cream panel).
 */
function scoreFrameContrast(quad, ds) {
  const H = homographyFromUnitSquare(quad);
  if (!H) return 0;

  let insideWarmth = 0, insideLuma = 0, inCnt = 0;
  let outsideWarmth = 0, outsideLuma = 0, outCnt = 0;

  const sample = (u, v) => {
    const pt = projectPoint(H, u, v);
    const x = Math.round(pt.x);
    const y = Math.round(pt.y);
    if (x < 0 || x >= ds.w || y < 0 || y >= ds.h) return null;
    const i = y * ds.w + x;
    return { w: ds.warmth[i], l: ds.luma[i] };
  };

  for (let k = 0; k < 10; k++) {
    const v = 0.16 + k * 0.06;
    for (const u of [0.03, 0.97]) {
      const s = sample(u, v);
      if (s) {
        insideWarmth += s.w;
        insideLuma += s.l;
        inCnt++;
      }
    }
    for (const u of [-0.045, 1.045]) {
      const s = sample(u, v);
      if (s) {
        outsideWarmth += s.w;
        outsideLuma += s.l;
        outCnt++;
      }
    }
  }

  if (inCnt < 6 || outCnt < 6) return 0;
  const warmthDrop = insideWarmth / inCnt - outsideWarmth / outCnt;
  const lumaDrop = insideLuma / inCnt - outsideLuma / outCnt;
  // Positive score when inside is warmer AND brighter than the outer steel-blue frame
  return Math.max(-0.5, Math.min(1.5, warmthDrop / 25 + lumaDrop / 60));
}

/**
 * Micro-refine the quad alignment by checking dashed cell border contrast along
 * small canonical (du, dv) shifts (±0.025). Locks the 23 boxes right onto the printed dashed grid.
 */
function microAlignGrid(quad, rgba, srcW, srcH, template) {
  const H0 = homographyFromUnitSquare(quad);
  if (!H0) return quad;

  const { xStart, xPitch, cellW, yStart, yPitch, cellH, cols, rows } = template.grid;
  // Build expected dashed vertical edge u-positions and horizontal edge v-positions
  const uEdges = [];
  for (let c = 0; c < cols; c++) {
    uEdges.push(xStart + c * xPitch);
    uEdges.push(xStart + c * xPitch + cellW);
  }
  const vEdges = [];
  for (let r = 0; r < rows; r++) {
    vEdges.push(yStart + r * yPitch);
    vEdges.push(yStart + r * yPitch + cellH);
  }

  function sampleLuma(u, v) {
    const pt = projectPoint(H0, u, v);
    const x = Math.round(pt.x);
    const y = Math.round(pt.y);
    if (x < 0 || x >= srcW || y < 0 || y >= srcH) return 220;
    const idx = (y * srcW + x) * 4;
    return (77 * rgba[idx] + 150 * rgba[idx + 1] + 29 * rgba[idx + 2]) >> 8;
  }

  // Score how well dashed-border pixels (moderate relative dip 10%..34% below cream,
  // excluding black stamps which dip >45%) align at shift (du, dv)
  function scoreShift(du, dv) {
    let score = 0;
    // Vertical dashed borders
    for (let ei = 0; ei < uEdges.length; ei++) {
      const u = uEdges[ei] + du;
      for (let r = 0; r < 4; r++) {
        for (const frac of [0.22, 0.5, 0.78]) {
          const v = yStart + r * yPitch + cellH * frac + dv;
          const center = sampleLuma(u, v);
          const sideL = sampleLuma(u - 0.012, v);
          const sideR = sampleLuma(u + 0.012, v);
          const bg = Math.max(sideL, sideR);
          if (bg > 40) {
            const dipFrac = (bg - center) / bg;
            if (dipFrac > 0.1 && dipFrac < 0.36) {
              score += dipFrac;
            }
          }
        }
      }
    }
    // Horizontal dashed borders
    for (let ei = 0; ei < vEdges.length; ei++) {
      const v = vEdges[ei] + dv;
      for (let c = 0; c < 4; c++) {
        for (const frac of [0.22, 0.5, 0.78]) {
          const u = xStart + c * xPitch + cellW * frac + du;
          const center = sampleLuma(u, v);
          const sideU = sampleLuma(u, v - 0.012);
          const sideD = sampleLuma(u, v + 0.012);
          const bg = Math.max(sideU, sideD);
          if (bg > 40) {
            const dipFrac = (bg - center) / bg;
            if (dipFrac > 0.1 && dipFrac < 0.36) {
              score += dipFrac;
            }
          }
        }
      }
    }
    return score;
  }

  let bestDu = 0;
  let bestDv = 0;
  let bestScore = scoreShift(0, 0);

  // Coarse 1D search bounded strictly inside half-gutter so lines never alias onto adjacent rows/cols
  for (let du = -0.012; du <= 0.0121; du += 0.003) {
    const s = scoreShift(du, 0);
    if (s > bestScore) {
      bestScore = s;
      bestDu = du;
    }
  }
  for (let dv = -0.009; dv <= 0.0091; dv += 0.003) {
    const s = scoreShift(bestDu, dv);
    if (s > bestScore) {
      bestScore = s;
      bestDv = dv;
    }
  }

  if (Math.abs(bestDu) < 1e-4 && Math.abs(bestDv) < 1e-4) return quad;

  // Apply (bestDu, bestDv) shift to the 4 canonical corners via H0
  return {
    tl: projectPoint(H0, bestDu, bestDv),
    tr: projectPoint(H0, 1 + bestDu, bestDv),
    br: projectPoint(H0, 1 + bestDu, 1 + bestDv),
    bl: projectPoint(H0, bestDu, 1 + bestDv),
  };
}

/**
 * Automatically detect the inner cream panel quad of the stamp card in an RGBA frame.
 * Returns { quad, confidence } in full source-image pixel coordinates, or null if not found.
 */
export function detectPanelQuad(rgba, srcW, srcH, template) {
  const ds = downsample(rgba, srcW, srcH, 260);
  const { w, h, scaleX, scaleY, luma, warmth, sat } = ds;
  const totalPixels = w * h;

  const p70Luma = histogramPercentile(luma, 0.7);
  const lumaFloor = Math.max(48, Math.min(180, p70Luma - 38));

  // Try three illumination-tolerant passes:
  // 0: standard & dim warm cream (low saturation excludes yellow horn graphics, warmth > 4 excludes cool blue border & white bottom wave)
  // 1: cool LED / neutral white-balance cream
  // 2: strong shadow gradient fallback
  const passes = [
    { minWarmth: 4, maxWarmth: 78, maxSat: 72, lumaMin: lumaFloor },
    { minWarmth: -4, maxWarmth: 85, maxSat: 78, lumaMin: Math.max(44, lumaFloor - 24) },
    { minWarmth: -10, maxWarmth: 92, maxSat: 86, lumaMin: Math.max(38, lumaFloor - 42) },
  ];

  let bestResult = null;

  for (let passIdx = 0; passIdx < passes.length; passIdx++) {
    const cfg = passes[passIdx];
    const rawMask = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i++) {
      if (
        luma[i] >= cfg.lumaMin &&
        warmth[i] >= cfg.minWarmth &&
        warmth[i] <= cfg.maxWarmth &&
        sat[i] <= cfg.maxSat
      ) {
        rawMask[i] = 1;
      }
    }
    const mask = morphClose3x3(rawMask, w, h);

    const { labels, components } = findConnectedComponents(mask, w, h);
    // Filter candidates by reasonable raw area (at least 4% of image)
    const candidates = components
      .filter((c) => c.area >= totalPixels * 0.04 && c.area <= totalPixels * 0.88)
      .sort((a, b) => b.area - a.area)
      .slice(0, 4);

    for (const comp of candidates) {
      const { filled, area: filledArea } = buildFilledComponentMask(labels, comp.id, w, h);
      if (filledArea < totalPixels * 0.07 || filledArea > totalPixels * 0.9) continue;

      const fitted = fitPanelQuad(filled, w, h, template);
      if (!fitted) continue;

      // Area consistency between filled mask and fitted quad
      const fillRatio = filledArea / Math.max(1, fitted.area);
      if (fillRatio < 0.65 || fillRatio > 1.25) continue;

      const frameScore = scoreFrameContrast(fitted.quad, ds);
      const totalScore =
        fitted.fitQuality * 0.6 +
        Math.min(1, filledArea / (totalPixels * 0.45)) * 0.25 +
        frameScore * 0.5 -
        passIdx * 0.06;

      if (!bestResult || totalScore > bestResult.score) {
        bestResult = {
          score: totalScore,
          fitQuality: fitted.fitQuality,
          frameScore,
          quadDs: fitted.quad,
          confidence: Math.max(0, Math.min(1, totalScore)),
        };
      }
    }

    // Stop early only when we have a crisp, parallel, high-confidence panel lock
    if (bestResult && bestResult.fitQuality > 0.72 && bestResult.frameScore > 0.35) {
      break;
    }
  }

  if (!bestResult || bestResult.score < 0.35) return null;

  // Scale quad from downsampled space back to full source image pixels
  const fullQuad = {
    tl: { x: bestResult.quadDs.tl.x * scaleX, y: bestResult.quadDs.tl.y * scaleY },
    tr: { x: bestResult.quadDs.tr.x * scaleX, y: bestResult.quadDs.tr.y * scaleY },
    br: { x: bestResult.quadDs.br.x * scaleX, y: bestResult.quadDs.br.y * scaleY },
    bl: { x: bestResult.quadDs.bl.x * scaleX, y: bestResult.quadDs.bl.y * scaleY },
  };

  // Micro-align to dashed grid lines for pixel-sharp cell boxes
  const refinedQuad = microAlignGrid(fullQuad, rgba, srcW, srcH, template);

  return {
    quad: refinedQuad,
    confidence: bestResult.confidence,
  };
}
