const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Minimal .env loader (no extra dependency).
function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
loadEnv();

const express = require('express');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const Groq = require('groq-sdk');
const {
  resolveGroqBaseUrl,
  parseAnalyzePayload,
  formatGroqError,
  analyzeWithGroq
} = require('./lib/groq');
const { createThemeStore } = require('./lib/themes');
const { createBetaStore } = require('./lib/beta');
const { createBetaAdmin } = require('./lib/beta-admin');
const { createDiscordFeedbackBot } = require('./lib/discord-bot');
const { createMcpOAuth } = require('./lib/mcp-oauth');
const { createMcpRouter } = require('./lib/mcp');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

// ---- Database (optional): PostgreSQL or MySQL/TiDB when mysql2 is installed ----
let dbType = null; // 'pg' | 'mysql'
let pgPool = null;
let mysqlPool = null;
let dbReady = false;
let discordBot = null;
let betaAdmin = null;

const rawDbUrl = process.env.DATABASE_URL || '';
const explicitPg = /^postgres(ql)?:\/\//i.test(rawDbUrl);
const explicitMysql = /^mysql2?:\/\//i.test(rawDbUrl) || /^tidb:\/\//i.test(rawDbUrl);
const looksLikeTiDB = /tidb|:4000\b/i.test(rawDbUrl);
const useDbParts = !!process.env.DB_HOST;

let pgUrl = null;
let mysqlUrl = process.env.MYSQL_URL || process.env.TIDB_DATABASE_URL || null;

if (rawDbUrl) {
  if (explicitPg) {
    pgUrl = rawDbUrl;
  } else if (explicitMysql || looksLikeTiDB) {
    mysqlUrl = mysqlUrl || rawDbUrl.replace(/^tidb:\/\//i, 'mysql://');
  } else if (!mysqlUrl && !explicitPg) {
    // Ambiguous URL: prefer MySQL/TiDB when mysql2 is available, otherwise PostgreSQL.
    try {
      require.resolve('mysql2/promise');
      mysqlUrl = rawDbUrl;
    } catch (e) {
      pgUrl = rawDbUrl;
    }
  } else {
    pgUrl = rawDbUrl;
  }
}

// Normalize TiDB scheme.
if (mysqlUrl) mysqlUrl = mysqlUrl.replace(/^tidb:\/\//i, 'mysql://');

if (useDbParts) {
  pgUrl = null;
  mysqlUrl = null;
}

if (pgUrl) {
  try {
    dbType = 'pg';
    pgPool = new Pool({
      connectionString: pgUrl,
      ssl: pgUrl.includes('localhost') ? false : { rejectUnauthorized: false }
    });
    pgPool.on('error', (err) => {
      console.error('Database pool error:', err.message);
    });
    pgPool.query(`
      CREATE TABLE IF NOT EXISTS speed_tests (
        id SERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        server_id TEXT NOT NULL,
        download_mbps DOUBLE PRECISION,
        upload_mbps DOUBLE PRECISION,
        ping_ms DOUBLE PRECISION,
        jitter_ms DOUBLE PRECISION,
        loaded_latency_ms DOUBLE PRECISION,
        download_bytes BIGINT,
        upload_bytes BIGINT
      )
    `).then(() => pgPool.query(`
      CREATE TABLE IF NOT EXISTS themes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        author TEXT,
        colors JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)).then(() => pgPool.query(`
      CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id TEXT PRIMARY KEY,
        client_data JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)).then(() => pgPool.query(`
      CREATE TABLE IF NOT EXISTS beta_testers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        tester_code TEXT NOT NULL,
        platform TEXT NOT NULL,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)).then(() => pgPool.query(`
      CREATE TABLE IF NOT EXISTS beta_feedback (
        id TEXT PRIMARY KEY,
        tester_name TEXT NOT NULL,
        feature_key TEXT NOT NULL,
        rating INT NOT NULL,
        note TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)).then(() => pgPool.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)).then(() => {
      dbReady = true;
      return Promise.all([
        discordBot?.hydrateConfig(),
        betaAdmin?.hydrate()
      ]);
    }).catch((err) => { console.error('Database init failed:', err.message); });
  } catch (err) {
    console.error('Database config failed:', err.message);
    pgPool = null;
    dbType = null;
  }
} else if (mysqlUrl || useDbParts) {
  let mysql;
  try {
    mysql = require('mysql2/promise');
  } catch (err) {
    console.error('mysql2 is not installed; TiDB/MySQL history disabled:', err.message);
  }
  if (mysql) {
    try {
      dbType = 'mysql';
      let mysqlPoolOptions;
      if (useDbParts) {
        mysqlPoolOptions = {
          host: process.env.DB_HOST,
          port: Number(process.env.DB_PORT || 4000),
          user: process.env.DB_USERNAME,
          password: process.env.DB_PASSWORD,
          database: process.env.DB_DATABASE,
          ssl: { rejectUnauthorized: false },
          waitForConnections: true,
          connectionLimit: 10
        };
      } else {
        mysqlPoolOptions = looksLikeTiDB
          ? { uri: mysqlUrl, ssl: { rejectUnauthorized: false } }
          : mysqlUrl;
      }
      mysqlPool = mysql.createPool(mysqlPoolOptions);
      mysqlPool.query(`
        CREATE TABLE IF NOT EXISTS speed_tests (
          id INT AUTO_INCREMENT PRIMARY KEY,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          server_id VARCHAR(64) NOT NULL,
          download_mbps DOUBLE NULL,
          upload_mbps DOUBLE NULL,
          ping_ms DOUBLE NULL,
          jitter_ms DOUBLE NULL,
          loaded_latency_ms DOUBLE NULL,
          download_bytes BIGINT NULL,
          upload_bytes BIGINT NULL
        )
       `).then(() => mysqlPool.query(`CREATE TABLE IF NOT EXISTS themes (id VARCHAR(128) PRIMARY KEY, name VARCHAR(128) NOT NULL, author VARCHAR(64), colors JSON, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`))
        .then(() => mysqlPool.query(`CREATE TABLE IF NOT EXISTS oauth_clients (client_id VARCHAR(255) PRIMARY KEY, client_data JSON NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`))
        .then(() => mysqlPool.query(`CREATE TABLE IF NOT EXISTS beta_testers (id VARCHAR(64) PRIMARY KEY, name VARCHAR(64) NOT NULL, email VARCHAR(128) NOT NULL UNIQUE, tester_code VARCHAR(32) NOT NULL, platform VARCHAR(32) NOT NULL, joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`))
        .then(() => mysqlPool.query(`CREATE TABLE IF NOT EXISTS beta_feedback (id VARCHAR(64) PRIMARY KEY, tester_name VARCHAR(64) NOT NULL, feature_key VARCHAR(64) NOT NULL, rating INT NOT NULL, note VARCHAR(420) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`))
        .then(() => mysqlPool.query(`CREATE TABLE IF NOT EXISTS app_settings (setting_key VARCHAR(64) PRIMARY KEY, setting_value VARCHAR(255) NOT NULL, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`))
        .then(() => {
          dbReady = true;
          return Promise.all([
            discordBot?.hydrateConfig(),
            betaAdmin?.hydrate()
          ]);
        })
        .catch((err) => { console.error('Database init failed:', err.message); });
    } catch (err) {
      console.error('Database config failed:', err.message);
      mysqlPool = null;
      dbType = null;
    }
  }
}

function dbEnabled() {
  return dbReady && ((dbType === 'pg' && pgPool) || (dbType === 'mysql' && mysqlPool));
}

// ---- Polish city nodes (disabled until configured) ----
const DEFAULT_CITIES = ['Warszawa', 'Kraków', 'Gdańsk', 'Wrocław', 'Poznań']
  .map((name) => {
    const id = name.toLowerCase()
      .replace(/ą/g, 'a').replace(/ć/g, 'c').replace(/ę/g, 'e')
      .replace(/ł/g, 'l').replace(/ń/g, 'n').replace(/ó/g, 'o')
      .replace(/ś/g, 's').replace(/ź/g, 'z').replace(/ż/g, 'z');
    return { id, name, url: null, configured: false };
  });

let configuredServers = [];
try {
  if (process.env.SPEEDPL_SERVERS) {
    const parsed = JSON.parse(process.env.SPEEDPL_SERVERS);
    if (Array.isArray(parsed)) configuredServers = parsed;
  }
} catch (err) {
  console.error('Invalid SPEEDPL_SERVERS JSON:', err.message);
}

const DEFAULT_SERVER_LOCATION = process.env.SERVER_LOCATION || process.env.RENDER_REGION || '';
const DEFAULT_SERVER_PROVIDER = process.env.SERVER_PROVIDER || (process.env.RENDER ? 'Render' : '');
const DEFAULT_SERVER_NAME = process.env.SERVER_NAME || (DEFAULT_SERVER_LOCATION ? `Węzeł (${DEFAULT_SERVER_LOCATION})` : 'Węzeł główny');

function buildServerInfo(req) {
  const host = process.env.PUBLIC_HOST || (req && typeof req.get === 'function' ? req.get('host') : '') || 'localhost';
  const protocol = req && req.protocol ? String(req.protocol).toUpperCase() : 'HTTP';
  const cpuCount = os.cpus().length || 1;
  return {
    name: DEFAULT_SERVER_NAME,
    host,
    protocol,
    location: DEFAULT_SERVER_LOCATION || null,
    provider: DEFAULT_SERVER_PROVIDER || null,
    cpuCount,
    nodeVersion: process.version,
    randomPoolMb: 4
  };
}

const servers = [
  {
    id: 'current',
    name: DEFAULT_SERVER_NAME,
    location: DEFAULT_SERVER_LOCATION || null,
    provider: DEFAULT_SERVER_PROVIDER || null,
    specs: `${os.cpus().length || 1} vCPU · 4 MB CSPRNG`,
    url: null,
    configured: true
  }
];
for (const city of DEFAULT_CITIES) {
  const override = configuredServers.find((s) => s && s.id === city.id);
  servers.push(override
    ? {
        ...city,
        ...override,
        location: override.location || city.name,
        specs: override.specs || null,
        configured: !!override.url
      }
    : city);
}
// Add any extra configured servers not in default list.
for (const s of configuredServers) {
  if (s && s.id && !servers.some((x) => x.id === s.id)) {
    servers.push({
      id: s.id,
      name: s.name || s.id,
      location: s.location || null,
      specs: s.specs || null,
      url: s.url || null,
      configured: !!s.url
    });
  }
}

function serverBase(serverId) {
  const server = servers.find((s) => s.id === serverId) || servers[0];
  if (!server || !server.url) return '';
  return String(server.url).replace(/\/+$/, '');
}

// ---- Middleware ----
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/chart.js', express.static(path.join(__dirname, 'node_modules', 'chart.js', 'dist')));
app.get('/vendor/diagnostics.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'lib', 'diagnostics.js'));
});
app.get('/vendor/i18n.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'lib', 'i18n.js'));
});

// Permissive CORS for speed endpoints so configured remote nodes can be tested.
// Skip wildcard CORS for authenticated moderation routes.
app.use('/api', (req, res, next) => {
  const isModerationRoute =
    req.path.startsWith('/beta/admin') ||
    (req.path.startsWith('/beta/feedback/') && req.method === 'DELETE');
  if (isModerationRoute) return next();
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

app.set('trust proxy', 1);

const pingLimiter = rateLimit({ windowMs: 60 * 1000, max: 1200, message: { error: 'Too many ping requests.' } });
const downloadLimiter = rateLimit({ windowMs: 60 * 1000, max: 600, message: { error: 'Too many download tests.' } });
const uploadLimiter = rateLimit({ windowMs: 60 * 1000, max: 600, message: { error: 'Too many upload tests.' } });
const analyzeLimiter = rateLimit({ windowMs: 60 * 1000, max: 20, message: { error: 'Too many AI analysis requests.' } });
const historyReadLimiter = rateLimit({ windowMs: 60 * 1000, max: 90, message: { error: 'Too many history requests.' } });
const historyWriteLimiter = rateLimit({ windowMs: 60 * 1000, max: 45, message: { error: 'Too many history writes.' } });
const betaJoinLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 20, message: { error: 'Too many beta enrollment requests.' } });
const betaFeedbackLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 30, message: { error: 'Too many beta feedback submissions.' } });
const betaAdminLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, message: { error: 'Too many admin requests.' } });
const betaResetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: { error: 'Too many password reset attempts.' } });

function isGroqConfigured() {
  const apiKey = process.env.GROQ_API_KEY;
  return Boolean(apiKey && apiKey !== '<your_api_key_here>');
}

// ---- Routes ----
app.get('/', (req, res) => {
  res.render('index', {
    servers,
    serverInfo: buildServerInfo(req),
    groqConfigured: isGroqConfigured(),
    dbConfigured: dbEnabled()
  });
});

app.get('/history', (req, res) => {
  res.render('history', { dbConfigured: dbEnabled() });
});

app.get('/theme-store', (req, res) => {
  res.render('theme-store', { dbConfigured: dbEnabled(), groqConfigured: isGroqConfigured() });
});

app.get('/beta', (req, res) => {
  res.render('beta', { dbConfigured: dbEnabled(), groqConfigured: isGroqConfigured() });
});

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    db: dbEnabled(),
    dbType: dbEnabled() ? dbType : null,
    groqConfigured: isGroqConfigured(),
    serverName: servers[0]?.name || 'Węzeł główny'
  });
});

app.get('/api/server-info', (req, res) => {
  res.json(buildServerInfo(req));
});

app.get('/api/servers', (req, res) => {
  const info = buildServerInfo(req);
  const enriched = servers.map((s, idx) =>
    idx === 0 ? { ...s, host: info.host, protocol: info.protocol } : s
  );
  res.json({ servers: enriched, serverInfo: info });
});

app.get('/api/ping', pingLimiter, (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json({ now: Date.now() });
});

// Pre-generated cryptographically random pool so high-speed multi-stream downloads
// are not CPU-bound by per-chunk randomBytes calls while remaining uncompressible.
const RANDOM_POOL_SIZE = 4 * 1024 * 1024;
const RANDOM_POOL = crypto.randomBytes(RANDOM_POOL_SIZE);

// Download: streams cryptographically random bytes.
app.get('/api/download', downloadLimiter, async (req, res) => {
  const requested = Number(req.query.bytes);
  const bytes = Math.min(Math.max(Number.isFinite(requested) ? requested : 16 * 1024 * 1024, 512 * 1024), 128 * 1024 * 1024);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Content-Length', String(bytes));
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const chunkSize = 64 * 1024;
  let offset = crypto.randomInt(0, RANDOM_POOL_SIZE);
  let remaining = bytes;
  let aborted = false;
  req.on('close', () => { aborted = true; });
  res.on('close', () => { aborted = true; });

  try {
    while (remaining > 0 && !aborted && !res.writableEnded) {
      const size = Math.min(chunkSize, remaining, RANDOM_POOL_SIZE - offset);
      const chunk = RANDOM_POOL.subarray(offset, offset + size);
      const ok = res.write(chunk);
      remaining -= size;
      offset = (offset + size) % RANDOM_POOL_SIZE;
      if (!ok && !aborted) {
        await new Promise((resolve) => {
          const done = () => {
            res.off('drain', done);
            res.off('close', done);
            req.off('close', done);
            resolve();
          };
          res.once('drain', done);
          res.once('close', done);
          req.once('close', done);
        });
      }
    }
    if (!aborted && !res.writableEnded) res.end();
  } catch (err) {
    if (!res.headersSent) res.status(500).end();
    else if (!res.writableEnded) res.end();
  }
});

// Upload: discards body and reports received byte count.
app.post('/api/upload', uploadLimiter, (req, res) => {
  let received = 0;
  let aborted = false;
  req.on('aborted', () => { aborted = true; });
  res.on('close', () => { aborted = true; });
  req.on('data', (chunk) => {
    if (aborted) return;
    received += chunk.length;
    if (received > 128 * 1024 * 1024) {
      aborted = true;
      req.destroy();
    }
  });
  req.on('end', () => {
    if (aborted || res.headersSent || res.writableEnded) return;
    res.json({ received });
  });
  req.on('error', (err) => {
    if (!aborted && !res.headersSent && !res.writableEnded) {
      res.status(400).json({ error: err.message });
    }
  });
});

// AI analysis (backend only).
app.post('/api/analyze', analyzeLimiter, async (req, res) => {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey || apiKey === '<your_api_key_here>') {
    return res.status(503).json({ error: 'GROQ_API_KEY nie jest skonfigurowany.' });
  }

  const parsed = parseAnalyzePayload(req.body);
  if (parsed.error) {
    return res.status(400).json({ error: parsed.error });
  }

  const model = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';
  const fallbackModel = process.env.GROQ_FALLBACK_MODEL || 'qwen/qwen3.8-27b';
  const baseUrl = resolveGroqBaseUrl(process.env.GROQ_API_URL);

  const groq = new Groq({ apiKey, baseURL: baseUrl, timeout: 20000, maxRetries: 1 });

  try {
    const result = await analyzeWithGroq({
      groqClient: groq,
      data: parsed.data,
      model,
      fallbackModel
    });
    res.json(result);
  } catch (err) {
    const mapped = formatGroqError(err);
    res.status(mapped.httpStatus).json({ error: mapped.error });
  }
});

// History (optional).
app.get('/api/history', historyReadLimiter, async (req, res) => {
  if (!dbEnabled()) return res.json({ enabled: false, items: [] });
  try {
    const sql = 'SELECT id, created_at, server_id, download_mbps, upload_mbps, ping_ms, jitter_ms, loaded_latency_ms FROM speed_tests ORDER BY created_at DESC LIMIT 50';
    const rows = dbType === 'pg'
      ? (await pgPool.query(sql)).rows
      : (await mysqlPool.query(sql))[0];
    res.json({ enabled: true, items: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/history', historyWriteLimiter, async (req, res) => {
  if (!dbEnabled()) return res.status(503).json({ error: 'Database not configured.' });
  const b = req.body || {};
  const serverId = String(b.serverId || 'current').slice(0, 64);
  const values = [
    serverId,
    finiteOrNull(b.download), finiteOrNull(b.upload), finiteOrNull(b.ping),
    finiteOrNull(b.jitter), finiteOrNull(b.loadedLatency),
    finiteOrNull(b.downloadBytes, true), finiteOrNull(b.uploadBytes, true)
  ];
  try {
    if (dbType === 'pg') {
      const result = await pgPool.query(
        `INSERT INTO speed_tests (server_id, download_mbps, upload_mbps, ping_ms, jitter_ms, loaded_latency_ms, download_bytes, upload_bytes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, created_at`,
        values
      );
      res.json({ ok: true, id: result.rows[0].id, createdAt: result.rows[0].created_at });
    } else {
      const [result] = await mysqlPool.query(
        `INSERT INTO speed_tests (server_id, download_mbps, upload_mbps, ping_ms, jitter_ms, loaded_latency_ms, download_bytes, upload_bytes)
         VALUES (?,?,?,?,?,?,?,?)`,
        values
      );
      res.json({ ok: true, id: result.insertId, createdAt: new Date().toISOString() });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/history', historyWriteLimiter, async (req, res) => {
  if (!dbEnabled()) return res.status(503).json({ error: 'Database not configured.' });
  try {
    await (dbType === 'pg'
      ? pgPool.query('DELETE FROM speed_tests')
      : mysqlPool.query('DELETE FROM speed_tests'));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---- Theme store (DB-backed when available, otherwise in-memory) ----
const themeStore = createThemeStore({
  dbEnabled,
  getDbType: () => dbType,
  getPgPool: () => pgPool,
  getMysqlPool: () => mysqlPool
});

const betaStore = createBetaStore({
  dbEnabled,
  getDbType: () => dbType,
  getPgPool: () => pgPool,
  getMysqlPool: () => mysqlPool
});

betaAdmin = createBetaAdmin({
  dbEnabled,
  getDbType: () => dbType,
  getPgPool: () => pgPool,
  getMysqlPool: () => mysqlPool
});

discordBot = createDiscordFeedbackBot({
  dbEnabled,
  getDbType: () => dbType,
  getPgPool: () => pgPool,
  getMysqlPool: () => mysqlPool,
  onRemoveReview: (id) => betaStore.deleteFeedback(id),
  onRequestPasswordReset: () => betaAdmin.createResetToken()
});

const mcpOAuth = createMcpOAuth({
  dbEnabled,
  getDbType: () => dbType,
  getPgPool: () => pgPool,
  getMysqlPool: () => mysqlPool
});

app.use(mcpOAuth.createOAuthRouter());
app.use(createMcpRouter({ themeStore, oauth: mcpOAuth }));

app.get('/api/beta/status', async (req, res) => {
  const status = await betaStore.getPublicStatus();
  res.json(status);
});

app.post('/api/beta/join', betaJoinLimiter, async (req, res) => {
  const b = req.body || {};
  try {
    const tester = await betaStore.joinProgram({
      name: b.name,
      email: b.email,
      platform: b.platform
    });
    res.status(tester.alreadyEnrolled ? 200 : 201).json({ tester });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/beta/feedback', betaFeedbackLimiter, async (req, res) => {
  const b = req.body || {};
  try {
    const feedback = await betaStore.submitFeedback({
      testerName: b.testerName,
      featureKey: b.featureKey,
      rating: b.rating,
      note: b.note
    });
    // Relay to Discord without blocking or failing the beta feedback response.
    discordBot.sendFeedback(feedback).catch((err) => {
      console.error('Discord feedback relay error:', err.message);
    });
    res.status(201).json({ feedback });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/beta/admin/status', betaAdminLimiter, (req, res) => {
  const token = betaAdmin.extractBearerToken(req);
  res.json(betaAdmin.getStatus(token));
});

app.post('/api/beta/admin/setup', betaAdminLimiter, async (req, res) => {
  try {
    const session = await betaAdmin.setupInitialPassword(req.body?.password);
    res.status(201).json(session);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.post('/api/beta/admin/login', betaAdminLimiter, async (req, res) => {
  try {
    const session = await betaAdmin.login(req.body?.password);
    res.json(session);
  } catch (err) {
    res.status(err.status || 401).json({ error: err.message });
  }
});

app.post('/api/beta/admin/logout', betaAdminLimiter, (req, res) => {
  betaAdmin.logout(betaAdmin.extractBearerToken(req));
  res.json({ ok: true });
});

app.post('/api/beta/admin/change-password', betaAdminLimiter, async (req, res) => {
  try {
    const token = betaAdmin.extractBearerToken(req);
    const session = await betaAdmin.changePassword(token, req.body?.newPassword);
    res.json(session);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.post('/api/beta/admin/reset', betaResetLimiter, async (req, res) => {
  try {
    const session = await betaAdmin.resetPasswordWithCode(req.body?.code, req.body?.newPassword);
    res.json(session);
  } catch (err) {
    res.status(err.status || 401).json({ error: err.message });
  }
});

app.delete('/api/beta/feedback/:id', betaAdminLimiter, async (req, res) => {
  if (!betaAdmin.verifyRequest(req)) {
    return res.status(401).json({ error: 'Admin sign-in is required to remove reviews.' });
  }
  try {
    const result = await betaStore.deleteFeedback(req.params.id);
    if (!result.deleted) {
      return res.status(404).json({ error: 'Review not found.' });
    }
    res.json({ ok: true, id: result.id });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/themes', async (req, res) => {
  const themes = await themeStore.listThemes();
  res.json({ themes });
});

app.post('/api/themes', async (req, res) => {
  const b = req.body || {};
  try {
    const theme = await themeStore.saveTheme({
      idPrefix: 'custom',
      name: b.name,
      author: b.author || 'Anonymous',
      colors: b.colors,
      style: b.style
    });
    res.status(201).json({ theme });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/themes/:id', async (req, res) => {
  const id = String(req.params.id || '');
  if (!id) return res.status(400).json({ error: 'Missing id.' });
  const result = await themeStore.deleteTheme(id);
  if (!result.deleted && result.reason) {
    return res.status(400).json({ error: result.reason });
  }
  res.json({ ok: true });
});

app.get('/api/theme-suggestions', async (req, res) => {
  const fallback = ['Cyberpunk neon purple on black', 'Soft pastel sunrise', 'Ocean teal and sand', 'Retro 80s synthwave', 'Minimal monochrome gray'];
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey || apiKey === '<your_api_key_here>') {
    return res.json({ suggestions: fallback });
  }
  const Groq = require('groq-sdk');
  const { resolveGroqBaseUrl } = require('./lib/groq');
  const baseUrl = resolveGroqBaseUrl(process.env.GROQ_API_URL);
  const groq = new Groq({ apiKey, baseURL: baseUrl, timeout: 30000, maxRetries: 1 });
  try {
    const completion = await groq.chat.completions.create({
      model: 'openai/gpt-oss-20b',
      messages: [
        { role: 'system', content: 'Return a JSON array of 5 short creative theme prompt ideas for a website UI. Output only JSON array of strings.' },
        { role: 'user', content: 'Give 5 theme suggestions.' }
      ],
      temperature: 0.9,
      max_tokens: 200,
      include_reasoning: false
    });
    const content = completion?.choices?.[0]?.message?.content || '[]';
    let suggestions = [];
    try {
      const match = content.match(/\[[\s\S]*\]/);
      suggestions = match ? JSON.parse(match[0]) : [];
    } catch (e) { suggestions = []; }
    if (!Array.isArray(suggestions) || !suggestions.length) suggestions = fallback;
    res.json({ suggestions: suggestions.slice(0, 5).map(String) });
  } catch (err) {
    res.json({ suggestions: fallback });
  }
});

app.post('/api/generate-theme', async (req, res) => {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey || apiKey === '<your_api_key_here>') {
    return res.status(503).json({ error: 'GROQ_API_KEY nie jest skonfigurowany.' });
  }
  const prompt = String((req.body && req.body.prompt) || '').trim().slice(0, 500);
  if (!prompt) return res.status(400).json({ error: 'Prompt is required.' });
  const model = String((req.body && req.body.model) || process.env.GROQ_FALLBACK_MODEL || 'qwen/qwen3.8-27b');

  const Groq = require('groq-sdk');
  const { resolveGroqBaseUrl } = require('./lib/groq');
  const baseUrl = resolveGroqBaseUrl(process.env.GROQ_API_URL);
  const groq = new Groq({ apiKey, baseURL: baseUrl, timeout: 30000, maxRetries: 1 });

  const tools = [{
    type: 'function',
    function: {
      name: 'create_theme',
      description: 'Create a UI theme by providing CSS color values.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Theme name' },
          colors: {
            type: 'object',
            properties: {
              bg: { type: 'string' }, panel: { type: 'string' }, 'panel-2': { type: 'string' },
              text: { type: 'string' }, muted: { type: 'string' }, accent: { type: 'string' },
              'accent-2': { type: 'string' },
              good: { type: 'string' }, warn: { type: 'string' }, bad: { type: 'string' }, border: { type: 'string' }
            },
            required: ['bg', 'panel', 'text', 'accent']
          },
          style: {
            type: 'object',
            properties: {
              panelOpacity: { type: 'number', description: '0.15 to 1.0' },
              topbarOpacity: { type: 'number', description: '0.15 to 1.0' },
              panelBlur: { type: 'number', description: '0 to 36 px' },
              colorBlend: { type: 'number', description: '0 to 100 %' },
              bgStyle: { type: 'string', enum: ['spotlight', 'aurora', 'mesh', 'grid', 'solid'] },
              glowStrength: { type: 'number', description: '0 to 100 %' },
              borderOpacity: { type: 'number', description: '0 to 100 %' },
              radius: { type: 'number', description: '0 to 28 px' },
              shadowStrength: { type: 'number', description: '0 to 100 %' }
            }
          }
        },
        required: ['name', 'colors']
      }
    }
  }];

  try {
    const completion = await groq.chat.completions.create({
      model: model,
      messages: [
        { role: 'system', content: 'You are a UI theme designer. The website uses CSS variables: --bg, --panel, --panel-2, --text, --muted, --accent, --accent-2, --good, --warn, --bad, --border, plus style options (panelOpacity 0.15-1, topbarOpacity 0.15-1, panelBlur 0-36, colorBlend 0-100, bgStyle spotlight|aurora|mesh|grid|solid, glowStrength 0-100, borderOpacity 0-100, radius 0-28, shadowStrength 0-100). Craft harmonious, well-blended palettes and match the mood with glass/blur/glow/background style when asked. Call create_theme.' },
        { role: 'user', content: prompt }
      ],
      tools,
      tool_choice: 'auto',
      temperature: 0.7,
      max_tokens: 450,
      ...( /qwen/i.test(model) ? { reasoning_effort: 'high' } : { include_reasoning: false } )
    });
    const toolCall = completion?.choices?.[0]?.message?.tool_calls?.[0];
    if (!toolCall) return res.status(502).json({ error: 'AI did not return a theme.' });
    const args = JSON.parse(toolCall.function.arguments || '{}');
    const theme = await themeStore.saveTheme({
      idPrefix: 'ai',
      name: args.name || 'AI Theme',
      author: 'Groq AI',
      colors: args.colors || {},
      style: args.style || undefined
    });
    res.json({ theme });
  } catch (err) {
    res.status(502).json({ error: err.message || 'Theme generation failed.' });
  }
});

function finiteOrNull(value, integer = false) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return integer ? Math.round(n) : n;
}

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`SpeedPL listening on http://${HOST}:${PORT}`);
    discordBot.start().catch((err) => {
      console.error('Discord bot start failed:', err.message);
    });
  });
}

module.exports = { app, themeStore, betaStore, betaAdmin, discordBot, mcpOAuth };
