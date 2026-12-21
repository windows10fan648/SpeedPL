(function (global) {
  'use strict';

  var THEME_KEY = 'speedpl_theme';
  var CUSTOM_THEME_KEY = 'speedpl_custom_theme';
  var ALLOWED_KEYS = [
    'bg', 'panel', 'panel-2', 'panel-hover', 'text', 'muted',
    'accent', 'accent-2', 'accent-hover', 'good', 'warn', 'bad',
    'border', 'border-strong'
  ];
  var ALLOWED_KEY_MAP = Object.create(null);
  for (var i = 0; i < ALLOWED_KEYS.length; i++) ALLOWED_KEY_MAP[ALLOWED_KEYS[i]] = true;

  var SAFE_HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
  var BG_STYLES = ['spotlight', 'aurora', 'mesh', 'grid', 'solid'];
  var DENSITIES = ['compact', 'comfortable', 'spacious'];
  var FONT_STYLES = ['sans', 'mono'];

  var DEFAULT_STYLE = {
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

  var STYLE_PRESETS = {
    default: {
      label: 'Default',
      style: {
        panelOpacity: 0.94, topbarOpacity: 0.82, panelBlur: 14, colorBlend: 22,
        bgStyle: 'spotlight', glowStrength: 35, borderOpacity: 16, radius: 14,
        shadowStrength: 45, surfaceContrast: 50, density: 'comfortable', fontStyle: 'sans'
      }
    },
    glass: {
      label: 'Frosted Glass',
      style: {
        panelOpacity: 0.52, topbarOpacity: 0.42, panelBlur: 24, colorBlend: 48,
        bgStyle: 'aurora', glowStrength: 80, borderOpacity: 26, radius: 18,
        shadowStrength: 62, surfaceContrast: 56, density: 'comfortable', fontStyle: 'sans'
      }
    },
    mesh: {
      label: 'Soft Mesh',
      style: {
        panelOpacity: 0.66, topbarOpacity: 0.55, panelBlur: 18, colorBlend: 60,
        bgStyle: 'mesh', glowStrength: 70, borderOpacity: 14, radius: 22,
        shadowStrength: 38, surfaceContrast: 46, density: 'spacious', fontStyle: 'sans'
      }
    },
    grid: {
      label: 'Cyber Grid',
      style: {
        panelOpacity: 0.72, topbarOpacity: 0.6, panelBlur: 12, colorBlend: 44,
        bgStyle: 'grid', glowStrength: 76, borderOpacity: 32, radius: 8,
        shadowStrength: 58, surfaceContrast: 62, density: 'compact', fontStyle: 'mono'
      }
    },
    terminal: {
      label: 'Sharp Terminal',
      style: {
        panelOpacity: 0.96, topbarOpacity: 0.92, panelBlur: 0, colorBlend: 18,
        bgStyle: 'solid', glowStrength: 0, borderOpacity: 28, radius: 2,
        shadowStrength: 0, surfaceContrast: 60, density: 'compact', fontStyle: 'mono'
      }
    },
    minimal: {
      label: 'Borderless Air',
      style: {
        panelOpacity: 0.78, topbarOpacity: 0.68, panelBlur: 16, colorBlend: 32,
        bgStyle: 'spotlight', glowStrength: 42, borderOpacity: 0, radius: 20,
        shadowStrength: 28, surfaceContrast: 40, density: 'spacious', fontStyle: 'sans'
      }
    }
  };

  var BETA_STYLE_PRESETS = {
    oled: {
      label: 'Obsidian OLED (Beta)',
      beta: true,
      style: {
        panelOpacity: 0.98, topbarOpacity: 0.96, panelBlur: 0, colorBlend: 16,
        bgStyle: 'solid', glowStrength: 18, borderOpacity: 20, radius: 12,
        shadowStrength: 0, surfaceContrast: 35, density: 'compact', fontStyle: 'sans'
      }
    },
    paper: {
      label: 'Paper Ink (Beta)',
      beta: true,
      style: {
        panelOpacity: 0.96, topbarOpacity: 0.94, panelBlur: 0, colorBlend: 12,
        bgStyle: 'solid', glowStrength: 0, borderOpacity: 24, radius: 4,
        shadowStrength: 14, surfaceContrast: 48, density: 'comfortable', fontStyle: 'sans'
      }
    },
    vapor: {
      label: 'Vapor Neon (Beta)',
      beta: true,
      style: {
        panelOpacity: 0.58, topbarOpacity: 0.48, panelBlur: 20, colorBlend: 68,
        bgStyle: 'mesh', glowStrength: 92, borderOpacity: 30, radius: 16,
        shadowStrength: 70, surfaceContrast: 58, density: 'comfortable', fontStyle: 'mono'
      }
    }
  };

  var PERF_MODE_KEY = 'speedpl_perf_mode';
  var BETA_FLAGS_KEY = 'speedpl_beta_flags';
  var BETA_PROFILE_KEY = 'speedpl_beta_profile';
  var DEFAULT_BETA_FLAGS = {
    perf_lite: false,
    live_peak_telemetry: true,
    instant_tier_label: true,
    experimental_theme_presets: true
  };

  function detectConstrainedHardware() {
    try {
      if (typeof navigator !== 'undefined') {
        if (typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 2) {
          return true;
        }
        if (typeof navigator.deviceMemory === 'number' && navigator.deviceMemory > 0 && navigator.deviceMemory <= 2) {
          return true;
        }
      }
      if (global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return true;
      }
    } catch (e) {}
    return false;
  }

  function getPerfMode() {
    try {
      var saved = localStorage.getItem(PERF_MODE_KEY);
      if (saved === 'lite' || saved === 'full' || saved === 'auto') return saved;
    } catch (e) {}
    return 'auto';
  }

  function isLiteMode() {
    var mode = getPerfMode();
    if (mode === 'lite') return true;
    if (mode === 'full') return false;
    return detectConstrainedHardware();
  }

  function notifyThemeChange() {
    try {
      global.dispatchEvent(new CustomEvent('speedpl:themechange', {
        detail: { lite: isLiteMode() }
      }));
    } catch (e) {}
  }

  function applyPerfAttributes() {
    var lite = isLiteMode();
    var root = document.documentElement;
    root.setAttribute('data-perf', lite ? 'lite' : 'full');
    if (lite) {
      root.setAttribute('data-no-blur', '1');
    } else {
      var active = getActiveTheme();
      if (active && active.style && Number(active.style.panelBlur) === 0) {
        root.setAttribute('data-no-blur', '1');
      } else {
        root.removeAttribute('data-no-blur');
      }
    }
    return lite;
  }

  function setPerfMode(mode) {
    var next = (mode === 'lite' || mode === 'full' || mode === 'auto') ? mode : 'auto';
    try { localStorage.setItem(PERF_MODE_KEY, next); } catch (e) {}
    try {
      var flags = getBetaFlags();
      flags.perf_lite = next === 'lite';
      localStorage.setItem(BETA_FLAGS_KEY, JSON.stringify(flags));
    } catch (e) {}
    var lite = applyPerfAttributes();
    notifyThemeChange();
    return lite;
  }

  function getBetaFlags() {
    var out = Object.assign({}, DEFAULT_BETA_FLAGS);
    try {
      var raw = localStorage.getItem(BETA_FLAGS_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          Object.keys(DEFAULT_BETA_FLAGS).forEach(function (k) {
            if (typeof parsed[k] === 'boolean') out[k] = parsed[k];
          });
        }
      }
    } catch (e) {}
    out.perf_lite = getPerfMode() === 'lite';
    return out;
  }

  function setBetaFlag(key, enabled) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_BETA_FLAGS, key)) return getBetaFlags();
    var val = Boolean(enabled);
    if (key === 'perf_lite') {
      setPerfMode(val ? 'lite' : 'auto');
      return getBetaFlags();
    }
    var flags = getBetaFlags();
    flags[key] = val;
    try { localStorage.setItem(BETA_FLAGS_KEY, JSON.stringify(flags)); } catch (e) {}
    notifyThemeChange();
    return flags;
  }

  function isFeatureEnabled(key) {
    var flags = getBetaFlags();
    return Boolean(flags[key]);
  }

  function getBetaProfile() {
    try {
      var raw = localStorage.getItem(BETA_PROFILE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function setBetaProfile(profile) {
    try {
      if (!profile) localStorage.removeItem(BETA_PROFILE_KEY);
      else localStorage.setItem(BETA_PROFILE_KEY, JSON.stringify(profile));
    } catch (e) {}
  }

  function safeHex(val, fallback) {
    var s = String(val || '').trim();
    if (!SAFE_HEX_RE.test(s)) return fallback || '';
    if (s.length === 4) {
      return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
    }
    return s.toLowerCase();
  }

  function hexToRgb(hex) {
    var norm = safeHex(hex, '');
    if (!norm || norm.length < 7) return null;
    return {
      r: parseInt(norm.slice(1, 3), 16),
      g: parseInt(norm.slice(3, 5), 16),
      b: parseInt(norm.slice(5, 7), 16)
    };
  }

  function rgbToHex(r, g, b) {
    var clamp = function (n) { return Math.max(0, Math.min(255, Math.round(n))); };
    var part = function (v) { return clamp(v).toString(16).padStart(2, '0'); };
    return '#' + part(r) + part(g) + part(b);
  }

  function rgbToHsl(r, g, b) {
    var rn = r / 255, gn = g / 255, bn = b / 255;
    var max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
    var h = 0, s = 0, l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
      else if (max === gn) h = (bn - rn) / d + 2;
      else h = (rn - gn) / d + 4;
      h /= 6;
    }
    return { h: h * 360, s: s, l: l };
  }

  function hslToRgb(h, s, l) {
    var hn = (((h % 360) + 360) % 360) / 360;
    if (s === 0) {
      var v = Math.round(l * 255);
      return { r: v, g: v, b: v };
    }
    var hue2rgb = function (p, q, t) {
      var tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    return {
      r: Math.round(hue2rgb(p, q, hn + 1 / 3) * 255),
      g: Math.round(hue2rgb(p, q, hn) * 255),
      b: Math.round(hue2rgb(p, q, hn - 1 / 3) * 255)
    };
  }

  function mixHex(hexA, hexB, weightB) {
    var a = hexToRgb(hexA), b = hexToRgb(hexB);
    if (!a || !b) return hexA;
    var w = Math.max(0, Math.min(1, weightB));
    return rgbToHex(
      a.r * (1 - w) + b.r * w,
      a.g * (1 - w) + b.g * w,
      a.b * (1 - w) + b.b * w
    );
  }

  function shiftHueHex(hex, degrees, lightnessDelta) {
    var rgb = hexToRgb(hex);
    if (!rgb) return hex;
    var hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
    var nextL = Math.max(0.08, Math.min(0.92, hsl.l + (lightnessDelta || 0)));
    var next = hslToRgb(hsl.h + degrees, Math.min(0.95, Math.max(0.28, hsl.s)), nextL);
    return rgbToHex(next.r, next.g, next.b);
  }

  function isLightHex(hex) {
    var rgb = hexToRgb(hex);
    if (!rgb) return false;
    return (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255 > 0.55;
  }

  function clampNum(val, min, max, fallback, decimals) {
    var n = Number(val);
    if (!isFinite(n)) return fallback;
    var c = Math.max(min, Math.min(max, n));
    if (!decimals) return Math.round(c);
    var f = Math.pow(10, decimals);
    return Math.round(c * f) / f;
  }

  function sanitizeStyle(rawStyle) {
    var src = rawStyle && typeof rawStyle === 'object' ? rawStyle : {};
    var bg = String(src.bgStyle || '');
    var den = String(src.density || '');
    var fnt = String(src.fontStyle || '');
    return {
      panelOpacity: clampNum(src.panelOpacity, 0.12, 1, DEFAULT_STYLE.panelOpacity, 2),
      topbarOpacity: clampNum(src.topbarOpacity, 0.12, 1, DEFAULT_STYLE.topbarOpacity, 2),
      panelBlur: clampNum(src.panelBlur, 0, 36, DEFAULT_STYLE.panelBlur, 0),
      colorBlend: clampNum(src.colorBlend, 0, 100, DEFAULT_STYLE.colorBlend, 0),
      bgStyle: BG_STYLES.indexOf(bg) !== -1 ? bg : DEFAULT_STYLE.bgStyle,
      glowStrength: clampNum(src.glowStrength, 0, 100, DEFAULT_STYLE.glowStrength, 0),
      borderOpacity: clampNum(src.borderOpacity, 0, 100, DEFAULT_STYLE.borderOpacity, 0),
      radius: clampNum(src.radius, 0, 28, DEFAULT_STYLE.radius, 0),
      shadowStrength: clampNum(src.shadowStrength, 0, 100, DEFAULT_STYLE.shadowStrength, 0),
      surfaceContrast: clampNum(src.surfaceContrast, 0, 100, DEFAULT_STYLE.surfaceContrast, 0),
      density: DENSITIES.indexOf(den) !== -1 ? den : DEFAULT_STYLE.density,
      fontStyle: FONT_STYLES.indexOf(fnt) !== -1 ? fnt : DEFAULT_STYLE.fontStyle
    };
  }

  function blendPalette(rawColors, rawStyle) {
    var src = rawColors && typeof rawColors === 'object' ? rawColors : {};
    var style = sanitizeStyle(rawStyle);
    var blend = style.colorBlend / 100;
    var contrastShift = (style.surfaceContrast - 50) / 100; // -0.5 to +0.5

    var out = {};
    for (var i = 0; i < ALLOWED_KEYS.length; i++) {
      var k = ALLOWED_KEYS[i];
      if (src[k]) {
        var valid = safeHex(src[k], '');
        if (valid) out[k] = valid;
      }
    }

    var bg = out.bg || '#070b14';
    var panel = out.panel || mixHex(bg, '#ffffff', 0.06);
    var text = out.text || (isLightHex(bg) ? '#0b1220' : '#f3f6fc');
    var accent = out.accent || '#3b82f6';
    var light = isLightHex(bg);

    out.bg = bg;
    out.text = text;
    out.accent = accent;

    // Blend surface subtly between bg, user panel, and accent so human picks harmonize smoothly.
    var surfaceBase = contrastShift < 0
      ? mixHex(panel, bg, Math.abs(contrastShift) * 0.72)
      : mixHex(panel, light ? '#ffffff' : text, contrastShift * 0.14);
    out.panel = blend > 0
      ? mixHex(surfaceBase, accent, blend * (light ? 0.07 : 0.11))
      : surfaceBase;

    if (!out['accent-2']) {
      out['accent-2'] = shiftHueHex(accent, 42, light ? -0.02 : 0.04);
    }
    if (!out['accent-hover']) {
      out['accent-hover'] = mixHex(accent, light ? '#000000' : '#ffffff', light ? 0.14 : 0.12);
    }
    if (!out['panel-2']) {
      var elev = mixHex(out.panel, text, light ? 0.045 : 0.075);
      out['panel-2'] = mixHex(elev, accent, 0.04 + blend * 0.16);
    }
    if (!out['panel-hover']) {
      var hov = mixHex(out['panel-2'], text, light ? 0.04 : 0.06);
      out['panel-hover'] = mixHex(hov, out['accent-2'], 0.06 + blend * 0.18);
    }
    if (!out.muted) {
      var baseMuted = mixHex(text, bg, 0.42);
      out.muted = mixHex(baseMuted, accent, 0.05 + blend * 0.14);
    }
    if (!out.border) {
      var baseBorder = mixHex(out.panel, text, light ? 0.18 : 0.22);
      out.border = mixHex(baseBorder, accent, 0.1 + blend * 0.26);
    }
    if (!out['border-strong']) {
      var baseStrong = mixHex(out.border, text, light ? 0.22 : 0.24);
      out['border-strong'] = mixHex(baseStrong, out['accent-2'], 0.12 + blend * 0.24);
    }
    if (!out.good) {
      out.good = mixHex(light ? '#059669' : '#10b981', out['accent-2'], 0.1 + blend * 0.12);
    }
    if (!out.warn) {
      out.warn = mixHex(light ? '#d97706' : '#f59e0b', accent, 0.04 + blend * 0.08);
    }
    if (!out.bad) {
      out.bad = mixHex(light ? '#dc2626' : '#ef4444', accent, 0.04 + blend * 0.08);
    }

    return { colors: out, style: style, light: light };
  }

  function hexAlpha(hex, alpha) {
    var rgb = hexToRgb(hex);
    if (!rgb) return hex;
    var a = Math.max(0, Math.min(1, alpha));
    return 'rgba(' + rgb.r + ', ' + rgb.g + ', ' + rgb.b + ', ' + a.toFixed(3) + ')';
  }

  function buildBgImage(colors, style) {
    var glow = style.glowStrength / 100;
    var accent = colors.accent;
    var accent2 = colors['accent-2'] || accent;
    var good = colors.good || accent2;
    var text = colors.text || '#ffffff';

    if (style.bgStyle === 'solid') return 'none';
    if (style.bgStyle === 'aurora') {
      return [
        'radial-gradient(900px 540px at 14% -8%, ' + hexAlpha(accent, 0.34 * glow) + ', transparent 68%)',
        'radial-gradient(780px 520px at 88% 12%, ' + hexAlpha(accent2, 0.28 * glow) + ', transparent 68%)',
        'radial-gradient(700px 460px at 52% 96%, ' + hexAlpha(good, 0.2 * glow) + ', transparent 72%)'
      ].join(', ');
    }
    if (style.bgStyle === 'mesh') {
      return [
        'radial-gradient(640px 480px at 8% 18%, ' + hexAlpha(accent, 0.3 * glow) + ', transparent 66%)',
        'radial-gradient(620px 480px at 92% 24%, ' + hexAlpha(accent2, 0.26 * glow) + ', transparent 66%)',
        'radial-gradient(560px 420px at 26% 86%, ' + hexAlpha(good, 0.22 * glow) + ', transparent 68%)',
        'radial-gradient(540px 400px at 78% 82%, ' + hexAlpha(mixHex(accent, accent2, 0.5), 0.24 * glow) + ', transparent 68%)'
      ].join(', ');
    }
    if (style.bgStyle === 'grid') {
      var lineColor = hexAlpha(mixHex(text, accent, 0.45), 0.085);
      return [
        'radial-gradient(880px 460px at 50% -10%, ' + hexAlpha(accent, 0.3 * glow) + ', transparent 70%)',
        'radial-gradient(640px 380px at 85% 92%, ' + hexAlpha(accent2, 0.22 * glow) + ', transparent 72%)',
        'linear-gradient(' + lineColor + ' 1px, transparent 1px)',
        'linear-gradient(90deg, ' + lineColor + ' 1px, transparent 1px)'
      ].join(', ');
    }
    // spotlight (default)
    return [
      'radial-gradient(960px 460px at 50% -110px, ' + hexAlpha(accent, 0.32 * glow) + ', transparent 68%)',
      'radial-gradient(640px 360px at 88% 8%, ' + hexAlpha(accent2, 0.18 * glow) + ', transparent 70%)'
    ].join(', ');
  }

  function buildCssVarsText(themeObj) {
    var blended = blendPalette(themeObj.colors || {}, themeObj.style || {});
    var c = blended.colors;
    var s = blended.style;
    var borderBase = c.border;
    var borderStrongBase = c['border-strong'];
    var borderPct = Math.round(s.borderOpacity);
    var borderStrongPct = Math.min(100, Math.round(s.borderOpacity * 1.6));
    var shadowAlpha = (s.shadowStrength / 100) * (blended.light ? 0.34 : 0.9);
    var glowPct = s.glowStrength;
    var padMap = { compact: '18px', comfortable: '24px', spacious: '30px' };
    var gapMap = { compact: '14px', comfortable: '20px', spacious: '26px' };
    var lines = [];

    for (var i = 0; i < ALLOWED_KEYS.length; i++) {
      var key = ALLOWED_KEYS[i];
      if (c[key] && SAFE_HEX_RE.test(c[key])) {
        lines.push('--' + key + ': ' + c[key] + ';');
      }
    }

    lines.push('--panel-opacity: ' + s.panelOpacity + ';');
    lines.push('--topbar-opacity: ' + s.topbarOpacity + ';');
    lines.push('--panel-blur: ' + s.panelBlur + 'px;');
    lines.push('--panel-surface: ' + hexAlpha(c.panel, s.panelOpacity) + ';');
    lines.push('--panel-2-surface: ' + hexAlpha(c['panel-2'], Math.min(1, s.panelOpacity + 0.04)) + ';');
    lines.push('--panel-hover-surface: ' + hexAlpha(c['panel-hover'], Math.min(1, s.panelOpacity + 0.08)) + ';');
    lines.push('--topbar-surface: ' + hexAlpha(mixHex(c.bg, c.panel, 0.28), s.topbarOpacity) + ';');
    lines.push('--border: ' + hexAlpha(borderBase, borderPct / 100) + ';');
    lines.push('--border-strong: ' + hexAlpha(borderStrongBase, borderStrongPct / 100) + ';');
    lines.push('--radius: ' + s.radius + 'px;');
    lines.push('--radius-sm: ' + Math.max(0, Math.round(s.radius * 0.72)) + 'px;');
    lines.push('--radius-xs: ' + Math.max(0, Math.round(s.radius * 0.56)) + 'px;');
    lines.push('--glow-strength: ' + glowPct + '%;');
    lines.push('--shadow-sm: 0 2px 10px -4px rgba(0, 0, 0, ' + (shadowAlpha * 0.35).toFixed(3) + ');');
    lines.push('--shadow-md: 0 20px 48px -22px rgba(0, 0, 0, ' + shadowAlpha.toFixed(3) + ');');
    lines.push('--panel-pad: ' + (padMap[s.density] || '24px') + ';');
    lines.push('--section-gap: ' + (gapMap[s.density] || '20px') + ';');
    lines.push('--body-bg-image: ' + buildBgImage(c, s) + ';');
    lines.push('--body-bg-size: ' + (s.bgStyle === 'grid' ? 'auto, auto, 34px 34px, 34px 34px' : 'auto') + ';');

    return {
      cssText: ':root { ' + lines.join(' ') + ' }',
      blended: blended
    };
  }

  function applyCustomTheme(themeObj, persist) {
    if (!themeObj || typeof themeObj !== 'object') return null;
    var built = buildCssVarsText(themeObj);
    var styleEl = document.getElementById('customThemeStyle');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'customThemeStyle';
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = built.cssText;

    var root = document.documentElement;
    root.setAttribute('data-theme', built.blended.light ? 'light' : 'dark');
    root.setAttribute('data-bg-style', built.blended.style.bgStyle);
    root.setAttribute('data-density', built.blended.style.density);
    root.setAttribute('data-font-style', built.blended.style.fontStyle);
    if (built.blended.style.panelBlur === 0 || isLiteMode()) {
      root.setAttribute('data-no-blur', '1');
    } else {
      root.removeAttribute('data-no-blur');
    }

    if (persist !== false) {
      try {
        localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify({
          id: themeObj.id || 'preview',
          name: themeObj.name || 'Custom Theme',
          author: themeObj.author || 'User',
          colors: built.blended.colors,
          style: built.blended.style
        }));
      } catch (e) {}
    }
    notifyThemeChange();
    return built.blended;
  }

  function clearCustomTheme() {
    var st = document.getElementById('customThemeStyle');
    if (st) st.remove();
    var root = document.documentElement;
    root.removeAttribute('data-bg-style');
    root.removeAttribute('data-density');
    root.removeAttribute('data-font-style');
    applyPerfAttributes();
    try { localStorage.removeItem(CUSTOM_THEME_KEY); } catch (e) {}
    notifyThemeChange();
  }

  function resolveBaseTheme(choice) {
    if (choice === 'light' || choice === 'dark') return choice;
    try {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch (e) {
      return 'dark';
    }
  }

  function applyBaseTheme(choice, clearCustom) {
    var chosen = choice || 'system';
    try { localStorage.setItem(THEME_KEY, chosen); } catch (e) {}
    if (clearCustom) clearCustomTheme();
    if (!getActiveTheme()) {
      document.documentElement.setAttribute('data-theme', resolveBaseTheme(chosen));
      notifyThemeChange();
    }
  }

  function getActiveTheme() {
    try {
      var raw = localStorage.getItem(CUSTOM_THEME_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function boot() {
    try {
      var savedLang = localStorage.getItem('speedpl_lang');
      if (savedLang === 'en' || savedLang === 'fr' || savedLang === 'pl') {
        document.documentElement.lang = savedLang;
      }
      var theme = localStorage.getItem(THEME_KEY) || 'system';
      document.documentElement.setAttribute('data-theme', resolveBaseTheme(theme));
      applyPerfAttributes();
      var custom = getActiveTheme();
      if (custom && custom.colors) {
        applyCustomTheme(custom, false);
      }
    } catch (e) {}
  }

  global.SpeedPLThemeEngine = {
    THEME_KEY: THEME_KEY,
    CUSTOM_THEME_KEY: CUSTOM_THEME_KEY,
    PERF_MODE_KEY: PERF_MODE_KEY,
    BETA_FLAGS_KEY: BETA_FLAGS_KEY,
    BETA_PROFILE_KEY: BETA_PROFILE_KEY,
    ALLOWED_KEYS: ALLOWED_KEYS,
    BG_STYLES: BG_STYLES,
    DENSITIES: DENSITIES,
    FONT_STYLES: FONT_STYLES,
    DEFAULT_STYLE: DEFAULT_STYLE,
    STYLE_PRESETS: STYLE_PRESETS,
    BETA_STYLE_PRESETS: BETA_STYLE_PRESETS,
    DEFAULT_BETA_FLAGS: DEFAULT_BETA_FLAGS,
    safeHex: safeHex,
    hexAlpha: hexAlpha,
    mixHex: mixHex,
    shiftHueHex: shiftHueHex,
    sanitizeStyle: sanitizeStyle,
    blendPalette: blendPalette,
    buildBgImage: buildBgImage,
    applyCustomTheme: applyCustomTheme,
    clearCustomTheme: clearCustomTheme,
    applyBaseTheme: applyBaseTheme,
    getActiveTheme: getActiveTheme,
    detectConstrainedHardware: detectConstrainedHardware,
    getPerfMode: getPerfMode,
    setPerfMode: setPerfMode,
    isLiteMode: isLiteMode,
    applyPerfAttributes: applyPerfAttributes,
    getBetaFlags: getBetaFlags,
    setBetaFlag: setBetaFlag,
    isFeatureEnabled: isFeatureEnabled,
    getBetaProfile: getBetaProfile,
    setBetaProfile: setBetaProfile,
    boot: boot
  };

  boot();
})(window);
