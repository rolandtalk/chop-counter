import { getTemplateById } from './templates.js';
import { homographyFromUnitSquare, QuadSmoother } from './homography.js';
import { detectPanelQuad } from './panelDetector.js';
import { classifyCells } from './stampClassifier.js';

/**
 * Compute the cream panel quad when using the centered viewfinder Card Guide.
 */
export function getGuidePanelQuad(srcW, srcH, template) {
  const cardAspect = template.cardAspect || 0.75;
  // Fit card guide nicely inside viewport with comfortable margins
  const maxW = srcW * 0.84;
  const maxH = srcH * 0.78;
  let cardW = maxW;
  let cardH = cardW / cardAspect;
  if (cardH > maxH) {
    cardH = maxH;
    cardW = cardH * cardAspect;
  }
  const cardX = (srcW - cardW) * 0.5;
  const cardY = (srcH - cardH) * 0.5;

  const p = template.panelInCard || { x: 0.08, y: 0.11, w: 0.84, h: 0.73 };
  const x0 = cardX + p.x * cardW;
  const y0 = cardY + p.y * cardH;
  const x1 = x0 + p.w * cardW;
  const y1 = y0 + p.h * cardH;

  return {
    cardRect: { x: cardX, y: cardY, w: cardW, h: cardH },
    panelQuad: {
      tl: { x: x0, y: y0 },
      tr: { x: x1, y: y0 },
      br: { x: x1, y: y1 },
      bl: { x: x0, y: y1 },
    },
  };
}

export class StampCounterEngine {
  constructor(templateId = 'budai-music-23') {
    this.template = getTemplateById(templateId);
    this.quadSmoother = new QuadSmoother();
    // Temporal EMA state per cell id: { emaConf, state }
    this.cellState = new Map();
    // Manual user overrides: cellId -> boolean
    this.overrides = new Map();
    this.sensitivity = 0; // -1..+1
    this.alignMode = 'auto'; // 'auto' | 'guide'
  }

  setTemplate(templateId) {
    this.template = getTemplateById(templateId);
    this.resetTracking();
  }

  setSensitivity(value) {
    this.sensitivity = Math.max(-1, Math.min(1, value));
  }

  setAlignMode(mode) {
    this.alignMode = mode === 'guide' ? 'guide' : 'auto';
    this.resetTracking();
  }

  toggleOverride(cellId, currentValue) {
    if (this.overrides.has(cellId)) {
      this.overrides.delete(cellId);
    } else {
      this.overrides.set(cellId, !currentValue);
    }
  }

  clearOverrides() {
    this.overrides.clear();
  }

  resetTracking() {
    this.quadSmoother.reset();
    this.cellState.clear();
  }

  /**
   * Process one RGBA frame.
   * @param {Uint8ClampedArray} rgba
   * @param {number} width
   * @param {number} height
   * @param {object} [opts] - { singleShot?: boolean }
   */
  processFrame(rgba, width, height, opts = {}) {
    const t0 = performance.now();
    const singleShot = Boolean(opts.singleShot);

    let panelQuad = null;
    let locked = false;
    let stale = false;
    let panelConfidence = 0;

    if (this.alignMode === 'guide') {
      const guide = getGuidePanelQuad(width, height, this.template);
      panelQuad = guide.panelQuad;
      locked = true;
      panelConfidence = 1;
    } else {
      const detected = detectPanelQuad(rgba, width, height, this.template);
      if (singleShot) {
        if (detected) {
          panelQuad = detected.quad;
          locked = true;
          panelConfidence = detected.confidence;
        }
      } else {
        const smoothed = this.quadSmoother.update(detected ? detected.quad : null, 8);
        if (smoothed.quad) {
          panelQuad = smoothed.quad;
          locked = true;
          stale = smoothed.stale;
          panelConfidence = detected ? detected.confidence : 0.5;
        }
      }
    }

    if (!panelQuad) {
      // Decay temporal cell state when card leaves frame
      if (!singleShot) this.cellState.clear();
      return {
        locked: false,
        stale: false,
        panelQuad: null,
        panelConfidence: 0,
        cells: [],
        stampedCount: 0,
        totalCells: this.template.cells.length,
        reachedMilestone: null,
        nextMilestone: this.template.milestones?.[0] || null,
        elapsedMs: performance.now() - t0,
      };
    }

    const H = homographyFromUnitSquare(panelQuad);
    if (!H) {
      return {
        locked: false,
        stale: false,
        panelQuad: null,
        panelConfidence: 0,
        cells: [],
        stampedCount: 0,
        totalCells: this.template.cells.length,
        reachedMilestone: null,
        nextMilestone: this.template.milestones?.[0] || null,
        elapsedMs: performance.now() - t0,
      };
    }

    const rawCells = classifyCells(rgba, width, height, H, this.template, {
      sensitivity: this.sensitivity,
    });

    const cells = rawCells.map((cell) => {
      let stableStamped = cell.isStamped;
      let smoothedConfidence = cell.confidence;

      if (!singleShot) {
        const prev = this.cellState.get(cell.id);
        if (!prev) {
          this.cellState.set(cell.id, {
            emaConf: cell.confidence,
            state: cell.isStamped,
          });
        } else {
          const alpha = 0.42;
          const nextConf = prev.emaConf * (1 - alpha) + cell.confidence * alpha;
          // Hysteresis prevents count flickering on borderline frames
          let nextState = prev.state;
          if (!prev.state && nextConf >= 0.50) nextState = true;
          else if (prev.state && nextConf <= 0.34) nextState = false;
          prev.emaConf = nextConf;
          prev.state = nextState;
          stableStamped = nextState;
          smoothedConfidence = nextConf;
        }
      }

      const hasOverride = this.overrides.has(cell.id);
      const finalStamped = hasOverride ? this.overrides.get(cell.id) : stableStamped;

      return {
        ...cell,
        isStamped: finalStamped,
        detectedStamped: stableStamped,
        overridden: hasOverride,
        confidence: smoothedConfidence,
      };
    });

    const stampedCount = cells.reduce((acc, c) => acc + (c.isStamped ? 1 : 0), 0);

    let reachedMilestone = null;
    let nextMilestone = null;
    for (const m of this.template.milestones || []) {
      if (stampedCount >= m.count) reachedMilestone = m;
      else if (!nextMilestone) nextMilestone = m;
    }

    return {
      locked,
      stale,
      panelQuad,
      panelConfidence,
      cells,
      stampedCount,
      totalCells: this.template.cells.length,
      reachedMilestone,
      nextMilestone,
      elapsedMs: performance.now() - t0,
    };
  }
}
