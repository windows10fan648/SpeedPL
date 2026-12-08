const ALLOWED_COLOR_KEYS = [
  'bg',
  'panel',
  'panel-2',
  'panel-hover',
  'text',
  'muted',
  'accent',
  'accent-hover',
  'good',
  'warn',
  'bad',
  'border',
  'border-strong'
];

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const BUILTIN_THEMES = [
  {
    id: 'dark',
    name: 'Dark (default)',
    author: 'SpeedPL',
    builtin: true,
    colors: {
      bg: '#090d16',
      panel: '#111827',
      'panel-2': '#182235',
      text: '#f1f5f9',
      muted: '#94a3b8',
      accent: '#3b82f6',
      good: '#10b981',
      warn: '#f59e0b',
      bad: '#ef4444',
      border: '#243047'
    }
  },
  {
    id: 'light',
    name: 'Light',
    author: 'SpeedPL',
    builtin: true,
    colors: {
      bg: '#f8fafc',
      panel: '#ffffff',
      'panel-2': '#f1f5f9',
      text: '#0f172a',
      muted: '#475569',
      accent: '#2563eb',
      good: '#059669',
      warn: '#d97706',
      bad: '#dc2626',
      border: '#e2e8f0'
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

function mixHex(hexA, hexB, weightB) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  if (!a || !b) return hexA;
  const w = Math.max(0, Math.min(1, weightB));
  const r = Math.round(a.r * (1 - w) + b.r * w);
  const g = Math.round(a.g * (1 - w) + b.g * w);
  const bl = Math.round(a.b * (1 - w) + b.b * w);
  return `#${[r, g, bl].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function isLightHex(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return false;
  const luminance = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
  return luminance > 0.55;
}

function sanitizeColors(rawColors) {
  if (!rawColors || typeof rawColors !== 'object' || Array.isArray(rawColors)) {
    return { error: 'Colors object is required.' };
  }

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
  if (!cleaned['panel-2']) {
    cleaned['panel-2'] = mixHex(cleaned.panel, cleaned.text, light ? 0.05 : 0.08);
  }
  if (!cleaned.muted) {
    cleaned.muted = mixHex(cleaned.text, cleaned.bg, 0.42);
  }
  if (!cleaned.border) {
    cleaned.border = mixHex(cleaned.panel, cleaned.text, light ? 0.14 : 0.18);
  }
  if (!cleaned.good) {
    cleaned.good = light ? '#059669' : '#10b981';
  }
  if (!cleaned.warn) {
    cleaned.warn = light ? '#d97706' : '#f59e0b';
  }
  if (!cleaned.bad) {
    cleaned.bad = light ? '#dc2626' : '#ef4444';
  }

  return { colors: cleaned };
}

function sanitizeLabel(value, maxLen) {
  return String(value || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function createThemeStore({ dbEnabled, getDbType, getPgPool, getMysqlPool }) {
  const memoryThemes = [...BUILTIN_THEMES.map((t) => ({ ...t, colors: { ...t.colors } }))];

  async function listThemes() {
    if (!dbEnabled()) return memoryThemes;
    try {
      const dbType = getDbType();
      let dbRows;
      if (dbType === 'pg') {
        const r = await getPgPool().query('SELECT id, name, author, colors FROM themes ORDER BY created_at DESC');
        dbRows = r.rows.map((row) => ({
          id: row.id,
          name: row.name,
          author: row.author,
          builtin: false,
          colors: row.colors
        }));
      } else {
        const [rows] = await getMysqlPool().query('SELECT id, name, author, colors FROM themes ORDER BY created_at DESC');
        dbRows = rows.map((row) => ({
          id: row.id,
          name: row.name,
          author: row.author,
          builtin: false,
          colors: typeof row.colors === 'string' ? JSON.parse(row.colors) : row.colors
        }));
      }
      const builtins = memoryThemes.filter((t) => t.builtin);
      return [...builtins, ...dbRows];
    } catch (e) {
      console.error('listThemes failed:', e.message);
      return memoryThemes;
    }
  }

  async function saveTheme({ idPrefix = 'custom', name, author, colors }) {
    const cleanName = sanitizeLabel(name, 60);
    if (!cleanName) {
      throw new Error('Theme name is required.');
    }
    const cleanAuthor = sanitizeLabel(author || 'Anonymous', 40) || 'Anonymous';
    const validated = sanitizeColors(colors);
    if (validated.error) {
      throw new Error(validated.error);
    }

    const theme = {
      id: `${idPrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: cleanName,
      author: cleanAuthor,
      builtin: false,
      colors: validated.colors
    };

    if (!dbEnabled()) {
      memoryThemes.push(theme);
      return theme;
    }

    try {
      if (getDbType() === 'pg') {
        await getPgPool().query(
          'INSERT INTO themes (id, name, author, colors) VALUES ($1,$2,$3,$4)',
          [theme.id, theme.name, theme.author, theme.colors]
        );
      } else {
        await getMysqlPool().query(
          'INSERT INTO themes (id, name, author, colors) VALUES (?,?,?,?)',
          [theme.id, theme.name, theme.author, JSON.stringify(theme.colors)]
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
    sanitizeColors,
    sanitizeLabel,
    listThemes,
    saveTheme,
    deleteTheme
  };
}

module.exports = {
  ALLOWED_COLOR_KEYS,
  BUILTIN_THEMES,
  normalizeHexColor,
  sanitizeColors,
  sanitizeLabel,
  createThemeStore
};
