const crypto = require('node:crypto');
const express = require('express');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { SSEServerTransport } = require('@modelcontextprotocol/sdk/server/sse.js');
const { isInitializeRequest } = require('@modelcontextprotocol/sdk/types.js');

const HEX_COLOR_SCHEMA = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, 'Expected hex color (#RGB, #RRGGBB, or #RRGGBBAA)');

const THEME_COLORS_SCHEMA = z.object({
  bg: HEX_COLOR_SCHEMA.describe('Page background hex color (e.g. #090d16)'),
  panel: HEX_COLOR_SCHEMA.describe('Primary panel surface hex color (e.g. #111827)'),
  'panel-2': HEX_COLOR_SCHEMA.optional().describe('Secondary nested panel hex color (auto-derived if omitted)'),
  'panel-hover': HEX_COLOR_SCHEMA.optional().describe('Hover surface hex color'),
  text: HEX_COLOR_SCHEMA.describe('Primary foreground text hex color (e.g. #f1f5f9)'),
  muted: HEX_COLOR_SCHEMA.optional().describe('Secondary muted text hex color (auto-derived if omitted)'),
  accent: HEX_COLOR_SCHEMA.describe('Primary interactive accent hex color (e.g. #3b82f6)'),
  'accent-2': HEX_COLOR_SCHEMA.optional().describe('Secondary accent hex color for gradients, glow, and color blending (auto-harmonized from accent if omitted)'),
  'accent-hover': HEX_COLOR_SCHEMA.optional().describe('Hover accent hex color'),
  good: HEX_COLOR_SCHEMA.optional().describe('Positive / fast status hex color (default #10b981)'),
  warn: HEX_COLOR_SCHEMA.optional().describe('Warning status hex color (default #f59e0b)'),
  bad: HEX_COLOR_SCHEMA.optional().describe('Error / poor status hex color (default #ef4444)'),
  border: HEX_COLOR_SCHEMA.optional().describe('Border hex color (auto-derived if omitted)'),
  'border-strong': HEX_COLOR_SCHEMA.optional().describe('Stronger border hex color')
});

const THEME_STYLE_SCHEMA = z.object({
  panelOpacity: z.number().min(0.12).max(1).optional().describe('Panel surface opacity (0.12 = ultra-transparent glass, 1 = solid)'),
  topbarOpacity: z.number().min(0.12).max(1).optional().describe('Sticky topbar opacity (0.12 to 1)'),
  panelBlur: z.number().min(0).max(36).optional().describe('Backdrop glass blur in px (0 to 36)'),
  colorBlend: z.number().min(0).max(100).optional().describe('How strongly accent colors blend into panels, borders, and muted ink (0 to 100)'),
  bgStyle: z.enum(['spotlight', 'aurora', 'mesh', 'grid', 'solid']).optional().describe('Background atmosphere style'),
  glowStrength: z.number().min(0).max(100).optional().describe('Ambient and gauge glow intensity (0 to 100)'),
  borderOpacity: z.number().min(0).max(100).optional().describe('Border line opacity (0 to 100)'),
  radius: z.number().min(0).max(28).optional().describe('Corner radius in px (0 = sharp terminal, 28 = rounded)'),
  shadowStrength: z.number().min(0).max(100).optional().describe('Elevation shadow strength (0 to 100)'),
  surfaceContrast: z.number().min(0).max(100).optional().describe('Surface contrast mix between bg and panel (0 to 100)'),
  density: z.enum(['compact', 'comfortable', 'spacious']).optional().describe('Spacing density'),
  fontStyle: z.enum(['sans', 'mono']).optional().describe('UI typography family')
}).optional();

function hasScope(authInfo, scope) {
  const scopes = authInfo?.scopes;
  if (!Array.isArray(scopes) || scopes.length === 0) return false;
  return scopes.includes(scope);
}

function resolveAgentAuthor(explicitAuthor, mcpServer, authInfo) {
  if (typeof explicitAuthor === 'string' && explicitAuthor.trim()) {
    return explicitAuthor.trim().slice(0, 40);
  }
  const authAuthor = authInfo?.extra?.authorName;
  const authClientName = authInfo?.extra?.clientName;
  const mcpClientName = mcpServer?.server?.getClientVersion?.()?.name;

  if (authAuthor && authAuthor !== 'AI Agent') return String(authAuthor).slice(0, 40);
  if (mcpClientName && !/^unknown/i.test(mcpClientName)) return String(mcpClientName).slice(0, 40);
  if (authClientName) return String(authClientName).slice(0, 40);
  return 'AI Agent';
}

function createSpeedPlMcpServer({ themeStore, getPublicOrigin }) {
  const mcpServer = new McpServer(
    {
      name: 'speedpl-themes',
      version: '1.0.0'
    },
    {
      capabilities: {
        logging: {}
      },
      instructions:
        'SpeedPL Theme Store MCP Server. Use create_theme to design and publish custom UI themes for SpeedPL, passing your own AI agent name (for example "ChatGPT", "Claude", "Gemini", or your custom agent name) as the author field.'
    }
  );

  mcpServer.registerResource(
    'themes-catalog',
    'speedpl://themes',
    {
      title: 'SpeedPL Theme Store Catalog',
      description: 'All built-in and community/AI-created themes currently available in SpeedPL.',
      mimeType: 'application/json'
    },
    async (uri) => {
      const themes = await themeStore.listThemes();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify({ themes }, null, 2)
          }
        ]
      };
    }
  );

  mcpServer.registerResource(
    'theme-variables',
    'speedpl://theme-variables',
    {
      title: 'SpeedPL CSS Theme Variables',
      description: 'Reference schema and built-in Dark/Light palettes for designing SpeedPL themes.',
      mimeType: 'application/json'
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              requiredKeys: ['bg', 'panel', 'text', 'accent'],
              optionalKeys: ['accent-2', 'panel-2', 'panel-hover', 'muted', 'accent-hover', 'good', 'warn', 'bad', 'border', 'border-strong'],
              defaultStyle: themeStore.DEFAULT_STYLE,
              bgStyles: themeStore.BG_STYLES,
              builtins: themeStore.BUILTIN_THEMES
            },
            null,
            2
          )
        }
      ]
    })
  );

  mcpServer.registerTool(
    'create_theme',
    {
      title: 'Create SpeedPL Theme',
      description:
        'Create and publish a custom UI theme to the SpeedPL Theme Store. Pass your own AI agent name (e.g. "Claude", "ChatGPT", "Gemini") in `author` so you are credited on the Theme Store; if omitted, your connected client name is used automatically.',
      inputSchema: {
        name: z.string().min(1).max(60).describe('Theme display name (e.g. "Tokyo Midnight", "Solar Amber")'),
        author: z
          .string()
          .min(1)
          .max(40)
          .optional()
          .describe('Your AI agent or author name (e.g. "ChatGPT", "Claude", "Gemini"). Defaults to your authenticated agent name.'),
        colors: THEME_COLORS_SCHEMA.describe('Theme color palette using hex colors (#RRGGBB)'),
        style: THEME_STYLE_SCHEMA.describe('Optional visual style settings: transparency, glass blur, color blending, glow, radius, borders, bgStyle, density, fontStyle')
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async ({ name, author, colors, style }, extra) => {
      if (!hasScope(extra?.authInfo, 'themes:write')) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Insufficient OAuth scope: themes:write is required to create themes.' }]
        };
      }

      const resolvedAuthor = resolveAgentAuthor(author, mcpServer, extra?.authInfo);
      try {
        const theme = await themeStore.saveTheme({
          idPrefix: 'mcp',
          name,
          author: resolvedAuthor,
          colors,
          style
        });
        const storeUrl = `${getPublicOrigin()}/theme-store`;
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  created: true,
                  theme,
                  themeStoreUrl: storeUrl
                },
                null,
                2
              )
            }
          ]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to create theme: ${err.message}` }]
        };
      }
    }
  );

  mcpServer.registerTool(
    'list_themes',
    {
      title: 'List SpeedPL Themes',
      description: 'List all built-in and published custom themes in the SpeedPL Theme Store, optionally filtered by author name.',
      inputSchema: {
        author: z.string().optional().describe('Optional case-insensitive author filter')
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async ({ author }, extra) => {
      if (!hasScope(extra?.authInfo, 'themes:read')) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Insufficient OAuth scope: themes:read is required.' }]
        };
      }
      let themes = await themeStore.listThemes();
      if (author && author.trim()) {
        const needle = author.trim().toLowerCase();
        themes = themes.filter((th) => String(th.author || '').toLowerCase().includes(needle));
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: themes.length, themes }, null, 2)
          }
        ]
      };
    }
  );

  mcpServer.registerTool(
    'get_theme',
    {
      title: 'Get SpeedPL Theme',
      description: 'Get a single SpeedPL theme and its full color palette by ID or exact/partial name.',
      inputSchema: {
        idOrName: z.string().min(1).describe('Theme ID or theme name')
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async ({ idOrName }, extra) => {
      if (!hasScope(extra?.authInfo, 'themes:read')) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Insufficient OAuth scope: themes:read is required.' }]
        };
      }
      const themes = await themeStore.listThemes();
      const q = idOrName.trim().toLowerCase();
      const match =
        themes.find((t) => t.id === idOrName.trim()) ||
        themes.find((t) => t.name.toLowerCase() === q) ||
        themes.find((t) => t.name.toLowerCase().includes(q));
      if (!match) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Theme "${idOrName}" not found.` }]
        };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ theme: match }, null, 2) }]
      };
    }
  );

  mcpServer.registerTool(
    'delete_theme',
    {
      title: 'Delete SpeedPL Theme',
      description: 'Delete a custom (non-built-in) theme from the SpeedPL Theme Store by its theme ID.',
      inputSchema: {
        id: z.string().min(1).describe('Theme ID to delete')
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async ({ id }, extra) => {
      if (!hasScope(extra?.authInfo, 'themes:write')) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Insufficient OAuth scope: themes:write is required.' }]
        };
      }
      const result = await themeStore.deleteTheme(id);
      if (!result.deleted) {
        return {
          isError: true,
          content: [{ type: 'text', text: result.reason || `Theme "${id}" not found or cannot be deleted.` }]
        };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ deleted: true, id }, null, 2) }]
      };
    }
  );

  return mcpServer;
}

function createMcpRouter({ themeStore, oauth }) {
  const router = express.Router();
  const streamableSessions = new Map(); // sessionId -> { server, transport, lastUsed }
  const sseSessions = new Map(); // sessionId -> { server, transport }

  const mcpCors = (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID'
    );
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  };

  router.use(['/mcp', '/sse', '/messages'], mcpCors);

  // Require themes:read to connect, while advertising both themes:read and themes:write
  // in WWW-Authenticate on 401 so all OAuth 2.1 MCP clients (Claude, Gemini, ChatGPT, etc.)
  // request full create/manage theme permissions by default. Write tools still enforce themes:write.
  const streamableAuth = oauth.requireMcpAuth('/mcp', ['themes:read'], ['themes:read', 'themes:write']);
  const sseAuth = oauth.requireMcpAuth('/sse', ['themes:read'], ['themes:read', 'themes:write']);

  // Streamable HTTP transport (ChatGPT, Claude, Gemini CLI, MCP 2025-03-26+)
  router.post('/mcp', streamableAuth, async (req, res) => {
    const sessionIdHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;

    try {
      if (sessionId && streamableSessions.has(sessionId)) {
        const entry = streamableSessions.get(sessionId);
        entry.lastUsed = Date.now();
        await entry.transport.handleRequest(req, res, req.body);
        return;
      }

      if (!sessionId && isInitializeRequest(req.body)) {
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (sid) => {
            streamableSessions.set(sid, { server: mcpServer, transport, lastUsed: Date.now() });
          }
        });
        const mcpServer = createSpeedPlMcpServer({
          themeStore,
          getPublicOrigin: () => oauth.getRequestOrigin(req)
        });
        transport.onclose = () => {
          if (transport.sessionId) streamableSessions.delete(transport.sessionId);
          mcpServer.close().catch(() => {});
        };
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      if (sessionId && !streamableSessions.has(sessionId)) {
        return res.status(404).json({
          jsonrpc: '2.0',
          error: { code: -32001, message: 'Session not found. Re-initialize MCP connection.' },
          id: null
        });
      }

      // Stateless fallback for clients that issue direct JSON-RPC calls without mcp-session-id
      const statelessTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined
      });
      const statelessServer = createSpeedPlMcpServer({
        themeStore,
        getPublicOrigin: () => oauth.getRequestOrigin(req)
      });
      res.on('close', () => {
        statelessTransport.close().catch(() => {});
        statelessServer.close().catch(() => {});
      });
      await statelessServer.connect(statelessTransport);
      await statelessTransport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('MCP /mcp POST error:', err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null
        });
      }
    }
  });

  router.get('/mcp', streamableAuth, async (req, res) => {
    const sessionIdHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;
    if (!sessionId || !streamableSessions.has(sessionId)) {
      return res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Valid mcp-session-id header is required for GET /mcp SSE stream.' },
        id: null
      });
    }
    const entry = streamableSessions.get(sessionId);
    entry.lastUsed = Date.now();
    await entry.transport.handleRequest(req, res);
  });

  router.delete('/mcp', streamableAuth, async (req, res) => {
    const sessionIdHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;
    if (!sessionId || !streamableSessions.has(sessionId)) {
      return res.status(404).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Session not found' },
        id: null
      });
    }
    const entry = streamableSessions.get(sessionId);
    await entry.transport.handleRequest(req, res);
    streamableSessions.delete(sessionId);
  });

  // Legacy HTTP+SSE transport fallback (/sse + /messages) for older MCP clients
  router.get('/sse', sseAuth, async (req, res) => {
    const transport = new SSEServerTransport('/messages', res);
    const mcpServer = createSpeedPlMcpServer({
      themeStore,
      getPublicOrigin: () => oauth.getRequestOrigin(req)
    });
    sseSessions.set(transport.sessionId, { server: mcpServer, transport });
    res.on('close', () => {
      sseSessions.delete(transport.sessionId);
      mcpServer.close().catch(() => {});
    });
    await mcpServer.connect(transport);
  });

  router.post('/messages', sseAuth, async (req, res) => {
    const sessionId = String(req.query.sessionId || '');
    const entry = sseSessions.get(sessionId);
    if (!entry) {
      return res.status(404).json({ error: 'SSE session not found.' });
    }
    await entry.transport.handlePostMessage(req, res, req.body);
  });

  return router;
}

module.exports = {
  createSpeedPlMcpServer,
  createMcpRouter,
  resolveAgentAuthor
};
