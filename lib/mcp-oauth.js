const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const net = require('node:net');
const express = require('express');
const { authorizationHandler, redirectUriMatches } = require('@modelcontextprotocol/sdk/server/auth/handlers/authorize.js');
const { tokenHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/token.js');
const { clientRegistrationHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/register.js');
const { revocationHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/revoke.js');
const { requireBearerAuth } = require('@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js');
const { OAuthClientMetadataSchema } = require('@modelcontextprotocol/sdk/shared/auth.js');
const { InvalidGrantError, InvalidTokenError } = require('@modelcontextprotocol/sdk/server/auth/errors.js');

const DEFAULT_SCOPES = ['themes:read', 'themes:write'];
const ACCESS_TOKEN_TTL_SEC = 3600;
const REFRESH_TOKEN_TTL_SEC = 30 * 24 * 3600;
const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const PENDING_TX_TTL_MS = 10 * 60 * 1000;
const CIMD_CACHE_TTL_MS = 10 * 60 * 1000;

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(str) {
  return Buffer.from(str, 'base64url').toString('utf8');
}

function isPrivateOrReservedIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true;
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

function isDisallowedHostname(hostname) {
  const lower = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local') || lower.endsWith('.internal')) {
    return true;
  }
  if (net.isIP(lower)) {
    return isPrivateOrReservedIp(lower);
  }
  return false;
}

async function fetchCimdClient(clientIdUrl) {
  let parsedUrl;
  try {
    parsedUrl = new URL(clientIdUrl);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) {
    return null;
  }
  if (isDisallowedHostname(parsedUrl.hostname)) {
    return null;
  }

  try {
    const records = await dns.lookup(parsedUrl.hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
      return null;
    }
  } catch {
    return null;
  }

  try {
    const res = await fetch(parsedUrl.href, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) return null;

    const text = await res.text();
    if (text.length > 64 * 1024) return null;

    const json = JSON.parse(text);
    if (!json || typeof json !== 'object' || json.client_id !== clientIdUrl) {
      return null;
    }
    const meta = OAuthClientMetadataSchema.safeParse(json);
    if (!meta.success || !meta.data.redirect_uris.length) {
      return null;
    }

    return {
      ...meta.data,
      client_id: clientIdUrl,
      token_endpoint_auth_method: 'none',
      client_id_issued_at: Math.floor(Date.now() / 1000)
    };
  } catch {
    return null;
  }
}

function inferAgentIdentity(client) {
  const name = String(client?.client_name || '').trim();
  const uris = Array.isArray(client?.redirect_uris) ? client.redirect_uris.join(' ') : '';
  const combined = `${name} ${uris}`.toLowerCase();

  if (/chatgpt|openai\.com|chatgpt\.com/.test(combined)) {
    return {
      platform: 'chatgpt',
      platformLabel: 'ChatGPT (OpenAI)',
      defaultAuthor: name || 'ChatGPT'
    };
  }
  if (/claude|anthropic\.com|claude\.ai|claude\.com/.test(combined)) {
    return {
      platform: 'claude',
      platformLabel: 'Claude (Anthropic)',
      defaultAuthor: name || 'Claude'
    };
  }
  if (/gemini|google|ai\.google/.test(combined)) {
    return {
      platform: 'gemini',
      platformLabel: 'Gemini (Google)',
      defaultAuthor: name || 'Gemini'
    };
  }
  return {
    platform: 'mcp',
    platformLabel: 'MCP Client',
    defaultAuthor: name || 'AI Agent'
  };
}

function getRequestOrigin(req) {
  const override = process.env.MCP_PUBLIC_URL;
  if (override) {
    try {
      return new URL(override).origin;
    } catch {
      // fall through
    }
  }
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto = forwardedProto
    ? String(forwardedProto).split(',')[0].trim()
    : (req.protocol || 'http');
  const forwardedHost = req.headers['x-forwarded-host'];
  const host = forwardedHost
    ? String(forwardedHost).split(',')[0].trim()
    : (req.get('host') || 'localhost:3000');
  return `${proto}://${host}`;
}

function comparableResource(value) {
  const text = String(value || '');
  const hash = text.indexOf('#');
  return (hash === -1 ? text : text.slice(0, hash)).replace(/\/$/, '');
}

function createMcpOAuth({ dbEnabled, getDbType, getPgPool, getMysqlPool }) {
  const signingSecret = process.env.MCP_OAUTH_SECRET || crypto.randomBytes(32).toString('hex');
  const clients = new Map();
  const cimdCache = new Map();
  const pendingAuths = new Map();
  const authCodes = new Map();
  const revokedJtis = new Map(); // jti -> expiresAtSec

  function pruneMaps() {
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    for (const [k, v] of pendingAuths.entries()) {
      if (nowMs - v.createdAt > PENDING_TX_TTL_MS) pendingAuths.delete(k);
    }
    for (const [k, v] of authCodes.entries()) {
      if (nowMs > v.expiresAt) authCodes.delete(k);
    }
    for (const [k, exp] of revokedJtis.entries()) {
      if (nowSec > exp) revokedJtis.delete(k);
    }
    for (const [k, v] of cimdCache.entries()) {
      if (nowMs > v.expiresAt) cimdCache.delete(k);
    }
  }

  function signToken(payload) {
    const body = base64UrlEncode(JSON.stringify(payload));
    const sig = crypto.createHmac('sha256', signingSecret).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  function verifyToken(token, expectedType) {
    if (typeof token !== 'string') return null;
    const dot = token.indexOf('.');
    if (dot <= 0) return null;
    const body = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expectedSig = crypto.createHmac('sha256', signingSecret).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    let payload;
    try {
      payload = JSON.parse(base64UrlDecode(body));
    } catch {
      return null;
    }
    if (!payload || payload.typ !== expectedType) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
    if (payload.jti && revokedJtis.has(payload.jti)) return null;
    return payload;
  }

  async function saveClientToDb(client) {
    if (!dbEnabled()) return;
    try {
      if (getDbType() === 'pg') {
        await getPgPool().query(
          `INSERT INTO oauth_clients (client_id, client_data)
           VALUES ($1, $2)
           ON CONFLICT (client_id) DO UPDATE SET client_data = EXCLUDED.client_data`,
          [client.client_id, client]
        );
      } else {
        await getMysqlPool().query(
          `INSERT INTO oauth_clients (client_id, client_data)
           VALUES (?, ?)
           ON DUPLICATE KEY UPDATE client_data = VALUES(client_data)`,
          [client.client_id, JSON.stringify(client)]
        );
      }
    } catch (e) {
      console.error('saveClientToDb failed:', e.message);
    }
  }

  async function getClientFromDb(clientId) {
    if (!dbEnabled()) return null;
    try {
      if (getDbType() === 'pg') {
        const r = await getPgPool().query('SELECT client_data FROM oauth_clients WHERE client_id = $1', [clientId]);
        return r.rows[0]?.client_data || null;
      }
      const [rows] = await getMysqlPool().query('SELECT client_data FROM oauth_clients WHERE client_id = ?', [clientId]);
      if (!rows[0]) return null;
      const raw = rows[0].client_data;
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
      console.error('getClientFromDb failed:', e.message);
      return null;
    }
  }

  const clientsStore = {
    async getClient(clientId) {
      pruneMaps();
      if (!clientId) return undefined;
      if (clients.has(clientId)) return clients.get(clientId);

      const dbClient = await getClientFromDb(clientId);
      if (dbClient) {
        clients.set(clientId, dbClient);
        return dbClient;
      }

      if (String(clientId).startsWith('https://')) {
        const cached = cimdCache.get(clientId);
        if (cached && Date.now() < cached.expiresAt) {
          return cached.client;
        }
        const cimdClient = await fetchCimdClient(clientId);
        if (cimdClient) {
          cimdCache.set(clientId, { client: cimdClient, expiresAt: Date.now() + CIMD_CACHE_TTL_MS });
          return cimdClient;
        }
      }

      return undefined;
    },

    async registerClient(client) {
      pruneMaps();
      clients.set(client.client_id, client);
      await saveClientToDb(client);
      return client;
    }
  };

  function issueTokens({ clientId, clientName, authorName, scopes, resource }) {
    const nowSec = Math.floor(Date.now() / 1000);
    const accessJti = crypto.randomUUID();
    const refreshJti = crypto.randomUUID();
    const safeScopes = Array.isArray(scopes) && scopes.length ? scopes : [...DEFAULT_SCOPES];

    const accessToken = signToken({
      typ: 'access',
      jti: accessJti,
      clientId,
      clientName,
      authorName,
      scopes: safeScopes,
      resource: resource ? String(resource) : undefined,
      iat: nowSec,
      exp: nowSec + ACCESS_TOKEN_TTL_SEC
    });

    const refreshToken = signToken({
      typ: 'refresh',
      jti: refreshJti,
      clientId,
      clientName,
      authorName,
      scopes: safeScopes,
      resource: resource ? String(resource) : undefined,
      iat: nowSec,
      exp: nowSec + REFRESH_TOKEN_TTL_SEC
    });

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SEC,
      refresh_token: refreshToken,
      scope: safeScopes.join(' ')
    };
  }

  const provider = {
    get clientsStore() {
      return clientsStore;
    },

    async authorize(client, params, res) {
      pruneMaps();
      const txId = crypto.randomBytes(24).toString('base64url');
      const csrfToken = crypto.randomBytes(24).toString('base64url');
      const agentInfo = inferAgentIdentity(client);
      const requestedScopes = Array.isArray(params.scopes) && params.scopes.length
        ? params.scopes.filter((s) => DEFAULT_SCOPES.includes(s))
        : [...DEFAULT_SCOPES];
      const grantedScopes = requestedScopes.length ? requestedScopes : [...DEFAULT_SCOPES];

      pendingAuths.set(txId, {
        txId,
        csrfToken,
        client,
        params: {
          ...params,
          scopes: grantedScopes
        },
        agentInfo,
        createdAt: Date.now()
      });

      let redirectHost = params.redirectUri;
      try {
        redirectHost = new URL(params.redirectUri).origin;
      } catch {
        // keep raw
      }

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Frame-Options', 'DENY');
      res.render('oauth-consent', {
        txId,
        csrfToken,
        clientName: client.client_name || agentInfo.defaultAuthor,
        clientId: client.client_id,
        agentInfo,
        redirectHost,
        scopes: grantedScopes,
        availableScopes: [...DEFAULT_SCOPES],
        requestedWrite: grantedScopes.includes('themes:write'),
        suggestedAuthor: agentInfo.defaultAuthor,
        resource: params.resource ? params.resource.href : null,
        error: null
      });
    },

    async challengeForAuthorizationCode(client, authorizationCode) {
      pruneMaps();
      const entry = authCodes.get(authorizationCode);
      if (!entry || entry.clientId !== client.client_id || Date.now() > entry.expiresAt) {
        throw new InvalidGrantError('Invalid or expired authorization code');
      }
      return entry.codeChallenge;
    },

    async exchangeAuthorizationCode(client, authorizationCode, _codeVerifier, redirectUri, resource) {
      pruneMaps();
      const entry = authCodes.get(authorizationCode);
      if (!entry || entry.clientId !== client.client_id || Date.now() > entry.expiresAt) {
        throw new InvalidGrantError('Invalid or expired authorization code');
      }
      if (redirectUri !== undefined && !redirectUriMatches(redirectUri, entry.redirectUri)) {
        throw new InvalidGrantError('redirect_uri does not match authorization request');
      }
      if (entry.resource && resource && comparableResource(resource.href) !== comparableResource(entry.resource)) {
        throw new InvalidGrantError('resource does not match authorization request');
      }

      authCodes.delete(authorizationCode);

      return issueTokens({
        clientId: client.client_id,
        clientName: entry.clientName,
        authorName: entry.authorName,
        scopes: entry.scopes,
        resource: resource ? resource.href : entry.resource
      });
    },

    async exchangeRefreshToken(client, refreshToken, scopes, resource) {
      pruneMaps();
      const payload = verifyToken(refreshToken, 'refresh');
      if (!payload || payload.clientId !== client.client_id) {
        throw new InvalidGrantError('Invalid or expired refresh token');
      }

      if (payload.jti && payload.exp) {
        revokedJtis.set(payload.jti, payload.exp);
      }

      const nextScopes = Array.isArray(scopes) && scopes.length
        ? scopes.filter((s) => payload.scopes.includes(s))
        : payload.scopes;

      return issueTokens({
        clientId: client.client_id,
        clientName: payload.clientName,
        authorName: payload.authorName,
        scopes: nextScopes.length ? nextScopes : payload.scopes,
        resource: resource ? resource.href : payload.resource
      });
    },

    async verifyAccessToken(token) {
      pruneMaps();
      const payload = verifyToken(token, 'access');
      if (!payload) {
        throw new InvalidTokenError('Invalid or expired access token');
      }
      return {
        token,
        clientId: payload.clientId,
        scopes: Array.isArray(payload.scopes) ? payload.scopes : [...DEFAULT_SCOPES],
        expiresAt: payload.exp,
        resource: payload.resource ? new URL(payload.resource) : undefined,
        extra: {
          clientName: payload.clientName,
          authorName: payload.authorName
        }
      };
    },

    async revokeToken(client, request) {
      const token = request?.token;
      if (!token) return;
      const accessPayload = verifyToken(token, 'access');
      if (accessPayload && accessPayload.clientId === client.client_id && accessPayload.jti) {
        revokedJtis.set(accessPayload.jti, accessPayload.exp);
        return;
      }
      const refreshPayload = verifyToken(token, 'refresh');
      if (refreshPayload && refreshPayload.clientId === client.client_id && refreshPayload.jti) {
        revokedJtis.set(refreshPayload.jti, refreshPayload.exp);
      }
    }
  };

  function buildAuthServerMetadata(origin) {
    return {
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      registration_endpoint: `${origin}/register`,
      revocation_endpoint: `${origin}/revoke`,
      service_documentation: `${origin}/theme-store`,
      scopes_supported: [...DEFAULT_SCOPES],
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic', 'none'],
      revocation_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic', 'none'],
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true
    };
  }

  function buildProtectedResourceMetadata(origin, resourcePath = '/mcp') {
    return {
      resource: `${origin}${resourcePath}`,
      authorization_servers: [origin],
      scopes_supported: [...DEFAULT_SCOPES],
      bearer_methods_supported: ['header'],
      resource_name: 'SpeedPL Theme Store MCP',
      resource_documentation: `${origin}/theme-store`
    };
  }

  function extractBasicClientCredentials(req, _res, next) {
    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Basic ') && req.body && typeof req.body === 'object' && !req.body.client_id) {
      try {
        const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
        const colon = decoded.indexOf(':');
        if (colon !== -1) {
          req.body.client_id = decodeURIComponent(decoded.slice(0, colon));
          const secret = decodeURIComponent(decoded.slice(colon + 1));
          if (secret) req.body.client_secret = secret;
        }
      } catch {
        // ignore malformed Basic header
      }
    }
    next();
  }

  function createOAuthRouter() {
    const router = express.Router();

    const metadataCors = (req, res, next) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, MCP-Protocol-Version');
      if (req.method === 'OPTIONS') return res.status(204).end();
      next();
    };

    router.options('/.well-known/oauth-protected-resource', metadataCors);
    router.get('/.well-known/oauth-protected-resource', metadataCors, (req, res) => {
      res.json(buildProtectedResourceMetadata(getRequestOrigin(req), '/mcp'));
    });

    router.options('/.well-known/oauth-protected-resource/mcp', metadataCors);
    router.get('/.well-known/oauth-protected-resource/mcp', metadataCors, (req, res) => {
      res.json(buildProtectedResourceMetadata(getRequestOrigin(req), '/mcp'));
    });

    router.options('/.well-known/oauth-protected-resource/sse', metadataCors);
    router.get('/.well-known/oauth-protected-resource/sse', metadataCors, (req, res) => {
      res.json(buildProtectedResourceMetadata(getRequestOrigin(req), '/sse'));
    });

    const serveAsMetadata = (req, res) => {
      res.json(buildAuthServerMetadata(getRequestOrigin(req)));
    };
    router.options('/.well-known/oauth-authorization-server', metadataCors);
    router.get('/.well-known/oauth-authorization-server', metadataCors, serveAsMetadata);
    router.options('/.well-known/oauth-authorization-server/mcp', metadataCors);
    router.get('/.well-known/oauth-authorization-server/mcp', metadataCors, serveAsMetadata);
    router.options('/.well-known/openid-configuration', metadataCors);
    router.get('/.well-known/openid-configuration', metadataCors, serveAsMetadata);

    router.post('/authorize/decision', express.urlencoded({ extended: false }), (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      pruneMaps();

      const txId = String(req.body?.tx || '');
      const csrfToken = String(req.body?.csrf || '');
      const decision = String(req.body?.decision || '');
      const tx = pendingAuths.get(txId);
      if (!tx) {
        return res.status(400).send('Authorization session expired or invalid. Please retry from your AI agent.');
      }

      const a = Buffer.from(csrfToken);
      const b = Buffer.from(tx.csrfToken);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(403).send('Invalid CSRF token.');
      }

      pendingAuths.delete(txId);

      const redirectUrl = new URL(tx.params.redirectUri);
      if (tx.params.state) {
        redirectUrl.searchParams.set('state', tx.params.state);
      }

      if (decision !== 'approve') {
        redirectUrl.searchParams.set('error', 'access_denied');
        redirectUrl.searchParams.set('error_description', 'User denied SpeedPL MCP authorization');
        return res.redirect(302, redirectUrl.href);
      }

      const rawAuthor = String(req.body?.author_name || '')
        .replace(/[\u0000-\u001F\u007F]/g, '')
        .trim()
        .slice(0, 40);
      const authorName = rawAuthor || tx.agentInfo.defaultAuthor;

      let approvedScopes = tx.params.scopes;
      if (String(req.body?.scopes_submitted || '') === '1') {
        const rawScopes = req.body?.scopes;
        const selected = Array.isArray(rawScopes)
          ? rawScopes
          : (typeof rawScopes === 'string' && rawScopes ? [rawScopes] : []);
        const filtered = selected
          .map((s) => String(s).trim())
          .filter((s) => DEFAULT_SCOPES.includes(s));
        approvedScopes = Array.from(new Set(['themes:read', ...filtered]));
      }

      const code = crypto.randomBytes(24).toString('base64url');
      authCodes.set(code, {
        code,
        clientId: tx.client.client_id,
        codeChallenge: tx.params.codeChallenge,
        redirectUri: tx.params.redirectUri,
        scopes: approvedScopes,
        resource: tx.params.resource ? tx.params.resource.href : undefined,
        clientName: tx.client.client_name || tx.agentInfo.defaultAuthor,
        authorName,
        expiresAt: Date.now() + AUTH_CODE_TTL_MS
      });

      redirectUrl.searchParams.set('code', code);
      return res.redirect(302, redirectUrl.href);
    });

    router.use('/authorize', authorizationHandler({ provider }));
    router.use(
      '/register',
      clientRegistrationHandler({
        clientsStore,
        rateLimit: { windowMs: 60 * 60 * 1000, max: 60 }
      })
    );
    router.use('/token', express.urlencoded({ extended: false }), extractBasicClientCredentials, tokenHandler({ provider }));
    router.use('/revoke', express.urlencoded({ extended: false }), extractBasicClientCredentials, revocationHandler({ provider }));

    return router;
  }

  function requireMcpAuth(resourcePath = '/mcp', requiredScopes = [], advertisedScopes = null) {
    return (req, res, next) => {
      const origin = getRequestOrigin(req);
      const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource${resourcePath}`;
      const challengeScopes = Array.isArray(advertisedScopes) && advertisedScopes.length
        ? advertisedScopes
        : requiredScopes;
      const origSet = res.set.bind(res);
      res.set = (field, value) => {
        if (
          typeof field === 'string' &&
          field.toLowerCase() === 'www-authenticate' &&
          typeof value === 'string' &&
          value.includes('error="invalid_token"') &&
          challengeScopes.length > 0
        ) {
          const scopeValue = `scope="${challengeScopes.join(' ')}"`;
          const updated = /scope="[^"]*"/.test(value)
            ? value.replace(/scope="[^"]*"/, scopeValue)
            : `${value}, ${scopeValue}`;
          return origSet(field, updated);
        }
        return origSet(field, value);
      };
      const middleware = requireBearerAuth({
        verifier: {
          async verifyAccessToken(token) {
            const info = await provider.verifyAccessToken(token);
            if (info.resource) {
              const tokenOrigin = new URL(info.resource.href).origin;
              if (tokenOrigin !== origin) {
                throw new InvalidTokenError('Token resource origin does not match server');
              }
            }
            return info;
          }
        },
        requiredScopes,
        resourceMetadataUrl
      });
      return middleware(req, res, (err) => {
        res.set = origSet;
        next(err);
      });
    };
  }

  return {
    provider,
    clientsStore,
    createOAuthRouter,
    requireMcpAuth,
    getRequestOrigin,
    inferAgentIdentity
  };
}

module.exports = {
  DEFAULT_SCOPES,
  createMcpOAuth,
  getRequestOrigin,
  inferAgentIdentity,
  isPrivateOrReservedIp
};
