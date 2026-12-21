const crypto = require('node:crypto');

const ALLOWED_PLATFORMS = [
  'desktop-chrome',
  'desktop-firefox',
  'desktop-safari',
  'mobile',
  'legacy-hw',
  'other'
];

const BETA_FEATURES = [
  {
    key: 'perf_lite',
    title: 'Low-End Hardware Mode (UI Lite)',
    description: 'Removes backdrop blur, SVG drop-shadows, fixed background repaints, and heavy transitions for smooth 60 FPS on older CPUs/GPUs.',
    stage: 'Beta',
    defaultEnabled: false
  },
  {
    key: 'live_peak_telemetry',
    title: 'Extended Live Peak Telemetry',
    description: 'Displays real-time peak download/upload speed and stability variance directly beneath the main speedometer while running tests.',
    stage: 'Early Access',
    defaultEnabled: true
  },
  {
    key: 'instant_tier_label',
    title: 'Instant Connection Tier Tag',
    description: 'Shows an instant connection classification (Gigabit Fiber, Fast Broadband, Standard, Basic) inside the gauge readout after each test.',
    stage: 'Early Access',
    defaultEnabled: true
  },
  {
    key: 'experimental_theme_presets',
    title: 'Experimental Theme Studio Presets',
    description: 'Unlocks additional beta presets inside Theme Studio: Obsidian OLED, Paper Ink, and Vapor Neon.',
    stage: 'Beta',
    defaultEnabled: true
  }
];

const ALLOWED_FEATURE_KEYS = new Set(BETA_FEATURES.map((f) => f.key));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function sanitizeText(value, maxLen) {
  return String(value || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function generateTesterCode() {
  return `SPL-BETA-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function createBetaStore({ dbEnabled, getDbType, getPgPool, getMysqlPool }) {
  const memoryTesters = [];
  const memoryFeedback = [];

  async function getPublicStatus() {
    let testerCount = memoryTesters.length;
    let feedbackCount = memoryFeedback.length;
    let recentFeedback = memoryFeedback.slice(-8).reverse().map((item) => ({
      id: item.id,
      testerName: item.testerName,
      featureKey: item.featureKey,
      rating: item.rating,
      note: item.note,
      createdAt: item.createdAt
    }));

    if (dbEnabled()) {
      try {
        if (getDbType() === 'pg') {
          const [tc, fc, rf] = await Promise.all([
            getPgPool().query('SELECT COUNT(*)::int AS count FROM beta_testers'),
            getPgPool().query('SELECT COUNT(*)::int AS count FROM beta_feedback'),
            getPgPool().query(
              'SELECT id, tester_name, feature_key, rating, note, created_at FROM beta_feedback ORDER BY created_at DESC LIMIT 8'
            )
          ]);
          testerCount = tc.rows[0]?.count ?? testerCount;
          feedbackCount = fc.rows[0]?.count ?? feedbackCount;
          recentFeedback = rf.rows.map((r) => ({
            id: r.id,
            testerName: r.tester_name,
            featureKey: r.feature_key,
            rating: r.rating,
            note: r.note,
            createdAt: r.created_at
          }));
        } else {
          const [[tc], [fc], [rf]] = await Promise.all([
            getMysqlPool().query('SELECT COUNT(*) AS count FROM beta_testers'),
            getMysqlPool().query('SELECT COUNT(*) AS count FROM beta_feedback'),
            getMysqlPool().query(
              'SELECT id, tester_name, feature_key, rating, note, created_at FROM beta_feedback ORDER BY created_at DESC LIMIT 8'
            )
          ]);
          testerCount = Number(tc[0]?.count ?? testerCount);
          feedbackCount = Number(fc[0]?.count ?? feedbackCount);
          recentFeedback = rf.map((r) => ({
            id: r.id,
            testerName: r.tester_name,
            featureKey: r.feature_key,
            rating: Number(r.rating),
            note: r.note,
            createdAt: r.created_at
          }));
        }
      } catch (err) {
        console.error('beta getPublicStatus failed:', err.message);
      }
    }

    return {
      testerCount,
      feedbackCount,
      features: BETA_FEATURES,
      recentFeedback
    };
  }

  async function joinProgram({ name, email, platform }) {
    const cleanName = sanitizeText(name, 48);
    if (!cleanName || cleanName.length < 2) {
      throw new Error('Please enter a display name (at least 2 characters).');
    }
    const cleanEmail = sanitizeText(email, 120).toLowerCase();
    if (!cleanEmail || !EMAIL_RE.test(cleanEmail)) {
      throw new Error('Please enter a valid email address.');
    }
    const cleanPlatform = ALLOWED_PLATFORMS.includes(String(platform || ''))
      ? String(platform)
      : 'other';

    const testerCode = generateTesterCode();
    const id = `beta_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const joinedAt = new Date().toISOString();

    if (dbEnabled()) {
      try {
        if (getDbType() === 'pg') {
          const existing = await getPgPool().query(
            'SELECT id, name, tester_code, platform, joined_at FROM beta_testers WHERE email = $1 LIMIT 1',
            [cleanEmail]
          );
          if (existing.rows[0]) {
            const r = existing.rows[0];
            return {
              id: r.id,
              name: r.name,
              testerCode: r.tester_code,
              platform: r.platform,
              joinedAt: r.joined_at,
              alreadyEnrolled: true
            };
          }
          await getPgPool().query(
            'INSERT INTO beta_testers (id, name, email, tester_code, platform) VALUES ($1, $2, $3, $4, $5)',
            [id, cleanName, cleanEmail, testerCode, cleanPlatform]
          );
        } else {
          const [existing] = await getMysqlPool().query(
            'SELECT id, name, tester_code, platform, joined_at FROM beta_testers WHERE email = ? LIMIT 1',
            [cleanEmail]
          );
          if (existing[0]) {
            const r = existing[0];
            return {
              id: r.id,
              name: r.name,
              testerCode: r.tester_code,
              platform: r.platform,
              joinedAt: r.joined_at,
              alreadyEnrolled: true
            };
          }
          await getMysqlPool().query(
            'INSERT INTO beta_testers (id, name, email, tester_code, platform) VALUES (?, ?, ?, ?, ?)',
            [id, cleanName, cleanEmail, testerCode, cleanPlatform]
          );
        }
        return { id, name: cleanName, testerCode, platform: cleanPlatform, joinedAt, alreadyEnrolled: false };
      } catch (err) {
        console.error('beta joinProgram DB failed:', err.message);
      }
    }

    const existingMem = memoryTesters.find((t) => t.email === cleanEmail);
    if (existingMem) {
      return {
        id: existingMem.id,
        name: existingMem.name,
        testerCode: existingMem.testerCode,
        platform: existingMem.platform,
        joinedAt: existingMem.joinedAt,
        alreadyEnrolled: true
      };
    }

    const record = { id, name: cleanName, email: cleanEmail, testerCode, platform: cleanPlatform, joinedAt };
    memoryTesters.push(record);
    return { id, name: cleanName, testerCode, platform: cleanPlatform, joinedAt, alreadyEnrolled: false };
  }

  async function submitFeedback({ testerName, featureKey, rating, note }) {
    const cleanName = sanitizeText(testerName || 'Beta Tester', 48) || 'Beta Tester';
    const cleanFeature = ALLOWED_FEATURE_KEYS.has(String(featureKey || ''))
      ? String(featureKey)
      : 'general';
    const cleanRating = Math.max(1, Math.min(5, Math.round(Number(rating) || 5)));
    const cleanNote = sanitizeText(note, 400);
    if (!cleanNote || cleanNote.length < 4) {
      throw new Error('Please write a short feedback note (at least 4 characters).');
    }

    const id = `bf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const createdAt = new Date().toISOString();

    if (dbEnabled()) {
      try {
        if (getDbType() === 'pg') {
          await getPgPool().query(
            'INSERT INTO beta_feedback (id, tester_name, feature_key, rating, note) VALUES ($1, $2, $3, $4, $5)',
            [id, cleanName, cleanFeature, cleanRating, cleanNote]
          );
        } else {
          await getMysqlPool().query(
            'INSERT INTO beta_feedback (id, tester_name, feature_key, rating, note) VALUES (?, ?, ?, ?, ?)',
            [id, cleanName, cleanFeature, cleanRating, cleanNote]
          );
        }
        return { id, testerName: cleanName, featureKey: cleanFeature, rating: cleanRating, note: cleanNote, createdAt };
      } catch (err) {
        console.error('beta submitFeedback DB failed:', err.message);
      }
    }

    const entry = { id, testerName: cleanName, featureKey: cleanFeature, rating: cleanRating, note: cleanNote, createdAt };
    memoryFeedback.push(entry);
    return entry;
  }

  const FEEDBACK_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

  async function deleteFeedback(id) {
    const cleanId = sanitizeText(id, 64);
    if (!cleanId || !FEEDBACK_ID_RE.test(cleanId)) {
      throw new Error('Invalid review ID.');
    }

    let deleted = false;

    if (dbEnabled()) {
      try {
        if (getDbType() === 'pg') {
          const res = await getPgPool().query(
            'DELETE FROM beta_feedback WHERE id = $1 RETURNING id',
            [cleanId]
          );
          deleted = Boolean(res.rows[0]);
        } else {
          const [res] = await getMysqlPool().query(
            'DELETE FROM beta_feedback WHERE id = ?',
            [cleanId]
          );
          deleted = Number(res?.affectedRows || 0) > 0;
        }
      } catch (err) {
        console.error('beta deleteFeedback DB failed:', err.message);
      }
    }

    const memIdx = memoryFeedback.findIndex((item) => item.id === cleanId);
    if (memIdx !== -1) {
      memoryFeedback.splice(memIdx, 1);
      deleted = true;
    }

    return { deleted, id: cleanId };
  }

  return {
    BETA_FEATURES,
    ALLOWED_PLATFORMS,
    getPublicStatus,
    joinProgram,
    submitFeedback,
    deleteFeedback
  };
}

module.exports = {
  BETA_FEATURES,
  ALLOWED_PLATFORMS,
  createBetaStore
};
