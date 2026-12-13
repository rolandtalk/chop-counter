/**
 * Stamp card template definitions.
 * Coordinates of every cell are normalized to the inner cream panel quad [0..1] x [0..1]:
 *   (0, 0) = Top-Left of cream panel
 *   (1, 0) = Top-Right of cream panel
 *   (1, 1) = Bottom-Right of cream panel
 *   (0, 1) = Bottom-Left of cream panel
 */

function buildGridCells({ rows, cols, totalCells, xStart, xPitch, cellW, yStart, yPitch, cellH }) {
  const cells = [];
  let id = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      id++;
      if (id > totalCells) break;
      const u0 = xStart + c * xPitch;
      const v0 = yStart + r * yPitch;
      cells.push({
        id,
        label: String(id).padStart(2, '0'),
        row: r,
        col: c,
        u0,
        v0,
        u1: u0 + cellW,
        v1: v0 + cellH,
      });
    }
  }
  return cells;
}

export const CARD_TEMPLATES = [
  {
    id: 'budai-music-23',
    name: '布袋音樂節 (23格集章卡)',
    shortName: 'Budai 23-Block',
    description: '5×5 dashed grid (23 cells) on cream panel with steel-blue frame',
    // Full card aspect ratio (width / height) for viewfinder guide overlay
    cardAspect: 0.75,
    // Cream panel aspect ratio (width / height)
    panelAspect: 0.858,
    // Cream panel bounds inside the full card (used when aligning in Guide Mode)
    panelInCard: {
      x: 0.081,
      y: 0.111,
      w: 0.838,
      h: 0.733,
    },
    // Edge zones along the panel perimeter that are free of protruding graphics
    // (top avoids center "布袋音樂節" title pill; right avoids top-right header text & bottom-right horn;
    //  bottom avoids bottom-right horn)
    cleanEdges: {
      topRanges: [[0.08, 0.27], [0.76, 0.92]],
      bottomRanges: [[0.08, 0.64]],
      leftRanges: [[0.14, 0.90]],
      rightRanges: [[0.26, 0.74]],
    },
    // Reward milestones shown on the card header
    milestones: [
      { count: 5, label: '5 關', reward: '音樂節貼紙 / 鉛筆' },
      { count: 10, label: '10 關', reward: '音樂節徽章' },
      { count: 15, label: '15 關', reward: '紀念方手巾' },
      { count: 20, label: '20 關', reward: '限量後背包' },
    ],
    // Grid geometry calibrated from reference card measurements
    grid: {
      rows: 5,
      cols: 5,
      totalCells: 23,
      xStart: 0.062,
      xPitch: 0.1815,
      cellW: 0.144,
      yStart: 0.282,
      yPitch: 0.146,
      cellH: 0.124,
    },
    cells: buildGridCells({
      rows: 5,
      cols: 5,
      totalCells: 23,
      xStart: 0.062,
      xPitch: 0.1815,
      cellW: 0.144,
      yStart: 0.282,
      yPitch: 0.146,
      cellH: 0.124,
    }),
  },
];

export function getTemplateById(id) {
  return CARD_TEMPLATES.find((t) => t.id === id) || CARD_TEMPLATES[0];
}
