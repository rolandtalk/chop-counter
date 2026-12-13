import { getGuidePanelQuad } from '../cv/engine.js';
import { homographyFromUnitSquare, projectPoint } from '../cv/homography.js';

/**
 * Draw a 4-point quad path on Canvas2D.
 */
function traceQuad(ctx, q) {
  ctx.beginPath();
  ctx.moveTo(q.tl.x, q.tl.y);
  ctx.lineTo(q.tr.x, q.tr.y);
  ctx.lineTo(q.br.x, q.br.y);
  ctx.lineTo(q.bl.x, q.bl.y);
  ctx.closePath();
}

/**
 * Point-in-convex-quad hit test (for tap-to-override on any block).
 */
export function pointInQuad(px, py, q) {
  const pts = [q.tl, q.tr, q.br, q.bl];
  let pos = 0;
  let neg = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
    if (cross > 0) pos++;
    else if (cross < 0) neg++;
  }
  return pos === 0 || neg === 0;
}

/**
 * Render the real-time AR overlay onto the overlay canvas (which matches frame dimensions).
 */
export function renderOverlay(ctx, width, height, result, template, opts = {}) {
  const {
    alignMode = 'auto',
    showEmpty = true,
    showDebug = false,
    showNumbers = true,
  } = opts;

  ctx.clearRect(0, 0, width, height);

  const scale = Math.max(0.75, Math.min(width, height) / 720);

  // 1. Draw viewfinder card guide when in Guide Mode OR when Auto-Lock is searching
  if (alignMode === 'guide' || !result?.locked) {
    const { cardRect } = getGuidePanelQuad(width, height, template);
    drawViewfinderGuide(ctx, width, height, cardRect, scale, alignMode === 'guide');
  }

  if (!result || !result.locked || !result.panelQuad) return;

  // 2. Draw subtle glowing panel frame around the locked cream panel
  ctx.save();
  traceQuad(ctx, result.panelQuad);
  ctx.strokeStyle = result.stale
    ? 'rgba(251, 191, 36, 0.7)'
    : 'rgba(16, 185, 129, 0.75)';
  ctx.lineWidth = 3 * scale;
  ctx.setLineDash([10 * scale, 6 * scale]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Corner brackets on the locked panel
  const corners = [
    [result.panelQuad.tl, result.panelQuad.tr, result.panelQuad.bl],
    [result.panelQuad.tr, result.panelQuad.tl, result.panelQuad.br],
    [result.panelQuad.br, result.panelQuad.bl, result.panelQuad.tr],
    [result.panelQuad.bl, result.panelQuad.br, result.panelQuad.tl],
  ];
  ctx.strokeStyle = result.stale ? '#fbbf24' : '#34d399';
  ctx.lineWidth = 4.5 * scale;
  ctx.lineCap = 'round';
  for (const [c, n1, n2] of corners) {
    const p1 = lerpPt(c, n1, 0.08);
    const p2 = lerpPt(c, n2, 0.08);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(c.x, c.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }
  ctx.restore();

  // 3. Draw each cell highlight
  let stampOrdinal = 0;
  for (const cell of result.cells) {
    const q = cell.corners;
    const center = {
      x: (q.tl.x + q.tr.x + q.br.x + q.bl.x) * 0.25,
      y: (q.tl.y + q.tr.y + q.br.y + q.bl.y) * 0.25,
    };
    const cellSpan = Math.hypot(q.tr.x - q.tl.x, q.tr.y - q.tl.y);

    if (cell.isStamped) {
      stampOrdinal++;
      ctx.save();

      // Glowing fill on chopped block
      traceQuad(ctx, q);
      ctx.fillStyle = cell.overridden
        ? 'rgba(245, 158, 11, 0.28)'
        : 'rgba(16, 185, 129, 0.26)';
      ctx.fill();

      // Outer luminous stroke
      ctx.shadowColor = cell.overridden
        ? 'rgba(245, 158, 11, 0.65)'
        : 'rgba(16, 185, 129, 0.75)';
      ctx.shadowBlur = 10 * scale;
      ctx.strokeStyle = cell.overridden ? '#f59e0b' : '#10b981';
      ctx.lineWidth = 3.5 * scale;
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Subtle inner stamp ring if detected
      if (cell.stampCenter) {
        ctx.beginPath();
        ctx.arc(cell.stampCenter.x, cell.stampCenter.y, cellSpan * 0.34, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.lineWidth = 1.8 * scale;
        ctx.stroke();
      }

      // Badge at top-right corner of the chopped block
      if (showNumbers) {
        const bx = q.tr.x - (q.tr.x - q.tl.x) * 0.18 + (q.br.x - q.tr.x) * 0.18;
        const by = q.tr.y - (q.tr.y - q.tl.y) * 0.18 + (q.br.y - q.tr.y) * 0.18;
        const r = Math.max(10, cellSpan * 0.18);

        ctx.beginPath();
        ctx.arc(bx, by, r, 0, Math.PI * 2);
        ctx.fillStyle = cell.overridden ? '#f59e0b' : '#059669';
        ctx.fill();
        ctx.lineWidth = 2 * scale;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${Math.round(r * 1.05)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(stampOrdinal), bx, by + 0.5);
      }

      ctx.restore();
    } else if (showEmpty) {
      ctx.save();
      traceQuad(ctx, q);
      ctx.strokeStyle = cell.overridden
        ? 'rgba(245, 158, 11, 0.7)'
        : 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 1.5 * scale;
      ctx.setLineDash([4 * scale, 4 * scale]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    if (showDebug) {
      ctx.save();
      const inkPct = Math.round((cell.metrics?.inkRatio || 0) * 100);
      const confPct = Math.round((cell.confidence || 0) * 100);
      const label = `#${cell.label} ${inkPct}% (${confPct})`;
      const fontSize = Math.max(9, Math.round(cellSpan * 0.15));
      ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, monospace`;
      const tw = ctx.measureText(label).width;
      const bw = tw + 8;
      const bh = fontSize + 6;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      roundRect(ctx, center.x - bw / 2, center.y - bh / 2, bw, bh, 4);
      ctx.fill();
      ctx.fillStyle = cell.isStamped ? '#6ee7b7' : '#cbd5e1';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, center.x, center.y + 0.5);
      ctx.restore();
    }
  }

  // 4. Big real-time count display right on the bottom-right corner of the card
  drawBigRealtimeCount(ctx, width, height, result, scale);
}

function drawBigRealtimeCount(ctx, width, height, result, scale) {
  const H = homographyFromUnitSquare(result.panelQuad);
  if (!H) return;

  // Anchor right over the open bottom-right corner of the card (next to cell 23, over the horn graphic)
  const anchor = projectPoint(H, 0.80, 0.905);
  const panelW = Math.hypot(
    result.panelQuad.tr.x - result.panelQuad.tl.x,
    result.panelQuad.tr.y - result.panelQuad.tl.y
  );

  const countStr = String(result.stampedCount);
  const fontSize = Math.round(Math.max(46 * scale, Math.min(112 * scale, panelW * 0.25)));

  ctx.save();
  ctx.font = `900 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif`;
  const textW = ctx.measureText(countStr).width;
  const padX = fontSize * 0.34;
  const padY = fontSize * 0.16;
  const boxW = Math.max(fontSize * 1.15, textW + padX * 2);
  const boxH = fontSize + padY * 2;

  // Clamp inside frame so the big count is never clipped at screen edge
  const cx = Math.max(boxW * 0.5 + 8, Math.min(width - boxW * 0.5 - 8, anchor.x));
  const cy = Math.max(boxH * 0.5 + 8, Math.min(height - boxH * 0.5 - 8, anchor.y));

  // High-contrast dark glass backing with glowing emerald rim
  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
  ctx.shadowBlur = 18 * scale;
  ctx.shadowOffsetY = 4 * scale;
  ctx.fillStyle = 'rgba(9, 13, 22, 0.86)';
  roundRect(ctx, cx - boxW * 0.5, cy - boxH * 0.5, boxW, boxH, boxH * 0.28);
  ctx.fill();

  ctx.shadowBlur = 12 * scale;
  ctx.shadowOffsetY = 0;
  ctx.shadowColor = result.stale
    ? 'rgba(251, 191, 36, 0.65)'
    : 'rgba(16, 185, 129, 0.75)';
  ctx.strokeStyle = result.stale ? '#fbbf24' : '#34d399';
  ctx.lineWidth = Math.max(2.5, 3.5 * scale);
  ctx.stroke();

  // Giant razor-sharp real-time count numeral
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(countStr, cx, cy + fontSize * 0.04);
  ctx.restore();
}

function drawViewfinderGuide(ctx, width, height, rect, scale, isActiveGuide) {
  ctx.save();
  // Dim outside the card frame subtly
  ctx.fillStyle = 'rgba(2, 6, 23, 0.38)';
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.fill('evenodd');

  // Subtle dashed outer border
  ctx.strokeStyle = isActiveGuide
    ? 'rgba(56, 189, 248, 0.7)'
    : 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 2 * scale;
  ctx.setLineDash([8 * scale, 8 * scale]);
  roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 16 * scale);
  ctx.stroke();
  ctx.setLineDash([]);

  // Crisp corner brackets
  const len = Math.min(rect.w, rect.h) * 0.085;
  ctx.strokeStyle = isActiveGuide ? '#38bdf8' : '#ffffff';
  ctx.lineWidth = 4 * scale;
  ctx.lineCap = 'round';
  const corners = [
    [rect.x, rect.y, 1, 1],
    [rect.x + rect.w, rect.y, -1, 1],
    [rect.x + rect.w, rect.y + rect.h, -1, -1],
    [rect.x, rect.y + rect.h, 1, -1],
  ];
  for (const [cx, cy, sx, sy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + sx * len, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + sy * len);
    ctx.stroke();
  }

  // Prompt pill near top inside the guide (avoids colliding with bottom milestone & zoom controls)
  const prompt = isActiveGuide
    ? 'Align full card inside frame'
    : 'Fit full card in view';
  ctx.font = `600 ${Math.round(14 * scale)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  const tw = ctx.measureText(prompt).width;
  const pw = tw + 26 * scale;
  const ph = 30 * scale;
  const px = rect.x + (rect.w - pw) * 0.5;
  const py = rect.y + 14 * scale;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
  roundRect(ctx, px, py, pw, ph, ph * 0.5);
  ctx.fill();
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(prompt, rect.x + rect.w * 0.5, py + ph * 0.5);

  ctx.restore();
}

function lerpPt(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
