/**
 * Projective 3x3 Homography solver & 2D quad geometry utilities.
 */

/**
 * Compute 3x3 homography H mapping unit square:
 *   (0,0)->tl, (1,0)->tr, (1,1)->br, (0,1)->bl
 * Returns Float64Array(9) in row-major order, or null if degenerate.
 */
export function homographyFromUnitSquare(quad) {
  const { tl, tr, br, bl } = quad;
  const x0 = tl.x, y0 = tl.y;
  const x1 = tr.x, y1 = tr.y;
  const x2 = br.x, y2 = br.y;
  const x3 = bl.x, y3 = bl.y;

  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;

  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-8) return null;

  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;

  const a = x1 - x0 + g * x1;
  const b = x3 - x0 + h * x3;
  const c = x0;
  const d = y1 - y0 + g * y1;
  const e = y3 - y0 + h * y3;
  const f = y0;

  return new Float64Array([a, b, c, d, e, f, g, h, 1]);
}

/**
 * Project canonical point (u, v) through homography H -> { x, y }.
 */
export function projectPoint(H, u, v) {
  const w = H[6] * u + H[7] * v + H[8];
  const invW = 1 / (Math.abs(w) < 1e-9 ? 1e-9 : w);
  return {
    x: (H[0] * u + H[1] * v + H[2]) * invW,
    y: (H[3] * u + H[4] * v + H[5]) * invW,
  };
}

/**
 * Check if quad (tl, tr, br, bl) is convex and clockwise in screen coordinates (y down).
 */
export function isValidConvexQuad(quad) {
  const pts = [quad.tl, quad.tr, quad.br, quad.bl];
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross <= 0) return false;
  }
  return true;
}

export function quadArea(quad) {
  const pts = [quad.tl, quad.tr, quad.br, quad.bl];
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % 4];
    sum += p.x * q.y - q.x * p.y;
  }
  return Math.abs(sum) * 0.5;
}

export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Adaptive Exponential Moving Average smoother for quad corners in live video.
 * Responds quickly when card moves, suppresses jitter when held steady.
 */
export class QuadSmoother {
  constructor() {
    this.current = null;
    this.missedFrames = 0;
  }

  reset() {
    this.current = null;
    this.missedFrames = 0;
  }

  update(nextQuad, maxHoldFrames = 8) {
    if (!nextQuad) {
      this.missedFrames++;
      if (this.current && this.missedFrames <= maxHoldFrames) {
        return { quad: this.current, stale: true };
      }
      this.current = null;
      return { quad: null, stale: false };
    }

    this.missedFrames = 0;
    if (!this.current) {
      this.current = cloneQuad(nextQuad);
      return { quad: this.current, stale: false };
    }

    // Compute average corner displacement
    const avgMove =
      (dist(this.current.tl, nextQuad.tl) +
        dist(this.current.tr, nextQuad.tr) +
        dist(this.current.br, nextQuad.br) +
        dist(this.current.bl, nextQuad.bl)) *
      0.25;

    // Deadband tiny jitter, snap quickly on real motion
    let alpha;
    if (avgMove < 1.5) {
      alpha = 0.12;
    } else if (avgMove < 8) {
      alpha = 0.35;
    } else if (avgMove < 35) {
      alpha = 0.65;
    } else {
      alpha = 0.9;
    }

    const keys = ['tl', 'tr', 'br', 'bl'];
    for (const k of keys) {
      this.current[k].x = this.current[k].x * (1 - alpha) + nextQuad[k].x * alpha;
      this.current[k].y = this.current[k].y * (1 - alpha) + nextQuad[k].y * alpha;
    }
    return { quad: this.current, stale: false };
  }
}

function cloneQuad(q) {
  return {
    tl: { x: q.tl.x, y: q.tl.y },
    tr: { x: q.tr.x, y: q.tr.y },
    br: { x: q.br.x, y: q.br.y },
    bl: { x: q.bl.x, y: q.bl.y },
  };
}
