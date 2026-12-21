const crypto = require('node:crypto');

const ADMIN_HASH_KEY = 'beta_admin_password_hash';
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const RESET_TTL_MS = 10 * 60 * 1000;
const MAX_RESET_ATTEMPTS = 5;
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
  envPassword = () => process.env.ADMIN_PASSWORD || '',
  envResetKey = () => process.env.ADMIN_RESET_KEY || ''
} = {}) {
  let claimedHash = null;
  let activeReset = null; // { digest: Buffer, expiresAt: number, attempts: number }
  const sessions = new Map(); // token -> expiresAt

  function getEnvPassword() {
    return String(envPassword() || '').trim();
  }

  function getEnvResetKey() {
    return String(envResetKey() || '').trim();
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

  async function upsertSetting(key, value) {
    if (!dbEnabled()) return;
    if (getDbType() === 'pg') {
      await getPgPool().query(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [key, value]
      );
    } else {
      await getMysqlPool().query(
        `INSERT INTO app_settings (setting_key, setting_value)
         VALUES (?, ?)
         ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = CURRENT_TIMESTAMP`,
        [key, value]
      );
    }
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

  function validatePasswordLength(password) {
    const cleanPw = String(password || '');
    if (cleanPw.length < MIN_PASSWORD_LEN || cleanPw.length > MAX_PASSWORD_LEN) {
      const err = new Error(`Password must be between ${MIN_PASSWORD_LEN} and ${MAX_PASSWORD_LEN} characters.`);
      err.status = 400;
      throw err;
    }
    return cleanPw;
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

    const cleanPw = validatePasswordLength(password);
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

  async function changePassword(token, newPassword) {
    if (!isTokenValid(token)) {
      const err = new Error('Admin sign-in is required to reset the password.');
      err.status = 401;
      throw err;
    }
    if (isEnvConfigured()) {
      const err = new Error('Admin password is managed by ADMIN_PASSWORD in server secrets.');
      err.status = 409;
      throw err;
    }
    const cleanPw = validatePasswordLength(newPassword);
    const hash = hashPassword(cleanPw);
    await upsertSetting(ADMIN_HASH_KEY, hash);
    claimedHash = hash;
    sessions.clear();
    return issueSession();
  }

  function createResetToken() {
    if (isEnvConfigured()) {
      return { ok: false, reason: 'env_managed' };
    }
    const code = crypto.randomBytes(16).toString('base64url');
    activeReset = {
      digest: sha256Buf(code),
      expiresAt: Date.now() + RESET_TTL_MS,
      attempts: 0
    };
    return { ok: true, code, expiresInMinutes: Math.round(RESET_TTL_MS / 60000) };
  }

  async function resetPasswordWithCode(code, newPassword) {
    if (isEnvConfigured()) {
      const err = new Error('Admin password is managed by ADMIN_PASSWORD in server secrets.');
      err.status = 409;
      throw err;
    }

    const supplied = String(code || '').trim();
    if (!supplied) {
      const err = new Error('A valid reset code is required.');
      err.status = 401;
      throw err;
    }

    const suppliedDigest = sha256Buf(supplied);
    const recoveryKey = getEnvResetKey();
    let authorized = false;

    if (recoveryKey && crypto.timingSafeEqual(suppliedDigest, sha256Buf(recoveryKey))) {
      authorized = true;
    } else if (activeReset) {
      if (activeReset.expiresAt <= Date.now()) {
        activeReset = null;
      } else if (crypto.timingSafeEqual(suppliedDigest, activeReset.digest)) {
        authorized = true;
      } else {
        activeReset.attempts += 1;
        if (activeReset.attempts >= MAX_RESET_ATTEMPTS) {
          activeReset = null;
        }
      }
    }

    if (!authorized) {
      const err = new Error('Invalid or expired reset code.');
      err.status = 401;
      throw err;
    }

    const cleanPw = validatePasswordLength(newPassword);
    const hash = hashPassword(cleanPw);
    await upsertSetting(ADMIN_HASH_KEY, hash);
    claimedHash = hash;
    activeReset = null;
    sessions.clear();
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
    changePassword,
    createResetToken,
    resetPasswordWithCode,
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
