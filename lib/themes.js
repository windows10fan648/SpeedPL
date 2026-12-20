const ALLOWED_COLOR_KEYS = [
  'bg',
  'panel',
  'panel-2',
  'panel-hover',
  'text',
  'muted',
  'accent',
  'accent-2',
  'accent-hover',
  'good',
  'warn',
  'bad',
  'border',
  'border-strong'
];

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const BG_STYLES = ['spotlight', 'aurora', 'mesh', 'grid', 'solid'];
const DENSITY_OPTIONS = ['compact', 'comfortable', 'spacious'];
const FONT_STYLES = ['sans', 'mono'];

const DEFAULT_STYLE = {
  panelOpacity: 0.94,
  topbarOpacity: 0.82,
  panelBlur: 14,
  colorBlend: 22,
  bgStyle: 'spotlight',
  glowStrength: 35,
  borderOpacity: 16,
  radius: 14,
  shadowStrength: 45,
  surfaceContrast: 50,
  density: 'comfortable',
  fontStyle: 'sans'
};

const BUILTIN_THEMES = [
  {
    id: 'dark',
    name: 'Dark (default)',
    author: 'SpeedPL',
    builtin: true,
    colors: {
      bg: '#070b14',
      panel: '#0f1623',
      'panel-2': '#151e2e',
      'panel-hover': '#1a2538',
      text: '#f3f6fc',
      muted: '#8b9bb4',
      accent: '#3b82f6',
      'accent-2': '#10b981',
      'accent-hover': '#2563eb',
      good: '#10b981',
      warn: '#f59e0b',
      bad: '#ef4444',
      border: '#25324a',
      'border-strong': '#394b6b'
    },
    style: { ...DEFAULT_STYLE }
  },
  {
    id: 'light',
    name: 'Light',
    author: 'SpeedPL',
    builtin: true,
    colors: {
      bg: '#f6f8fb',
      panel: '#ffffff',
      'panel-2': '#f1f5f9',
      'panel-hover': '#e7eef6',
      text: '#0b1220',
      muted: '#52627a',
      accent: '#2563eb',
      'accent-2': '#0d9488',
      'accent-hover': '#1d4ed8',
      good: '#059669',
      warn: '#d97706',
      bad: '#dc2626',
      border: '#d8e2ee',
      'border-strong': '#b8c8db'
    },
    style: { ...DEFAULT_STYLE, panelOpacity: 0.96, glowStrength: 24, borderOpacity: 14, shadowStrength: 30 }
  },
  {
    id: 'aurora-glass',
    name: 'Aurora Glass',
    author: 'SpeedPL',
    builtin: true,
    colors: {
      bg: '#050814',
      panel: '#0e1630',
      'panel-2': '#172347',
      'panel-hover': '#20305c',
      text: '#f4f7ff',
      muted: '#95a5d4',
      accent: '#6366f1',
      'accent-2': '#14b8a6',
      'accent-hover': '#4f46e5',
      good: '#10b981',
      warn: '#f59e0b',
      bad: '#f43f5e',
      border: '#364675',
      'border-strong': '#566aa3'
    },
    style: {
      panelOpacity: 0.56,
      topbarOpacity: 0.45,
      panelBlur: 22,
      colorBlend: 48,
      bgStyle: 'aurora',
      glowStrength: 78,
      borderOpacity: 24,
      radius: 18,
      shadowStrength: 62,
      surfaceContrast: 55,
      density: 'comfortable',
      fontStyle: 'sans'
    }
  }
];

function normalizeHexColor(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return null;
  if (trimmed.length === 4) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

function hexToRgb(hex) {
  const norm = normalizeHexColor(hex);
  if (!norm || norm.length < 7) return null;
  return {
    r: parseInt(norm.slice(1, 3), 16),
    g: parseInt(norm.slice(3, 5), 16),
    b: parseInt(norm.slice(5, 7), 16)
  };
}

function rgbToHex(r, g, b) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn: h = (gn - bn) / d + (gn < bn ? 6 : 0); break;
      case gn: h = (bn - rn) / d + 2; break;
      case bn: h = (rn - gn) / d + 4; break;
    }
    h /= 6;
  }
  return { h: h * 360, s, l };
}

function hslToRgb(h, s, l) {
  const hn = (((h % 360) + 360) % 360) / 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: Math.round(hue2rgb(p, q, hn + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, hn) * 255),
    b: Math.round(hue2rgb(p, q, hn - 1 / 3) * 255)
  };
}

function shiftHueHex(hex, degrees, lightnessDelta = 0) {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const nextL = Math.max(0.08, Math.min(0.92, hsl.l + lightnessDelta));
  const next = hslToRgb(hsl.h + degrees, Math.min(0.95, Math.max(0.28, hsl.s)), nextL);
  return rgbToHex(next.r, next.g, next.b);
}

function mixHex(hexA, hexB, weightB) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  if (!a || !b) return hexA;
  const w = Math.max(0, Math.min(1, weightB));
  return rgbToHex(
    a.r * (1 - w) + b.r * w,
    a.g * (1 - w) + b.g * w,
    a.b * (1 - w) + b.b * w
  );
}

function isLightHex(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return false;
  const luminance = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
  return luminance > 0.55;
}

function clampNumber(value, min, max, fallback, decimals = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  if (decimals <= 0) return Math.round(clamped);
  const factor = Math.pow(10, decimals);
  return Math.round(clamped * factor) / factor;
}

function sanitizeStyle(rawStyle) {
  const src = rawStyle && typeof rawStyle === 'object' && !Array.isArray(rawStyle) ? rawStyle : {};
  return {
    panelOpacity: clampNumber(src.panelOpacity, 0.12, 1, DEFAULT_STYLE.panelOpacity, 2),
    topbarOpacity: clampNumber(src.topbarOpacity, 0.12, 1, DEFAULT_STYLE.topbarOpacity, 2),
    panelBlur: clampNumber(src.panelBlur, 0, 36, DEFAULT_STYLE.panelBlur, 0),
    colorBlend: clampNumber(src.colorBlend, 0, 100, DEFAULT_STYLE.colorBlend, 0),
    bgStyle: BG_STYLES.includes(String(src.bgStyle || '')) ? String(src.bgStyle) : DEFAULT_STYLE.bgStyle,
    glowStrength: clampNumber(src.glowStrength, 0, 100, DEFAULT_STYLE.glowStrength, 0),
    borderOpacity: clampNumber(src.borderOpacity, 0, 100, DEFAULT_STYLE.borderOpacity, 0),
    radius: clampNumber(src.radius, 0, 28, DEFAULT_STYLE.radius, 0),
    shadowStrength: clampNumber(src.shadowStrength, 0, 100, DEFAULT_STYLE.shadowStrength, 0),
    surfaceContrast: clampNumber(src.surfaceContrast, 0, 100, DEFAULT_STYLE.surfaceContrast, 0),
    density: DENSITY_OPTIONS.includes(String(src.density || '')) ? String(src.density) : DEFAULT_STYLE.density,
    fontStyle: FONT_STYLES.includes(String(src.fontStyle || '')) ? String(src.fontStyle) : DEFAULT_STYLE.fontStyle
  };
}

function sanitizeColors(rawColors, rawStyle) {
  if (!rawColors || typeof rawColors !== 'object' || Array.isArray(rawColors)) {
    return { error: 'Colors object is required.' };
  }

  const style = sanitizeStyle(rawStyle || rawColors._style);
  const blendRatio = style.colorBlend / 100;

  const cleaned = {};
  for (const key of ALLOWED_COLOR_KEYS) {
    if (rawColors[key] !== undefined && rawColors[key] !== null && rawColors[key] !== '') {
      const normalized = normalizeHexColor(String(rawColors[key]));
      if (!normalized) {
        return { error: `Invalid hex color for "${key}". Expected #RGB, #RRGGBB, or #RRGGBBAA.` };
      }
      cleaned[key] = normalized;
    }
  }

  for (const requiredKey of ['bg', 'panel', 'text', 'accent']) {
    if (!cleaned[requiredKey]) {
      return { error: `Missing required color "${requiredKey}".` };
    }
  }

  const light = isLightHex(cleaned.bg);
  if (!cleaned['accent-2']) {
    cleaned['accent-2'] = shiftHueHex(cleaned.accent, 42, light ? -0.02 : 0.04);
  }
  if (!cleaned['accent-hover']) {
    cleaned['accent-hover'] = mixHex(cleaned.accent, light ? '#000000' : '#ffffff', light ? 0.14 : 0.12);
  }
  if (!cleaned['panel-2']) {
    const baseElevated = mixHex(cleaned.panel, cleaned.text, light ? 0.05 : 0.075);
    cleaned['panel-2'] = mixHex(baseElevated, cleaned.accent, 0.04 + blendRatio * 0.16);
  }
  if (!cleaned['panel-hover']) {
    const baseHover = mixHex(cleaned['panel-2'], cleaned.text, light ? 0.04 : 0.06);
    cleaned['panel-hover'] = mixHex(baseHover, cleaned.accent, 0.06 + blendRatio * 0.2);
  }
  if (!cleaned.muted) {
    const baseMuted = mixHex(cleaned.text, cleaned.bg, 0.42);
    cleaned.muted = mixHex(baseMuted, cleaned.accent, 0.05 + blendRatio * 0.14);
  }
  if (!cleaned.border) {
    const baseBorder = mixHex(cleaned.panel, cleaned.text, light ? 0.14 : 0.18);
    cleaned.border = mixHex(baseBorder, cleaned.accent, 0.08 + blendRatio * 0.22);
  }
  if (!cleaned['border-strong']) {
    const baseStrong = mixHex(cleaned.border, cleaned.text, light ? 0.22 : 0.24);
    cleaned['border-strong'] = mixHex(baseStrong, cleaned.accent, 0.1 + blendRatio * 0.24);
  }
  if (!cleaned.good) {
    cleaned.good = mixHex(light ? '#059669' : '#10b981', cleaned['accent-2'], 0.1 + blendRatio * 0.12);
  }
  if (!cleaned.warn) {
    cleaned.warn = mixHex(light ? '#d97706' : '#f59e0b', cleaned.accent, 0.04 + blendRatio * 0.08);
  }
  if (!cleaned.bad) {
    cleaned.bad = mixHex(light ? '#dc2626' : '#ef4444', cleaned.accent, 0.04 + blendRatio * 0.08);
  }

  return { colors: cleaned, style };
}

function unpackStoredTheme(row) {
  const raw = typeof row.colors === 'string' ? JSON.parse(row.colors) : (row.colors || {});
  const extractedStyle = raw && typeof raw._style === 'object' ? raw._style : {};
  const colorsOnly = {};
  for (const key of ALLOWED_COLOR_KEYS) {
    if (raw[key] !== undefined) colorsOnly[key] = raw[key];
  }
  const style = sanitizeStyle(extractedStyle);
  const validated = sanitizeColors(colorsOnly, style);
  return {
    id: row.id,
    name: row.name,
    author: row.author,
    builtin: false,
    colors: validated.colors || colorsOnly,
    style: validated.style || style
  };
}

function sanitizeLabel(value, maxLen) {
  return String(value || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function createThemeStore({ dbEnabled, getDbType, getPgPool, getMysqlPool }) {
  const memoryThemes = BUILTIN_THEMES.map((t) => ({
    ...t,
    colors: { ...t.colors },
    style: { ...t.style }
  }));

  async function listThemes() {
    if (!dbEnabled()) return memoryThemes;
    try {
      const dbType = getDbType();
      let dbRows;
      if (dbType === 'pg') {
        const r = await getPgPool().query('SELECT id, name, author, colors FROM themes ORDER BY created_at DESC');
        dbRows = r.rows.map(unpackStoredTheme);
      } else {
        const [rows] = await getMysqlPool().query('SELECT id, name, author, colors FROM themes ORDER BY created_at DESC');
        dbRows = rows.map(unpackStoredTheme);
      }
      const builtins = memoryThemes.filter((t) => t.builtin);
      return [...builtins, ...dbRows];
    } catch (e) {
      console.error('listThemes failed:', e.message);
      return memoryThemes;
    }
  }

  async function saveTheme({ idPrefix = 'custom', name, author, colors, style }) {
    const cleanName = sanitizeLabel(name, 60);
    if (!cleanName) {
      throw new Error('Theme name is required.');
    }
    const cleanAuthor = sanitizeLabel(author || 'Anonymous', 40) || 'Anonymous';
    const validated = sanitizeColors(colors, style);
    if (validated.error) {
      throw new Error(validated.error);
    }

    const theme = {
      id: `${idPrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: cleanName,
      author: cleanAuthor,
      builtin: false,
      colors: validated.colors,
      style: validated.style
    };

    if (!dbEnabled()) {
      memoryThemes.push(theme);
      return theme;
    }

    // Store style options inside the existing JSON colors column to avoid breaking old DB schemas.
    const dbPayload = { ...theme.colors, _style: theme.style };
    try {
      if (getDbType() === 'pg') {
        await getPgPool().query(
          'INSERT INTO themes (id, name, author, colors) VALUES ($1,$2,$3,$4)',
          [theme.id, theme.name, theme.author, dbPayload]
        );
      } else {
        await getMysqlPool().query(
          'INSERT INTO themes (id, name, author, colors) VALUES (?,?,?,?)',
          [theme.id, theme.name, theme.author, JSON.stringify(dbPayload)]
        );
      }
      return theme;
    } catch (e) {
      console.error('saveTheme failed:', e.message);
      memoryThemes.push(theme);
      return theme;
    }
  }

  async function deleteTheme(id) {
    const targetId = String(id || '').trim();
    if (!targetId) return { deleted: false, reason: 'Missing id.' };
    if (BUILTIN_THEMES.some((t) => t.id === targetId)) {
      return { deleted: false, reason: 'Built-in themes cannot be deleted.' };
    }

    let removed = false;
    const idx = memoryThemes.findIndex((t) => t.id === targetId && !t.builtin);
    if (idx !== -1) {
      memoryThemes.splice(idx, 1);
      removed = true;
    }

    if (dbEnabled()) {
      try {
        if (getDbType() === 'pg') {
          const r = await getPgPool().query('DELETE FROM themes WHERE id = $1', [targetId]);
          if (r.rowCount > 0) removed = true;
        } else {
          const [r] = await getMysqlPool().query('DELETE FROM themes WHERE id = ?', [targetId]);
          if (r.affectedRows > 0) removed = true;
        }
      } catch (e) {
        console.error('deleteTheme failed:', e.message);
      }
    }

    return { deleted: removed };
  }

  return {
    BUILTIN_THEMES,
    ALLOWED_COLOR_KEYS,
    DEFAULT_STYLE,
    BG_STYLES,
    DENSITY_OPTIONS,
    FONT_STYLES,
    sanitizeColors,
    sanitizeStyle,
    sanitizeLabel,
    listThemes,
    saveTheme,
    deleteTheme
  };
}

module.exports = {
  ALLOWED_COLOR_KEYS,
  BUILTIN_THEMES,
  DEFAULT_STYLE,
  BG_STYLES,
  DENSITY_OPTIONS,
  FONT_STYLES,
  normalizeHexColor,
  mixHex,
  shiftHueHex,
  sanitizeColors,
  sanitizeStyle,
  sanitizeLabel,
  createThemeStore
};
