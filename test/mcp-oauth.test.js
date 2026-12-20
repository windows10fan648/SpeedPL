const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { app } = require('../server');

function pkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function parseSseOrJson(text, contentType) {
  if (contentType && contentType.includes('application/json')) {
    return JSON.parse(text);
  }
  const dataLines = text
    .split(/\r?\n/)
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trim())
    .filter(Boolean);
  return JSON.parse(dataLines[dataLines.length - 1]);
}

async function runOAuthFlow(
  baseUrl,
  {
    clientName,
    redirectUri,
    registeredRedirectUri,
    useBasicAuth = false,
    requestedScope = 'themes:read themes:write',
    submitScopes = null
  }
) {
  const regRes = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [registeredRedirectUri || redirectUri],
      token_endpoint_auth_method: useBasicAuth ? 'client_secret_post' : 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code']
    })
  });
  assert.equal(regRes.status, 201);
  const client = await regRes.json();
  assert.ok(client.client_id);

  const { verifier, challenge } = pkcePair();
  const state = crypto.randomBytes(8).toString('hex');
  const authUrl = new URL(`${baseUrl}/authorize`);
  authUrl.searchParams.set('client_id', client.client_id);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('scope', requestedScope);
  authUrl.searchParams.set('resource', `${baseUrl}/mcp`);

  const consentRes = await fetch(authUrl.href);
  assert.equal(consentRes.status, 200);
  const html = await consentRes.text();
  const txMatch = html.match(/name="tx"\s+value="([^"]+)"/);
  const csrfMatch = html.match(/name="csrf"\s+value="([^"]+)"/);
  assert.ok(txMatch && csrfMatch, 'Consent page should embed tx and csrf tokens');
  assert.match(html, /value="themes:write"/, 'Consent page should offer themes:write permission checkbox');

  const form = new URLSearchParams({
    tx: txMatch[1],
    csrf: csrfMatch[1],
    decision: 'approve',
    author_name: ''
  });
  if (Array.isArray(submitScopes)) {
    form.set('scopes_submitted', '1');
    for (const s of submitScopes) form.append('scopes', s);
  }
  const decisionRes = await fetch(`${baseUrl}/authorize/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    redirect: 'manual'
  });
  assert.equal(decisionRes.status, 302);
  const loc = new URL(decisionRes.headers.get('location'));
  assert.equal(loc.searchParams.get('state'), state);
  const code = loc.searchParams.get('code');
  assert.ok(code);

  const tokenParams = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    resource: `${baseUrl}/mcp`
  });
  const tokenHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (useBasicAuth && client.client_secret) {
    const basic = Buffer.from(`${client.client_id}:${client.client_secret}`).toString('base64');
    tokenHeaders.Authorization = `Basic ${basic}`;
  } else {
    tokenParams.set('client_id', client.client_id);
    if (client.client_secret) tokenParams.set('client_secret', client.client_secret);
  }

  const tokenRes = await fetch(`${baseUrl}/token`, {
    method: 'POST',
    headers: tokenHeaders,
    body: tokenParams.toString()
  });
  assert.equal(tokenRes.status, 200);
  const tokens = await tokenRes.json();
  assert.ok(tokens.access_token);
  assert.ok(tokens.refresh_token);
  assert.equal(tokens.token_type, 'Bearer');
  return { client, tokens };
}

test('SpeedPL MCP OAuth 2.1 discovery, ChatGPT/Claude/Gemini flows, and theme tools', async () => {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Unauthenticated /mcp returns 401 + WWW-Authenticate with RFC 9728 metadata URL
    const unauthRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    });
    assert.equal(unauthRes.status, 401);
    const wwwAuth = unauthRes.headers.get('www-authenticate') || '';
    assert.match(wwwAuth, /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/mcp"/);
    assert.match(wwwAuth, /scope="themes:read themes:write"/);

    const unauthSseRes = await fetch(`${baseUrl}/sse`);
    assert.equal(unauthSseRes.status, 401);
    const sseWwwAuth = unauthSseRes.headers.get('www-authenticate') || '';
    assert.match(sseWwwAuth, /scope="themes:read themes:write"/);

    // 2. Discovery metadata endpoints (RFC 9728, RFC 8414, OIDC fallback)
    const prmRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
    assert.equal(prmRes.status, 200);
    const prm = await prmRes.json();
    assert.equal(prm.resource, `${baseUrl}/mcp`);
    assert.deepEqual(prm.authorization_servers, [baseUrl]);

    const asRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    assert.equal(asRes.status, 200);
    const asMeta = await asRes.json();
    assert.equal(asMeta.issuer, baseUrl);
    assert.deepEqual(asMeta.code_challenge_methods_supported, ['S256']);
    assert.equal(asMeta.client_id_metadata_document_supported, true);

    const oidcRes = await fetch(`${baseUrl}/.well-known/openid-configuration`);
    assert.equal(oidcRes.status, 200);

    // 3. Claude OAuth flow + explicit author tool call
    const claudeAuth = await runOAuthFlow(baseUrl, {
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      useBasicAuth: true
    });

    const mcpHeaders = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${claudeAuth.tokens.access_token}`
    };

    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'claude-ai', version: '1.0.0' }
        }
      })
    });
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get('mcp-session-id');
    assert.ok(sessionId);

    const listToolsRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { ...mcpHeaders, 'mcp-session-id': sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
    });
    assert.equal(listToolsRes.status, 200);
    const toolsMsg = parseSseOrJson(await listToolsRes.text(), listToolsRes.headers.get('content-type'));
    const toolNames = toolsMsg.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('create_theme'));
    assert.ok(toolNames.includes('list_themes'));
    assert.ok(toolNames.includes('get_theme'));
    assert.ok(toolNames.includes('delete_theme'));

    const createRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { ...mcpHeaders, 'mcp-session-id': sessionId },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'create_theme',
          arguments: {
            name: 'Claude Amber Dusk',
            author: 'Claude Opus',
            colors: {
              bg: '#14110f',
              panel: '#1f1a17',
              text: '#f5efe6',
              accent: '#d97706'
            },
            style: {
              panelOpacity: 0.62,
              panelBlur: 20,
              colorBlend: 55,
              bgStyle: 'aurora',
              glowStrength: 70,
              radius: 18
            }
          }
        }
      })
    });
    assert.equal(createRes.status, 200);
    const createMsg = parseSseOrJson(await createRes.text(), createRes.headers.get('content-type'));
    assert.equal(createMsg.result.isError, undefined);
    const createdData = JSON.parse(createMsg.result.content[0].text);
    assert.equal(createdData.theme.name, 'Claude Amber Dusk');
    assert.equal(createdData.theme.author, 'Claude Opus');
    assert.ok(createdData.theme.colors['panel-2']);
    assert.ok(createdData.theme.colors['panel-hover']);
    assert.ok(createdData.theme.colors['accent-2']);
    assert.ok(createdData.theme.colors['accent-hover']);
    assert.ok(createdData.theme.colors.border);
    assert.equal(createdData.theme.style.panelOpacity, 0.62);
    assert.equal(createdData.theme.style.panelBlur, 20);
    assert.equal(createdData.theme.style.bgStyle, 'aurora');

    // 4. ChatGPT OAuth flow + automatic agent-name attribution when author omitted
    const chatgptAuth = await runOAuthFlow(baseUrl, {
      clientName: 'ChatGPT',
      redirectUri: 'https://chatgpt.com/connector_platform_oauth_redirect'
    });
    const chatgptCreateRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${chatgptAuth.tokens.access_token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'create_theme',
          arguments: {
            name: 'OpenAI Mint',
            colors: {
              bg: '#081210',
              panel: '#0e1f1b',
              text: '#ecfdf5',
              accent: '#10b981'
            }
          }
        }
      })
    });
    assert.equal(chatgptCreateRes.status, 200);
    const chatgptMsg = parseSseOrJson(await chatgptCreateRes.text(), chatgptCreateRes.headers.get('content-type'));
    const chatgptCreated = JSON.parse(chatgptMsg.result.content[0].text);
    assert.equal(chatgptCreated.theme.author, 'ChatGPT');

    // 5. Gemini CLI loopback redirect URI any-port match + refresh token + revocation
    const geminiAuth = await runOAuthFlow(baseUrl, {
      clientName: 'Gemini CLI',
      registeredRedirectUri: 'http://127.0.0.1/oauth2callback',
      redirectUri: 'http://127.0.0.1:54321/oauth2callback'
    });

    const refreshRes = await fetch(`${baseUrl}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: geminiAuth.tokens.refresh_token,
        client_id: geminiAuth.client.client_id
      }).toString()
    });
    assert.equal(refreshRes.status, 200);
    const refreshed = await refreshRes.json();
    assert.ok(refreshed.access_token);

    // Revoke access token and confirm 401 afterwards
    const revokeRes = await fetch(`${baseUrl}/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        token: refreshed.access_token,
        client_id: geminiAuth.client.client_id
      }).toString()
    });
    assert.equal(revokeRes.status, 200);

    const afterRevokeRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${refreshed.access_token}`
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    });
    assert.equal(afterRevokeRes.status, 401);

    // 6. Verify themes are visible in the public Theme Store API
    const apiThemesRes = await fetch(`${baseUrl}/api/themes`);
    assert.equal(apiThemesRes.status, 200);
    const apiThemes = await apiThemesRes.json();
    assert.ok(apiThemes.themes.some((t) => t.name === 'Claude Amber Dusk' && t.author === 'Claude Opus'));
    assert.ok(apiThemes.themes.some((t) => t.name === 'OpenAI Mint' && t.author === 'ChatGPT'));

    // 7. Client requesting only themes:read can still receive write access when approved on consent
    const upgradedClaudeAuth = await runOAuthFlow(baseUrl, {
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      requestedScope: 'themes:read',
      submitScopes: ['themes:read', 'themes:write']
    });
    assert.equal(upgradedClaudeAuth.tokens.scope, 'themes:read themes:write');

    // 8. Client explicitly restricted to read-only can list themes but cannot create_theme
    const readOnlyAuth = await runOAuthFlow(baseUrl, {
      clientName: 'ReadOnlyAgent',
      redirectUri: 'http://127.0.0.1:45678/callback',
      requestedScope: 'themes:read',
      submitScopes: ['themes:read']
    });
    assert.equal(readOnlyAuth.tokens.scope, 'themes:read');

    const roListRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${readOnlyAuth.tokens.access_token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: { name: 'list_themes', arguments: {} }
      })
    });
    assert.equal(roListRes.status, 200);
    const roListMsg = parseSseOrJson(await roListRes.text(), roListRes.headers.get('content-type'));
    assert.equal(roListMsg.result.isError, undefined);

    const roCreateRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${readOnlyAuth.tokens.access_token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: {
          name: 'create_theme',
          arguments: {
            name: 'Blocked Theme',
            colors: { bg: '#000000', panel: '#111111', text: '#ffffff', accent: '#3b82f6' }
          }
        }
      })
    });
    assert.equal(roCreateRes.status, 200);
    const roCreateMsg = parseSseOrJson(await roCreateRes.text(), roCreateRes.headers.get('content-type'));
    assert.equal(roCreateMsg.result.isError, true);
    assert.match(roCreateMsg.result.content[0].text, /themes:write/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
