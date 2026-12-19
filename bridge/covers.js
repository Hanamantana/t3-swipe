import { createHash } from 'node:crypto';

const VIEW_W = 800;
const VIEW_H = 1200;
const VALID_STATUSES = new Set([
  'turn_completed',
  'pending_question',
  'error',
  'pr_ready',
]);

const DEFAULT_TIMEOUT_MS = 12_000;
const MIN_TIMEOUT_MS = 10;
const MAX_TIMEOUT_MS = 30_000;
const MAX_B64_LENGTH = 20 * 1024 * 1024;
const OPENAI_IMAGES_URL = 'https://api.openai.com/v1/images/generations';
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEXT_ENCODER = new TextEncoder();

// Curated status palettes: dark zenith, mid sky, bright horizon, focal core/glow,
// 6 ridge tones (far -> near), contour highlight, deep UI-safe bottom scrim.
const PALETTES = {
  turn_completed: [
    {
      zenith: [222, 46, 10],
      skyMid: [208, 42, 22],
      horizon: [31, 66, 63],
      glow: [38, 92, 76],
      core: [43, 95, 92],
      accent: [182, 52, 52],
      ridges: [
        [208, 30, 32],
        [211, 32, 25],
        [215, 34, 19],
        [218, 37, 14],
        [221, 41, 9],
        [224, 46, 6],
      ],
      contour: [188, 56, 64],
      contourWarm: [36, 72, 66],
      scrim: [224, 48, 5],
    },
    {
      zenith: [212, 52, 9],
      skyMid: [198, 48, 20],
      horizon: [176, 52, 56],
      glow: [24, 82, 72],
      core: [34, 92, 90],
      accent: [172, 64, 58],
      ridges: [
        [196, 32, 30],
        [201, 35, 24],
        [206, 38, 18],
        [210, 42, 13],
        [214, 46, 9],
        [218, 50, 5],
      ],
      contour: [174, 58, 62],
      contourWarm: [30, 72, 68],
      scrim: [218, 52, 5],
    },
    {
      zenith: [228, 38, 10],
      skyMid: [216, 34, 21],
      horizon: [18, 46, 56],
      glow: [30, 82, 72],
      core: [42, 88, 90],
      accent: [192, 38, 54],
      ridges: [
        [215, 24, 29],
        [218, 27, 23],
        [222, 30, 17],
        [225, 34, 12],
        [227, 38, 8],
        [229, 42, 5],
      ],
      contour: [28, 56, 64],
      contourWarm: [194, 40, 62],
      scrim: [228, 44, 5],
    },
  ],
  pending_question: [
    {
      zenith: [256, 48, 9],
      skyMid: [262, 42, 20],
      horizon: [282, 40, 48],
      glow: [40, 86, 70],
      core: [44, 96, 90],
      accent: [266, 72, 68],
      ridges: [
        [264, 30, 29],
        [260, 32, 22],
        [256, 36, 17],
        [253, 40, 12],
        [251, 44, 8],
        [249, 48, 5],
      ],
      contour: [268, 62, 68],
      contourWarm: [38, 76, 66],
      scrim: [250, 50, 4],
    },
    {
      zenith: [236, 50, 8],
      skyMid: [246, 44, 19],
      horizon: [212, 46, 48],
      glow: [46, 84, 72],
      core: [48, 96, 92],
      accent: [282, 62, 68],
      ridges: [
        [232, 32, 28],
        [235, 35, 22],
        [238, 38, 16],
        [240, 42, 12],
        [242, 45, 8],
        [244, 50, 5],
      ],
      contour: [216, 60, 66],
      contourWarm: [44, 74, 68],
      scrim: [242, 52, 4],
    },
    {
      zenith: [272, 42, 9],
      skyMid: [278, 38, 19],
      horizon: [28, 44, 52],
      glow: [292, 62, 70],
      core: [34, 84, 90],
      accent: [286, 58, 66],
      ridges: [
        [278, 28, 28],
        [275, 30, 22],
        [272, 34, 16],
        [270, 38, 12],
        [268, 42, 8],
        [266, 46, 5],
      ],
      contour: [292, 52, 68],
      contourWarm: [32, 64, 66],
      scrim: [268, 46, 4],
    },
  ],
  error: [
    {
      zenith: [352, 42, 7],
      skyMid: [356, 48, 16],
      horizon: [14, 74, 46],
      glow: [18, 92, 62],
      core: [34, 96, 88],
      accent: [8, 86, 58],
      ridges: [
        [358, 38, 24],
        [355, 40, 19],
        [352, 42, 14],
        [349, 44, 10],
        [347, 46, 7],
        [345, 48, 4],
      ],
      contour: [16, 76, 56],
      contourWarm: [30, 86, 68],
      scrim: [345, 50, 4],
    },
    {
      zenith: [8, 28, 7],
      skyMid: [6, 40, 17],
      horizon: [24, 72, 48],
      glow: [26, 94, 64],
      core: [40, 96, 90],
      accent: [12, 84, 56],
      ridges: [
        [10, 30, 25],
        [8, 32, 19],
        [6, 35, 14],
        [4, 38, 10],
        [2, 40, 7],
        [0, 42, 4],
      ],
      contour: [24, 76, 58],
      contourWarm: [38, 86, 68],
      scrim: [4, 44, 4],
    },
    {
      zenith: [340, 36, 8],
      skyMid: [348, 44, 17],
      horizon: [4, 64, 48],
      glow: [16, 88, 66],
      core: [30, 95, 90],
      accent: [358, 82, 62],
      ridges: [
        [346, 34, 25],
        [344, 36, 19],
        [342, 38, 14],
        [340, 40, 10],
        [338, 44, 7],
        [336, 46, 4],
      ],
      contour: [10, 72, 58],
      contourWarm: [28, 82, 68],
      scrim: [338, 48, 4],
    },
  ],
  pr_ready: [
    {
      zenith: [182, 54, 8],
      skyMid: [176, 52, 17],
      horizon: [158, 62, 52],
      glow: [152, 84, 66],
      core: [142, 92, 90],
      accent: [166, 80, 62],
      ridges: [
        [176, 36, 27],
        [179, 38, 21],
        [182, 42, 15],
        [185, 45, 11],
        [188, 48, 7],
        [190, 52, 4],
      ],
      contour: [156, 72, 60],
      contourWarm: [140, 82, 74],
      scrim: [188, 54, 4],
    },
    {
      zenith: [194, 52, 8],
      skyMid: [184, 48, 18],
      horizon: [164, 52, 54],
      glow: [92, 72, 72],
      core: [72, 88, 92],
      accent: [168, 78, 64],
      ridges: [
        [188, 34, 27],
        [190, 36, 21],
        [193, 40, 16],
        [196, 44, 11],
        [198, 48, 7],
        [200, 52, 4],
      ],
      contour: [162, 66, 62],
      contourWarm: [84, 72, 70],
      scrim: [200, 54, 4],
    },
    {
      zenith: [168, 46, 8],
      skyMid: [162, 46, 18],
      horizon: [146, 48, 50],
      glow: [152, 78, 68],
      core: [120, 84, 92],
      accent: [172, 74, 62],
      ridges: [
        [164, 34, 26],
        [166, 36, 20],
        [169, 40, 15],
        [172, 44, 11],
        [175, 48, 7],
        [178, 50, 4],
      ],
      contour: [150, 66, 60],
      contourWarm: [182, 64, 66],
      scrim: [176, 52, 4],
    },
  ],
};

// Fixed prompt fragments for optional OpenAI generation (never includes thread data).
const STATUS_PROMPT_MOODS = {
  turn_completed:
    'serene golden-teal alpine dawn over vast layered mountain ridges, luminous horizon mist, triumphant calm atmosphere',
  pending_question:
    'contemplative midnight indigo and amethyst twilight, soft glowing amber moon over misty saddles, enigmatic quiet mood',
  error:
    'dramatic volcanic storm twilight, smoldering crimson and copper rim light behind sharp dark obsidian peaks, stark eclipsed sun',
  pr_ready:
    'crisp luminous emerald and glacial cyan aurora horizon over sculpted coastal mountains, clear triumphant meridian light',
};

const PROMPT_TERRAINS = [
  'sweeping glacial valleys and sharp basalt spires',
  'terraced caldera ridges and drifting cloud basins',
  'layered granite massifs with delicate topographic contour striations',
  'dramatic fjord peaks and serene distant horizon plateaus',
];

const PROMPT_COMPOSITION =
  'portrait 2:3 editorial topographic landscape illustration, dramatic focal horizon and textured ridgelines in the upper half, deeply darkened moody topographic contour lines in the lower half suitable as clean UI background, minimalist fine-art vector printmaking aesthetic, no text, no letters, no numbers, no logos, no watermarks, no people';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function cleanTextField(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').slice(0, 512);
}

function normalizeEvent(event) {
  const src = event && typeof event === 'object' ? event : {};
  const rawStatus = typeof src.status === 'string' ? src.status.trim() : '';
  const status = VALID_STATUSES.has(rawStatus) ? rawStatus : 'turn_completed';
  return {
    dedupe_key: cleanTextField(src.dedupe_key),
    title: cleanTextField(src.title),
    project: cleanTextField(src.project),
    status,
  };
}

function hashSeed(input) {
  const digest = createHash('sha256').update(input).digest();
  return [
    digest.readUInt32LE(0),
    digest.readUInt32LE(4),
    digest.readUInt32LE(8),
    digest.readUInt32LE(12),
    digest.readUInt32LE(16),
    digest.readUInt32LE(20),
    digest.readUInt32LE(24),
    digest.readUInt32LE(28),
  ];
}

function makeRng(seedWord) {
  let state = seedWord >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hslToHex(h, s, l) {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 100) / 100;
  const lig = clamp(l, 0, 100) / 100;
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    r = c;
    g = x;
  } else if (hue < 120) {
    r = x;
    g = c;
  } else if (hue < 180) {
    g = c;
    b = x;
  } else if (hue < 240) {
    g = x;
    b = c;
  } else if (hue < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  const toByte = (v) =>
    Math.round(clamp((v + m) * 255, 0, 255))
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function shiftHsl(hsl, dh, ds, dl) {
  return hslToHex(hsl[0] + dh, hsl[1] + ds, hsl[2] + dl);
}

function buildPalette(status, topicRng, rng) {
  const choices = PALETTES[status] || PALETTES.turn_completed;
  const base = choices[Math.floor(topicRng() * choices.length)];
  const hueShift = (topicRng() - 0.5) * 16 + (rng() - 0.5) * 8;
  const satShift = (topicRng() - 0.5) * 8;
  const lightShift = (rng() - 0.5) * 2.5;

  return {
    zenith: shiftHsl(base.zenith, hueShift * 0.6, satShift * 0.4, lightShift * 0.4),
    skyMid: shiftHsl(base.skyMid, hueShift * 0.8, satShift * 0.5, lightShift * 0.6),
    horizon: shiftHsl(base.horizon, hueShift, satShift * 0.7, lightShift),
    glow: shiftHsl(base.glow, hueShift * 0.7, satShift * 0.5, 0),
    core: shiftHsl(base.core, hueShift * 0.4, 0, 0),
    accent: shiftHsl(base.accent, hueShift * 0.9, satShift * 0.6, 0),
    ridges: base.ridges.map((hsl, idx) =>
      shiftHsl(hsl, hueShift * (0.85 - idx * 0.06), satShift * 0.4, lightShift * 0.3),
    ),
    contour: shiftHsl(base.contour, hueShift * 0.9, satShift * 0.5, 0),
    contourWarm: shiftHsl(base.contourWarm, hueShift * 0.7, satShift * 0.4, 0),
    scrim: shiftHsl(base.scrim, hueShift * 0.4, 0, 0),
  };
}

// Smooth 1D value noise for ridged mountain silhouettes
function makeNoise1D(rng, period = 64) {
  const table = new Float32Array(period);
  for (let i = 0; i < period; i += 1) {
    table[i] = rng();
  }
  return (x) => {
    const xi = Math.floor(x);
    const xf = x - xi;
    const u = xf * xf * (3 - 2 * xf);
    const a = table[((xi % period) + period) % period];
    const b = table[(((xi + 1) % period) + period) % period];
    return a + (b - a) * u;
  };
}

function ridgedFbm1D(noise, x, octaves = 5, sharpness = 1.65) {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o += 1) {
    const n = noise(x * freq + o * 17.3);
    const ridge = Math.pow(1 - Math.abs(n * 2 - 1), sharpness);
    sum += ridge * amp;
    norm += amp;
    freq *= 2.04;
    amp *= 0.48;
  }
  return sum / norm;
}

function generateRidgePoints(cfg, rng) {
  const {
    baseY,
    amplitude,
    steps,
    freq,
    octaves,
    sharpness,
    peaks,
    valley,
    xStart = -16,
    xEnd = VIEW_W + 16,
  } = cfg;
  const noise = makeNoise1D(rng, 64);
  const phase = rng() * 50;
  const pts = [];

  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = xStart + (xEnd - xStart) * t;
    let h = ridgedFbm1D(noise, phase + t * freq, octaves, sharpness) * amplitude;

    for (const p of peaks) {
      const dx = (x - p.x) / p.w;
      const g = Math.exp(-dx * dx * p.falloff);
      h += p.h * g;
    }

    if (valley) {
      const dx = (x - valley.x) / valley.w;
      h -= valley.depth * Math.exp(-dx * dx * 1.45);
    }

    // Subtle edge lift for dramatic framing of valleys
    const edgeFactor = Math.pow(Math.abs(t - 0.5) * 2, 2.2);
    h += edgeFactor * (cfg.edgeLift || 0);

    pts.push([round1(x), round1(baseY - h)]);
  }
  return pts;
}

function linePath(pts) {
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 1; i < pts.length; i += 1) {
    d += `L${pts[i][0]},${pts[i][1]}`;
  }
  return d;
}

function closedRidgePath(pts, bottomY = VIEW_H + 10) {
  return `${linePath(pts)}L${pts[pts.length - 1][0]},${bottomY}L${pts[0][0]},${bottomY}Z`;
}

// Subtle angled lit/shadow ridge facets descending from prominent peaks, fading softly into haze
function buildRidgeFacets(pts, sunX, baseY, maxFacets) {
  const peaks = [];
  for (let i = 4; i < pts.length - 4; i += 1) {
    const y = pts[i][1];
    let isPeak = true;
    for (let k = -4; k <= 4; k += 1) {
      if (k !== 0 && pts[i + k][1] < y) {
        isPeak = false;
        break;
      }
    }
    if (isPeak) {
      const prominence = Math.max(pts[i - 4][1], pts[i + 4][1]) - y;
      if (prominence > 6) {
        peaks.push({ i, x: pts[i][0], y, prominence });
      }
    }
  }
  peaks.sort((a, b) => b.prominence - a.prominence);

  const facets = [];
  const chosen = peaks.slice(0, maxFacets);
  for (const p of chosen) {
    const drop = Math.min(250, p.prominence * 5.0 + 92);
    const lean = clamp((sunX - p.x) * -0.14, -44, 44);
    const spineX = round1(p.x + lean);
    const spineY = round1(Math.min(baseY + 135, p.y + drop));
    const midLeft = pts[Math.max(0, p.i - 9)];
    const midRight = pts[Math.min(pts.length - 1, p.i + 9)];

    const leftFacingSun = p.x > sunX;
    const leftFill = leftFacingSun ? 'url(#facet-lit)' : 'url(#facet-shadow)';
    const rightFill = leftFacingSun ? 'url(#facet-shadow)' : 'url(#facet-lit)';

    const leftWingX = round1(midLeft[0] - 28 + lean * 0.4);
    const leftWingY = round1(Math.min(baseY + 125, midLeft[1] + drop * 0.78));
    const rightWingX = round1(midRight[0] + 28 + lean * 0.4);
    const rightWingY = round1(Math.min(baseY + 125, midRight[1] + drop * 0.78));

    facets.push(
      `<polygon points="${p.x},${p.y} ${midLeft[0]},${midLeft[1]} ${leftWingX},${leftWingY} ${spineX},${spineY}" fill="${leftFill}"/>`,
      `<polygon points="${p.x},${p.y} ${spineX},${spineY} ${rightWingX},${rightWingY} ${midRight[0]},${midRight[1]}" fill="${rightFill}"/>`,
      `<path d="M${p.x},${p.y}Q${round1(p.x + lean * 0.4)},${round1(p.y + drop * 0.45)} ${spineX},${spineY}" stroke="url(#facet-edge)" stroke-width="0.9" fill="none"/>`,
    );
  }
  return facets.join('');
}

// Crisp rim light along crest segments facing the celestial light source
function buildRimHighlight(pts, sunX, color, maxOpacity = 0.72, width = 1.6) {
  let d = '';
  for (let i = 1; i < pts.length; i += 1) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.abs((x0 + x1) * 0.5 - sunX);
    if (dist > 440) continue;
    // Normal points upward: (-dy, dx)
    const towardSun = x0 < sunX ? dy < dx * 0.45 : -dy < dx * 0.45;
    if (towardSun || dist < 110) {
      d += `M${x0},${y0}L${x1},${y1}`;
    }
  }
  if (!d) return '';
  return `<path d="${d}" stroke="${color}" stroke-opacity="${maxOpacity}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
}

// Internal topographic contour striations echoing the ridge slope inside its silhouette
function buildRidgeStriations(pts, count, color, stepY, opacityStart) {
  let out = '';
  for (let k = 1; k <= count; k += 1) {
    const dy = k * stepY + k * k * 0.85;
    const shrink = 1 - k * 0.018;
    const shifted = [];
    for (let i = 0; i < pts.length; i += 2) {
      const [x, y] = pts[i];
      shifted.push([round1(x), round1(y + dy + Math.sin(i * 0.55 + k * 1.1) * (2.6 + k * 0.35) * shrink)]);
    }
    const op = Math.max(0.025, opacityStart * (1 - k / (count + 1.5))).toFixed(3);
    const w = k % 3 === 0 ? '1.05' : '0.65';
    out += `<path d="${smoothQuadraticPath(shifted)}" stroke="${color}" stroke-opacity="${op}" stroke-width="${w}" fill="none"/>`;
  }
  return out;
}

function smoothQuadraticPath(pts) {
  if (pts.length < 2) return '';
  if (pts.length === 2) {
    return `M${pts[0][0]},${pts[0][1]}L${pts[1][0]},${pts[1][1]}`;
  }
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const mx = round1((pts[i][0] + pts[i + 1][0]) * 0.5);
    const my = round1((pts[i][1] + pts[i + 1][1]) * 0.5);
    d += `Q${pts[i][0]},${pts[i][1]} ${mx},${my}`;
  }
  const last = pts[pts.length - 1];
  d += `L${last[0]},${last[1]}`;
  return d;
}

// Marching-squares isoline contour generator over a smooth 2D Gaussian + harmonic field
function buildTopographicContours(rng, yStart, colorMain, colorWarm) {
  const cols = 40;
  const rows = 30;
  const x0 = -24;
  const x1 = VIEW_W + 24;
  const y0 = yStart;
  const y1 = VIEW_H + 24;
  const dx = (x1 - x0) / cols;
  const dy = (y1 - y0) / rows;

  // Build anisotropic Gaussian hills and basins
  const mounds = [];
  const moundCount = 9 + Math.floor(rng() * 4);
  for (let i = 0; i < moundCount; i += 1) {
    mounds.push({
      cx: rng() * VIEW_W,
      cy: y0 + 25 + rng() * (VIEW_H - y0 - 35),
      sx: 75 + rng() * 175,
      sy: 58 + rng() * 135,
      amp: (rng() < 0.24 ? -0.82 : 0.95) + (rng() - 0.5) * 0.65,
      rot: (rng() - 0.5) * 1.2,
    });
  }

  const warpPhaseA = rng() * Math.PI * 2;
  const warpPhaseB = rng() * Math.PI * 2;
  const grid = new Float32Array((cols + 1) * (rows + 1));
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let r = 0; r <= rows; r += 1) {
    const py = y0 + r * dy;
    const ny = r / rows;
    for (let c = 0; c <= cols; c += 1) {
      const px = x0 + c * dx;
      const wx = px + Math.sin(py * 0.008 + warpPhaseA) * 26;
      const wy = py + Math.cos(px * 0.007 + warpPhaseB) * 20;
      let val =
        (1 - ny) * 0.45 +
        Math.sin(wx * 0.0055 + wy * 0.004 + warpPhaseA) * 0.22 +
        Math.cos(wx * 0.009 - wy * 0.007 + warpPhaseB) * 0.14;
      for (const m of mounds) {
        const rx = wx - m.cx;
        const ry = wy - m.cy;
        const cos = Math.cos(m.rot);
        const sin = Math.sin(m.rot);
        const u = (rx * cos - ry * sin) / m.sx;
        const v = (rx * sin + ry * cos) / m.sy;
        val += m.amp * Math.exp(-(u * u + v * v));
      }
      grid[r * (cols + 1) + c] = val;
      if (val < minVal) minVal = val;
      if (val > maxVal) maxVal = val;
    }
  }

  const edgeCoord = (edgeId, c, r, level) => {
    const idx = (cc, rr) => grid[rr * (cols + 1) + cc];
    const interp = (va, vb) => {
      const denom = vb - va;
      return Math.abs(denom) < 1e-6 ? 0.5 : clamp((level - va) / denom, 0.02, 0.98);
    };
    if (edgeId === 0) {
      // top edge (c,r) -> (c+1,r)
      const t = interp(idx(c, r), idx(c + 1, r));
      return { key: `h:${c}:${r}`, pt: [round1(x0 + (c + t) * dx), round1(y0 + r * dy)] };
    }
    if (edgeId === 1) {
      // right edge (c+1,r) -> (c+1,r+1)
      const t = interp(idx(c + 1, r), idx(c + 1, r + 1));
      return { key: `v:${c + 1}:${r}`, pt: [round1(x0 + (c + 1) * dx), round1(y0 + (r + t) * dy)] };
    }
    if (edgeId === 2) {
      // bottom edge (c,r+1) -> (c+1,r+1)
      const t = interp(idx(c, r + 1), idx(c + 1, r + 1));
      return { key: `h:${c}:${r + 1}`, pt: [round1(x0 + (c + t) * dx), round1(y0 + (r + 1) * dy)] };
    }
    // left edge (c,r) -> (c,r+1)
    const t = interp(idx(c, r), idx(c, r + 1));
    return { key: `v:${c}:${r}`, pt: [round1(x0 + c * dx), round1(y0 + (r + t) * dy)] };
  };

  // Marching squares segment lookup table (edges: 0=top, 1=right, 2=bottom, 3=left)
  const MS_TABLE = [
    [],
    [[3, 2]],
    [[2, 1]],
    [[3, 1]],
    [[0, 1]],
    [[3, 0], [2, 1]],
    [[0, 2]],
    [[3, 0]],
    [[3, 0]],
    [[0, 2]],
    [[0, 1], [3, 2]],
    [[0, 1]],
    [[3, 1]],
    [[2, 1]],
    [[3, 2]],
    [],
  ];

  const levelCount = 19;
  let paths = '';

  for (let lv = 1; lv < levelCount; lv += 1) {
    const level = minVal + ((maxVal - minVal) * lv) / levelCount;
    const adj = new Map();
    const ptsByKey = new Map();

    const addEdge = (a, b) => {
      ptsByKey.set(a.key, a.pt);
      ptsByKey.set(b.key, b.pt);
      if (!adj.has(a.key)) adj.set(a.key, []);
      if (!adj.has(b.key)) adj.set(b.key, []);
      adj.get(a.key).push(b.key);
      adj.get(b.key).push(a.key);
    };

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const tl = grid[r * (cols + 1) + c] >= level ? 8 : 0;
        const tr = grid[r * (cols + 1) + c + 1] >= level ? 4 : 0;
        const br = grid[(r + 1) * (cols + 1) + c + 1] >= level ? 2 : 0;
        const bl = grid[(r + 1) * (cols + 1) + c] >= level ? 1 : 0;
        const code = tl | tr | br | bl;
        const pairs = MS_TABLE[code];
        for (const [e0, e1] of pairs) {
          addEdge(edgeCoord(e0, c, r, level), edgeCoord(e1, c, r, level));
        }
      }
    }

    // Stitch edges into continuous polylines
    const visitedEdge = new Set();
    const edgeId = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    let levelD = '';

    const walk = (startKey) => {
      const chain = [ptsByKey.get(startKey)];
      let cur = startKey;
      while (true) {
        const neighbors = adj.get(cur) || [];
        let next = null;
        for (const nb of neighbors) {
          const eid = edgeId(cur, nb);
          if (!visitedEdge.has(eid)) {
            visitedEdge.add(eid);
            next = nb;
            break;
          }
        }
        if (!next) break;
        chain.push(ptsByKey.get(next));
        cur = next;
      }
      return chain;
    };

    // Start open chains first
    for (const [key, nbs] of adj) {
      if (nbs.length === 1) {
        const chain = walk(key);
        if (chain.length >= 4) {
          // Slight stride keeps curves flowing and SVG compact
          const sampled = chain.length > 26
            ? chain.filter((_, i) => i === 0 || i === chain.length - 1 || i % 2 === 0)
            : chain;
          levelD += smoothQuadraticPath(sampled);
        }
      }
    }
    // Then closed loops
    for (const key of adj.keys()) {
      const chain = walk(key);
      if (chain.length >= 5) {
        const sampled = chain.length > 28
          ? chain.filter((_, i) => i === 0 || i === chain.length - 1 || i % 2 === 0)
          : chain;
        levelD += `${smoothQuadraticPath(sampled)}Z`;
      }
    }

    if (levelD) {
      const isIndex = lv % 4 === 0;
      const stroke = lv % 3 === 0 ? colorWarm : colorMain;
      const opacity = isIndex ? '0.32' : lv % 2 === 0 ? '0.18' : '0.11';
      const width = isIndex ? '1.3' : '0.72';
      paths += `<path d="${levelD}" stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="${width}" fill="none"/>`;
    }
  }

  return paths;
}

function buildStars(rng, horizonY, count) {
  let out = '';
  for (let i = 0; i < count; i += 1) {
    const x = round1(rng() * VIEW_W);
    const yBias = Math.pow(rng(), 1.35);
    const y = round1(16 + yBias * (horizonY - 52));
    const fade = clamp(1 - y / horizonY, 0.12, 1);
    const r = rng() < 0.12 ? round1(1.1 + rng() * 0.9) : round1(0.45 + rng() * 0.9);
    const op = (fade * (0.25 + rng() * 0.68)).toFixed(2);
    out += `<circle cx="${x}" cy="${y}" r="${r}" fill="#ffffff" fill-opacity="${op}"/>`;
    if (rng() < 0.09 && fade > 0.45) {
      const arm = round1(r * 4.2);
      out += `<path d="M${round1(x - arm)},${y}L${round1(x + arm)},${y}M${x},${round1(y - arm)}L${x},${round1(y + arm)}" stroke="#ffffff" stroke-opacity="${(fade * 0.48).toFixed(2)}" stroke-width="0.6"/>`;
    }
  }
  return out;
}

function buildAuroraRibbons(rng, palette, horizonY, count) {
  let out = '';
  for (let i = 0; i < count; i += 1) {
    const yBase = 110 + i * 52 + rng() * 55;
    const amp = 32 + rng() * 58;
    const phase = rng() * Math.PI * 2;
    const topPts = [];
    const botPts = [];
    const steps = 10;
    const thicknessBase = 24 + rng() * 34;
    const waveFreq = 1.15 + rng() * 0.35;
    for (let s = 0; s <= steps; s += 1) {
      const t = s / steps;
      const x = round1(-20 + t * (VIEW_W + 40));
      const y = yBase + Math.sin(t * Math.PI * waveFreq + phase) * amp;
      const thick = thicknessBase * (0.55 + Math.sin(t * Math.PI) * 0.75);
      topPts.push([x, round1(Math.min(horizonY - 20, y - thick))]);
      botPts.push([x, round1(Math.min(horizonY + 25, y + thick * 0.35))]);
    }
    const rev = [...botPts].reverse();
    const d = `${smoothQuadraticPath(topPts)}L${rev[0][0]},${rev[0][1]}${rev.slice(1).map((p) => `L${p[0]},${p[1]}`).join('')}Z`;
    const op = (0.11 + rng() * 0.1).toFixed(2);
    const fill = i % 2 === 0 ? 'url(#aurora-a)' : 'url(#aurora-b)';
    out += `<path d="${d}" fill="${fill}" fill-opacity="${op}" filter="url(#soft-blur)"/>`;
  }
  return out;
}

function buildLightShafts(sunX, sunY, palette, rng, count) {
  let out = '';
  for (let i = 0; i < count; i += 1) {
    const angle = (-Math.PI * 0.85) + ((i + 0.5) / count) * (Math.PI * 0.7) + (rng() - 0.5) * 0.12;
    const spread = 0.035 + rng() * 0.065;
    const len = 520 + rng() * 320;
    const x1 = round1(sunX + Math.cos(angle - spread) * len);
    const y1 = round1(sunY + Math.sin(angle - spread) * len);
    const x2 = round1(sunX + Math.cos(angle + spread) * len);
    const y2 = round1(sunY + Math.sin(angle + spread) * len);
    const op = (0.045 + rng() * 0.065).toFixed(3);
    out += `<polygon points="${sunX},${sunY} ${x1},${y1} ${x2},${y2}" fill="${palette.glow}" fill-opacity="${op}"/>`;
  }
  return out;
}

function buildCirrusStreaks(rng, horizonY, color, count) {
  let out = '';
  for (let i = 0; i < count; i += 1) {
    const y = round1(68 + rng() * (horizonY - 125));
    const cx = round1(80 + rng() * (VIEW_W - 160));
    const rx = round1(85 + rng() * 165);
    const ry = round1(8 + rng() * 14);
    const op = (0.045 + rng() * 0.055).toFixed(3);
    out += `<ellipse cx="${cx}" cy="${y}" rx="${rx}" ry="${ry}" fill="${color}" fill-opacity="${op}" filter="url(#soft-blur)"/>`;
  }
  return out;
}

function buildFocalBody(archetype, sunX, sunY, radius, palette, rng) {
  const parts = [];

  // Delicate orbital / meridian cartographic hairline arcs (zero text)
  const orbitR = round1(radius * 1.52);
  const orbitR2 = round1(radius * 1.92);
  parts.push(
    `<circle cx="${sunX}" cy="${sunY}" r="${orbitR}" stroke="${palette.core}" stroke-opacity="0.11" stroke-width="0.85" stroke-dasharray="4 11" fill="none"/>`,
    `<path d="M${round1(sunX - orbitR2)},${sunY}A${orbitR2},${orbitR2} 0 0 1 ${round1(sunX + orbitR2)},${sunY}" stroke="${palette.glow}" stroke-opacity="0.1" stroke-width="0.75" fill="none"/>`,
  );

  // Atmospheric outer bloom
  parts.push(
    `<circle cx="${sunX}" cy="${sunY}" r="${round1(radius * 3.1)}" fill="url(#sun-halo)"/>`,
  );

  if (archetype === 'eclipse') {
    parts.push(
      `<circle cx="${sunX}" cy="${sunY}" r="${round1(radius * 1.12)}" fill="${palette.glow}" fill-opacity="0.45" filter="url(#soft-blur)"/>`,
      `<circle cx="${sunX}" cy="${sunY}" r="${round1(radius * 1.03)}" fill="url(#sun-disc)"/>`,
      `<circle cx="${round1(sunX + radius * 0.08)}" cy="${round1(sunY + radius * 0.06)}" r="${round1(radius * 0.94)}" fill="${palette.zenith}"/>`,
      `<circle cx="${sunX}" cy="${sunY}" r="${round1(radius * 1.02)}" stroke="${palette.core}" stroke-opacity="0.62" stroke-width="1.4" fill="none"/>`,
    );
  } else if (archetype === 'crescent') {
    parts.push(
      `<mask id="crescent-cut"><rect x="0" y="0" width="${VIEW_W}" height="${VIEW_H}" fill="#ffffff"/><circle cx="${round1(sunX + radius * 0.42)}" cy="${round1(sunY - radius * 0.24)}" r="${round1(radius * 0.92)}" fill="#000000"/></mask>`,
      `<circle cx="${sunX}" cy="${sunY}" r="${radius}" fill="url(#sun-disc)" mask="url(#crescent-cut)"/>`,
      `<circle cx="${sunX}" cy="${sunY}" r="${round1(radius * 0.98)}" stroke="${palette.glow}" stroke-opacity="0.16" stroke-width="0.8" fill="none"/>`,
    );
  } else if (archetype === 'pillar') {
    const pw = round1(radius * 0.44);
    parts.push(
      `<rect x="${round1(sunX - pw * 2.5)}" y="0" width="${round1(pw * 5.0)}" height="${round1(sunY + 320)}" fill="url(#pillar-glow)" filter="url(#soft-blur)"/>`,
      `<rect x="${round1(sunX - pw * 0.2)}" y="${round1(Math.max(10, sunY - 260))}" width="${round1(pw * 0.4)}" height="${round1(520)}" fill="url(#pillar-beam)"/>`,
      `<circle cx="${sunX}" cy="${sunY}" r="${round1(radius * 0.88)}" fill="url(#sun-disc)"/>`,
      `<circle cx="${sunX}" cy="${sunY}" r="${round1(radius * 0.88)}" stroke="${palette.core}" stroke-opacity="0.35" stroke-width="1" fill="none"/>`,
    );
  } else if (archetype === 'ringed') {
    const rx = round1(radius * 2.15);
    const ry = round1(radius * 0.42);
    const tilt = round1(-14 + (rng() - 0.5) * 18);
    parts.push(
      `<ellipse cx="${sunX}" cy="${sunY}" rx="${rx}" ry="${ry}" transform="rotate(${tilt} ${sunX} ${sunY})" stroke="${palette.glow}" stroke-opacity="0.34" stroke-width="2.4" fill="none"/>`,
      `<circle cx="${sunX}" cy="${sunY}" r="${radius}" fill="url(#sun-disc)"/>`,
      `<path d="M${round1(sunX - rx)},${sunY}A${rx},${ry} 0 0 0 ${round1(sunX + rx)},${sunY}" transform="rotate(${tilt} ${sunX} ${sunY})" stroke="${palette.core}" stroke-opacity="0.62" stroke-width="2.2" fill="none"/>`,
    );
  } else {
    // Classic layered solar disc with horizon band cuts clipped strictly inside the disc
    parts.push(
      `<clipPath id="sun-clip"><circle cx="${sunX}" cy="${sunY}" r="${radius}"/></clipPath>`,
      `<g clip-path="url(#sun-clip)">`,
      `<circle cx="${sunX}" cy="${sunY}" r="${radius}" fill="url(#sun-disc)"/>`,
    );
    for (let s = 0; s < 3; s += 1) {
      const sy = round1(sunY + radius * (0.28 + s * 0.22));
      const sh = round1(2.2 + s * 2.1);
      parts.push(
        `<rect x="${round1(sunX - radius - 2)}" y="${sy}" width="${round1(radius * 2 + 4)}" height="${sh}" fill="${palette.horizon}" fill-opacity="${(0.24 + s * 0.16).toFixed(2)}"/>`,
      );
    }
    parts.push('</g>');
  }

  return parts.join('');
}

function buildMistBand(rng, yTop, height, color, opacity) {
  const pts = [];
  const steps = 12;
  const phase = rng() * Math.PI * 2;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = round1(-20 + t * (VIEW_W + 40));
    const y = round1(yTop + Math.sin(t * Math.PI * 2 + phase) * 16 + Math.cos(t * Math.PI * 3.4 - phase) * 8);
    pts.push([x, y]);
  }
  const bottomY = round1(yTop + height);
  return `<path d="${smoothQuadraticPath(pts)}L${VIEW_W + 20},${bottomY}L-20,${bottomY}Z" fill="${color}" fill-opacity="${opacity}" filter="url(#mist-blur)"/>`;
}

export function coverSVG(event) {
  const normalized = normalizeEvent(event);
  const topicWords = hashSeed(`topic:${normalized.project.toLowerCase()}|${normalized.title.toLowerCase()}`);
  const eventWords = hashSeed(
    `card:${normalized.dedupe_key}|${normalized.project}|${normalized.title}|${normalized.status}`,
  );

  const topicRng = makeRng(topicWords[0] ^ topicWords[1]);
  const rng = makeRng(eventWords[0] ^ eventWords[2] ^ topicWords[3]);
  const palette = buildPalette(normalized.status, topicRng, rng);

  // Focal celestial placement in upper half
  const sunX = round1(210 + topicRng() * 380);
  const sunY = round1(168 + rng() * 145);
  const sunRadius = round1(56 + topicRng() * 34);
  const horizonY = round1(435 + topicRng() * 65);

  const archetypesByStatus = {
    turn_completed: ['sun', 'ringed', 'crescent'],
    pending_question: ['crescent', 'eclipse', 'ringed'],
    error: ['eclipse', 'sun', 'eclipse'],
    pr_ready: ['pillar', 'sun', 'ringed'],
  };
  const arcList = archetypesByStatus[normalized.status] || archetypesByStatus.turn_completed;
  const archetype = arcList[Math.floor((topicRng() * 0.7 + rng() * 0.3) * arcList.length) % arcList.length];

  // Composition symmetry: central valley vs asymmetric massif
  const compMode = Math.floor(topicRng() * 3);
  const makePeaks = (scale, spreadX, yBoost) => {
    const list = [];
    if (compMode === 0) {
      // Dramatic twin peaks framing a central saddle around sunX
      list.push(
        { x: sunX - (190 + rng() * 115), w: 120 + rng() * 75, h: (110 + rng() * 70) * scale + yBoost, falloff: 1.5 },
        { x: sunX + (195 + rng() * 120), w: 125 + rng() * 80, h: (100 + rng() * 75) * scale + yBoost, falloff: 1.45 },
      );
    } else if (compMode === 1) {
      // Dominant alpine monolith left-of-center
      list.push(
        { x: 140 + rng() * 160, w: 135 + rng() * 85, h: (128 + rng() * 68) * scale + yBoost, falloff: 1.6 },
        { x: 520 + rng() * 190, w: 150 + rng() * 90, h: (76 + rng() * 52) * scale + yBoost, falloff: 1.3 },
      );
    } else {
      // Dominant massif right-of-center
      list.push(
        { x: 510 + rng() * 180, w: 140 + rng() * 80, h: (132 + rng() * 68) * scale + yBoost, falloff: 1.55 },
        { x: 140 + rng() * 180, w: 155 + rng() * 85, h: (72 + rng() * 48) * scale + yBoost, falloff: 1.35 },
      );
    }
    if (spreadX > 0) {
      list.push({
        x: rng() * VIEW_W,
        w: 95 + rng() * 70,
        h: (55 + rng() * 48) * scale,
        falloff: 1.75,
      });
    }
    return list;
  };

  // Generate 6 layered ridged mountain silhouettes (far -> near)
  const ridgeConfigs = [
    {
      baseY: horizonY + 12,
      amplitude: 82,
      steps: 86,
      freq: 2.8 + rng() * 1.1,
      octaves: 4,
      sharpness: 1.5,
      peaks: makePeaks(0.62, 1, 8),
      valley: { x: sunX, w: 170, depth: 36 },
      edgeLift: 24,
      fill: palette.ridges[0],
      rimOp: 0.34,
      rimW: 1.0,
      striations: 3,
      facets: 0,
    },
    {
      baseY: horizonY + 62,
      amplitude: 98,
      steps: 92,
      freq: 3.1 + rng() * 1.2,
      octaves: 5,
      sharpness: 1.65,
      peaks: makePeaks(0.84, 1, 12),
      valley: { x: sunX + (rng() - 0.5) * 90, w: 165, depth: 44 },
      edgeLift: 32,
      fill: palette.ridges[1],
      rimOp: 0.52,
      rimW: 1.25,
      striations: 4,
      facets: 3,
    },
    {
      baseY: horizonY + 118,
      amplitude: 112,
      steps: 98,
      freq: 3.4 + rng() * 1.4,
      octaves: 5,
      sharpness: 1.8,
      peaks: makePeaks(1.0, 1, 16),
      valley: { x: sunX + (rng() - 0.5) * 140, w: 190, depth: 56 },
      edgeLift: 44,
      fill: palette.ridges[2],
      rimOp: 0.72,
      rimW: 1.5,
      striations: 5,
      facets: 4,
    },
    {
      baseY: horizonY + 188,
      amplitude: 102,
      steps: 92,
      freq: 3.0 + rng() * 1.3,
      octaves: 5,
      sharpness: 1.7,
      peaks: makePeaks(0.76, 1, 6),
      valley: { x: VIEW_W * (0.3 + rng() * 0.4), w: 220, depth: 48 },
      edgeLift: 46,
      fill: palette.ridges[3],
      rimOp: 0.44,
      rimW: 1.2,
      striations: 5,
      facets: 3,
    },
    {
      baseY: horizonY + 262,
      amplitude: 86,
      steps: 84,
      freq: 2.5 + rng() * 1.0,
      octaves: 4,
      sharpness: 1.55,
      peaks: makePeaks(0.55, 0, 0),
      valley: { x: VIEW_W * (0.25 + rng() * 0.5), w: 260, depth: 36 },
      edgeLift: 38,
      fill: palette.ridges[4],
      rimOp: 0.24,
      rimW: 1.0,
      striations: 4,
      facets: 0,
    },
    {
      baseY: horizonY + 345,
      amplitude: 70,
      steps: 72,
      freq: 2.1 + rng() * 0.9,
      octaves: 4,
      sharpness: 1.45,
      peaks: [
        { x: 40 + rng() * 140, w: 190, h: 62 + rng() * 24, falloff: 1.4 },
        { x: VIEW_W - 40 - rng() * 140, w: 190, h: 68 + rng() * 26, falloff: 1.4 },
      ],
      valley: { x: VIEW_W * 0.5, w: 300, depth: 34 },
      edgeLift: 30,
      fill: palette.ridges[5],
      rimOp: 0.14,
      rimW: 0.85,
      striations: 0,
      facets: 0,
    },
  ];

  const ridgeClipDefs = [];
  const ridgeLayers = [];

  for (let i = 0; i < ridgeConfigs.length; i += 1) {
    const cfg = ridgeConfigs[i];
    const pts = generateRidgePoints(cfg, rng);
    const polyD = closedRidgePath(pts);
    const clipId = `rc${i}`;
    ridgeClipDefs.push(`<clipPath id="${clipId}"><path d="${polyD}"/></clipPath>`);

    const layerParts = [
      `<path d="${polyD}" fill="url(#rg${i})"/>`,
    ];

    if (cfg.facets > 0) {
      layerParts.push(
        `<g clip-path="url(#${clipId})">${buildRidgeFacets(pts, sunX, cfg.baseY, cfg.facets)}</g>`,
      );
    }

    if (cfg.striations > 0) {
      const strColor = i <= 2 ? palette.contourWarm : palette.contour;
      layerParts.push(
        `<g clip-path="url(#${clipId})">${buildRidgeStriations(pts, cfg.striations, strColor, 15 + i * 3, i === 2 ? 0.2 : 0.12)}</g>`,
      );
    }

    layerParts.push(buildRimHighlight(pts, sunX, i <= 2 ? palette.core : palette.glow, cfg.rimOp, cfg.rimW));

    // Atmospheric mist tucked between deeper layers
    if (i === 0) {
      ridgeLayers.push(layerParts.join(''));
      ridgeLayers.push(buildMistBand(rng, horizonY + 18, 125, palette.horizon, '0.26'));
    } else if (i === 1) {
      ridgeLayers.push(layerParts.join(''));
      ridgeLayers.push(buildMistBand(rng, horizonY + 74, 130, palette.glow, '0.16'));
    } else if (i === 2) {
      ridgeLayers.push(layerParts.join(''));
      ridgeLayers.push(buildMistBand(rng, horizonY + 165, 165, palette.ridges[3], '0.28'));
    } else {
      ridgeLayers.push(layerParts.join(''));
    }
  }

  const ridgeGradDefs = ridgeConfigs.map((cfg, i) => {
    const topStop = cfg.fill;
    const botStop = i >= 4 ? palette.scrim : palette.ridges[Math.min(5, i + 1)];
    const y1 = Math.max(0, Math.round(((cfg.baseY - 170) / VIEW_H) * 100));
    return `<linearGradient id="rg${i}" x1="0" y1="${y1}%" x2="0" y2="100%"><stop offset="0%" stop-color="${topStop}"/><stop offset="100%" stop-color="${botStop}"/></linearGradient>`;
  });

  // Topographic marching-squares contours sweeping the darker lower half
  const topoContours = buildTopographicContours(rng, horizonY + 100, palette.contour, palette.contourWarm);

  const stars = buildStars(rng, horizonY + 18, 52 + Math.floor(rng() * 28));
  const cirrus = buildCirrusStreaks(rng, horizonY, palette.core, 5 + Math.floor(rng() * 4));
  const aurora = normalized.status === 'pr_ready' || normalized.status === 'pending_question' || rng() < 0.45
    ? buildAuroraRibbons(rng, palette, horizonY, 2 + Math.floor(rng() * 2))
    : '';
  const shafts = buildLightShafts(sunX, sunY, palette, rng, normalized.status === 'error' ? 7 : 5);
  const focalBody = buildFocalBody(archetype, sunX, sunY, sunRadius, palette, rng);

  const sunPctX = round1((sunX / VIEW_W) * 100);
  const sunPctY = round1((sunY / VIEW_H) * 100);
  const horizonPctY = round1(((horizonY + 20) / VIEW_H) * 100);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEW_W} ${VIEW_H}" width="${VIEW_W}" height="${VIEW_H}" role="img">`,
    '<defs>',
    `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="100%">`,
    `<stop offset="0%" stop-color="${palette.zenith}"/>`,
    `<stop offset="28%" stop-color="${palette.skyMid}"/>`,
    `<stop offset="${horizonPctY}%" stop-color="${palette.horizon}"/>`,
    `<stop offset="72%" stop-color="${palette.ridges[4]}"/>`,
    `<stop offset="100%" stop-color="${palette.scrim}"/>`,
    '</linearGradient>',
    `<radialGradient id="sky-bloom" cx="${sunPctX}%" cy="${sunPctY}%" r="58%">`,
    `<stop offset="0%" stop-color="${palette.glow}" stop-opacity="0.46"/>`,
    `<stop offset="42%" stop-color="${palette.horizon}" stop-opacity="0.22"/>`,
    `<stop offset="100%" stop-color="${palette.zenith}" stop-opacity="0"/>`,
    '</radialGradient>',
    `<radialGradient id="sun-halo" cx="50%" cy="50%" r="50%">`,
    `<stop offset="0%" stop-color="${palette.core}" stop-opacity="0.58"/>`,
    `<stop offset="32%" stop-color="${palette.glow}" stop-opacity="0.28"/>`,
    `<stop offset="100%" stop-color="${palette.glow}" stop-opacity="0"/>`,
    '</radialGradient>',
    `<linearGradient id="sun-disc" x1="0" y1="0" x2="0" y2="100%">`,
    `<stop offset="0%" stop-color="${palette.core}"/>`,
    `<stop offset="100%" stop-color="${palette.glow}"/>`,
    '</linearGradient>',
    `<linearGradient id="pillar-glow" x1="0" y1="0" x2="0" y2="100%">`,
    `<stop offset="0%" stop-color="${palette.accent}" stop-opacity="0"/>`,
    `<stop offset="45%" stop-color="${palette.core}" stop-opacity="0.34"/>`,
    `<stop offset="100%" stop-color="${palette.glow}" stop-opacity="0"/>`,
    '</linearGradient>',
    `<linearGradient id="pillar-beam" x1="0" y1="0" x2="0" y2="100%">`,
    `<stop offset="0%" stop-color="${palette.accent}" stop-opacity="0"/>`,
    `<stop offset="42%" stop-color="${palette.core}" stop-opacity="0.48"/>`,
    `<stop offset="68%" stop-color="${palette.glow}" stop-opacity="0.28"/>`,
    `<stop offset="100%" stop-color="${palette.glow}" stop-opacity="0"/>`,
    '</linearGradient>',
    `<linearGradient id="facet-lit" x1="0" y1="0" x2="0" y2="100%">`,
    `<stop offset="0%" stop-color="${palette.glow}" stop-opacity="0.16"/>`,
    `<stop offset="65%" stop-color="${palette.glow}" stop-opacity="0.06"/>`,
    `<stop offset="100%" stop-color="${palette.glow}" stop-opacity="0"/>`,
    '</linearGradient>',
    `<linearGradient id="facet-shadow" x1="0" y1="0" x2="0" y2="100%">`,
    `<stop offset="0%" stop-color="${palette.scrim}" stop-opacity="0.34"/>`,
    `<stop offset="70%" stop-color="${palette.scrim}" stop-opacity="0.14"/>`,
    `<stop offset="100%" stop-color="${palette.scrim}" stop-opacity="0"/>`,
    '</linearGradient>',
    `<linearGradient id="facet-edge" x1="0" y1="0" x2="0" y2="100%">`,
    `<stop offset="0%" stop-color="${palette.core}" stop-opacity="0.22"/>`,
    `<stop offset="60%" stop-color="${palette.glow}" stop-opacity="0.08"/>`,
    `<stop offset="100%" stop-color="${palette.glow}" stop-opacity="0"/>`,
    '</linearGradient>',
    `<linearGradient id="aurora-a" x1="0" y1="0" x2="100%" y2="0">`,
    `<stop offset="0%" stop-color="${palette.accent}" stop-opacity="0"/>`,
    `<stop offset="48%" stop-color="${palette.accent}" stop-opacity="0.85"/>`,
    `<stop offset="100%" stop-color="${palette.glow}" stop-opacity="0"/>`,
    '</linearGradient>',
    `<linearGradient id="aurora-b" x1="0" y1="0" x2="100%" y2="0">`,
    `<stop offset="0%" stop-color="${palette.glow}" stop-opacity="0"/>`,
    `<stop offset="52%" stop-color="${palette.core}" stop-opacity="0.72"/>`,
    `<stop offset="100%" stop-color="${palette.accent}" stop-opacity="0"/>`,
    '</linearGradient>',
    `<linearGradient id="ui-scrim" x1="0" y1="46%" x2="0" y2="100%">`,
    `<stop offset="0%" stop-color="${palette.scrim}" stop-opacity="0"/>`,
    `<stop offset="32%" stop-color="${palette.scrim}" stop-opacity="0.34"/>`,
    `<stop offset="68%" stop-color="${palette.scrim}" stop-opacity="0.68"/>`,
    `<stop offset="100%" stop-color="${palette.scrim}" stop-opacity="0.92"/>`,
    '</linearGradient>',
    `<radialGradient id="vignette" cx="50%" cy="38%" r="74%">`,
    `<stop offset="52%" stop-color="${palette.scrim}" stop-opacity="0"/>`,
    `<stop offset="100%" stop-color="${palette.scrim}" stop-opacity="0.52"/>`,
    '</radialGradient>',
    `<filter id="soft-blur" x="-25%" y="-25%" width="150%" height="150%"><feGaussianBlur stdDeviation="16"/></filter>`,
    `<filter id="mist-blur" x="-15%" y="-25%" width="130%" height="150%"><feGaussianBlur stdDeviation="20"/></filter>`,
    `<filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.78" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter>`,
    ...ridgeGradDefs,
    ...ridgeClipDefs,
    '</defs>',
    // Sky & atmospheric layers
    `<rect width="${VIEW_W}" height="${VIEW_H}" fill="url(#sky)"/>`,
    `<rect width="${VIEW_W}" height="${VIEW_H}" fill="url(#sky-bloom)"/>`,
    `<g>${stars}</g>`,
    aurora ? `<g>${aurora}</g>` : '',
    `<g>${cirrus}</g>`,
    `<g>${shafts}</g>`,
    `<g>${focalBody}</g>`,
    // Layered ridgelines & atmospheric mist
    ...ridgeLayers,
    // Dark UI-safe gradient scrim beneath contour highlight lines so contours remain crisp & tactile
    `<rect width="${VIEW_W}" height="${VIEW_H}" fill="url(#ui-scrim)"/>`,
    // Genuine topographic elevation contour field in the darker lower half
    `<g>${topoContours}</g>`,
    // Subtle corner vignette + fine printmaking grain
    `<rect width="${VIEW_W}" height="${VIEW_H}" fill="url(#vignette)"/>`,
    `<rect width="${VIEW_W}" height="${VIEW_H}" filter="url(#grain)" opacity="0.042"/>`,
    '</svg>',
  ].join('');
}

function isOptInEnabled(value) {
  if (typeof value !== 'string') return false;
  const v = value.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

function resolveTimeoutMs(env) {
  const raw = env && typeof env === 'object' ? env.T3_SWIPE_COVER_TIMEOUT_MS : undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return clamp(Math.floor(parsed), MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
}

function buildSafeImagePrompt(normalizedEvent) {
  const mood = STATUS_PROMPT_MOODS[normalizedEvent.status] || STATUS_PROMPT_MOODS.turn_completed;
  // Pick generic terrain descriptor purely by numeric hash; zero event strings enter prompt.
  const words = hashSeed(`prompt:${normalizedEvent.status}:${normalizedEvent.project}:${normalizedEvent.title}`);
  const terrain = PROMPT_TERRAINS[words[0] % PROMPT_TERRAINS.length];
  return `${mood}, ${terrain}, ${PROMPT_COMPOSITION}`;
}

function isPngBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

function decodeBase64Strict(input) {
  if (typeof input !== 'string' || input.length === 0 || input.length > MAX_B64_LENGTH) {
    return null;
  }
  const compact = input.replace(/\s+/g, '');
  if (compact.length === 0 || compact.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) return null;
  const buf = Buffer.from(compact, 'base64');
  if (buf.length === 0) return null;
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function svgFallback(normalizedEvent) {
  return {
    body: TEXT_ENCODER.encode(coverSVG(normalizedEvent)),
    type: 'image/svg+xml',
  };
}

export async function makeCover(event, env = process.env) {
  const normalized = normalizeEvent(event);
  const safeEnv = env && typeof env === 'object' ? env : {};
  const apiKey = typeof safeEnv.OPENAI_API_KEY === 'string' ? safeEnv.OPENAI_API_KEY.trim() : '';

  if (!isOptInEnabled(safeEnv.T3_SWIPE_AI_COVERS) || !apiKey || typeof globalThis.fetch !== 'function') {
    return svgFallback(normalized);
  }

  const timeoutMs = resolveTimeoutMs(safeEnv);
  const controller = new AbortController();
  let timer = null;

  try {
    const prompt = buildSafeImagePrompt(normalized);
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('cover generation timed out'));
      }, timeoutMs);
    });

    const fetchPromise = globalThis.fetch(OPENAI_IMAGES_URL, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-image-1',
        prompt,
        size: '1024x1536',
        quality: 'medium',
        output_format: 'png',
        n: 1,
      }),
      signal: controller.signal,
    });
    fetchPromise.catch(() => {});

    const response = await Promise.race([fetchPromise, timeoutPromise]);
    if (!response || !response.ok) {
      return svgFallback(normalized);
    }

    const jsonPromise = response.json();
    jsonPromise.catch(() => {});
    const payload = await Promise.race([jsonPromise, timeoutPromise]);
    const b64 = payload?.data?.[0]?.b64_json;
    const pngBytes = decodeBase64Strict(b64);
    if (!isPngBytes(pngBytes)) {
      return svgFallback(normalized);
    }

    return {
      body: pngBytes,
      type: 'image/png',
    };
  } catch {
    return svgFallback(normalized);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}
