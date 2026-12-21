const crypto = require('node:crypto');

const ADMIN_HASH_KEY = 'beta_admin_password_hash';
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MIN_PASSWORD_LEN = 8;
const MAX_PASSWORD_LEN = 128;

function sha256Buf(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPasswordHash(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  try {
    const expected = Buffer.from(hexHash, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length);
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch (err) {
    return false;
  }
}

function extractBearerToken(req) {
  const header = String(req?.headers?.authorization || '');
  if (!header.toLowerCase().startsWith('bearer ')) return '';
  return header.slice(7).trim();
}

function createBetaAdmin({
  dbEnabled = () => false,
  getDbType = () => null,
  getPgPool = () => null,
  getMysqlPool = () => null,
  envPassword = () => process.env.ADMIN_PASSWORD || ''
} = {}) {
  let claimedHash = null;
  const sessions = new Map(); // token -> expiresAt

  function getEnvPassword() {
    return String(envPassword() || '').trim();
  }

  function pruneSessions() {
    const now = Date.now();
    for (const [token, expiresAt] of sessions.entries()) {
      if (expiresAt <= now) sessions.delete(token);
    }
  }

  async function readSetting(key) {
    if (!dbEnabled()) return null;
    try {
      if (getDbType() === 'pg') {
        const res = await getPgPool().query(
          'SELECT value FROM app_settings WHERE key = $1 LIMIT 1',
          [key]
        );
        return res.rows[0]?.value || null;
      }
      const [rows] = await getMysqlPool().query(
        'SELECT setting_value FROM app_settings WHERE setting_key = ? LIMIT 1',
        [key]
      );
      return rows[0]?.setting_value || null;
    } catch (err) {
      console.error('Admin setting read failed:', err.message);
      return null;
    }
  }

  async function writeSettingIfAbsent(key, value) {
    if (!dbEnabled()) return true;
    if (getDbType() === 'pg') {
      const res = await getPgPool().query(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO NOTHING
         RETURNING key`,
        [key, value]
      );
      return Boolean(res.rows[0]);
    }
    const [res] = await getMysqlPool().query(
      `INSERT IGNORE INTO app_settings (setting_key, setting_value)
       VALUES (?, ?)`,
      [key, value]
    );
    return Number(res?.affectedRows || 0) > 0;
  }

  async function hydrate() {
    const saved = await readSetting(ADMIN_HASH_KEY);
    if (saved && saved.startsWith('scrypt:')) {
      claimedHash = saved;
    }
  }

  function isEnvConfigured() {
    return Boolean(getEnvPassword());
  }

  function isConfigured() {
    return isEnvConfigured() || Boolean(claimedHash);
  }

  function isTokenValid(token) {
    if (!token) return false;
    pruneSessions();
    const expiresAt = sessions.get(token);
    return Boolean(expiresAt && expiresAt > Date.now());
  }

  function verifyRequest(req) {
    return isTokenValid(extractBearerToken(req));
  }

  function issueSession() {
    pruneSessions();
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + SESSION_TTL_MS;
    sessions.set(token, expiresAt);
    return { token, expiresAt };
  }

  function getStatus(token = '') {
    return {
      configured: isConfigured(),
      envConfigured: isEnvConfigured(),
      authenticated: isTokenValid(token)
    };
  }

  function verifyPassword(password) {
    const envPw = getEnvPassword();
    if (envPw) {
      return crypto.timingSafeEqual(sha256Buf(password), sha256Buf(envPw));
    }
    if (claimedHash) {
      return verifyPasswordHash(password, claimedHash);
    }
    return false;
  }

  async function setupInitialPassword(password) {
    if (isEnvConfigured()) {
      const err = new Error('Admin password is already managed by server configuration.');
      err.status = 409;
      throw err;
    }
    if (!claimedHash && dbEnabled()) {
      await hydrate();
    }
    if (claimedHash) {
      const err = new Error('Admin password has already been claimed.');
      err.status = 409;
      throw err;
    }

    const cleanPw = String(password || '');
    if (cleanPw.length < MIN_PASSWORD_LEN || cleanPw.length > MAX_PASSWORD_LEN) {
      const err = new Error(`Password must be between ${MIN_PASSWORD_LEN} and ${MAX_PASSWORD_LEN} characters.`);
      err.status = 400;
      throw err;
    }

    const hash = hashPassword(cleanPw);
    if (dbEnabled()) {
      const inserted = await writeSettingIfAbsent(ADMIN_HASH_KEY, hash);
      if (!inserted) {
        await hydrate();
        const err = new Error('Admin password has already been claimed.');
        err.status = 409;
        throw err;
      }
    }
    claimedHash = hash;
    return issueSession();
  }

  async function login(password) {
    if (!isEnvConfigured() && !claimedHash && dbEnabled()) {
      await hydrate();
    }
    if (!isConfigured()) {
      const err = new Error('Admin password has not been set up yet.');
      err.status = 409;
      throw err;
    }
    if (!verifyPassword(String(password || ''))) {
      const err = new Error('Incorrect admin password.');
      err.status = 401;
      throw err;
    }
    return issueSession();
  }

  function logout(token) {
    if (token) sessions.delete(token);
  }

  return {
    hydrate,
    getStatus,
    setupInitialPassword,
    login,
    logout,
    verifyRequest,
    extractBearerToken
  };
}

module.exports = {
  hashPassword,
  verifyPasswordHash,
  extractBearerToken,
  createBetaAdmin
};
