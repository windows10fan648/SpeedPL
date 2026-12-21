const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { PermissionFlagsBits } = require('discord.js');
const {
  parseSetChannelCommand,
  parseRemoveReviewCommand,
  parseResetPasswordCommand,
  buildFeedbackEmbed,
  createDiscordFeedbackBot
} = require('../lib/discord-bot');
const { app, discordBot } = require('../server');

test('parseSetChannelCommand handles snowflakes, mentions, and invalid inputs', () => {
  assert.deepEqual(parseSetChannelCommand('hello world'), {
    matched: false,
    channelId: null,
    rawArg: null
  });
  assert.deepEqual(parseSetChannelCommand('!setchannel 123456789012345678'), {
    matched: true,
    channelId: '123456789012345678',
    rawArg: '123456789012345678'
  });
  assert.deepEqual(parseSetChannelCommand('!setchannel <#987654321098765432>'), {
    matched: true,
    channelId: '987654321098765432',
    rawArg: '<#987654321098765432>'
  });
  assert.equal(parseSetChannelCommand('!setchannel').channelId, null);
  assert.equal(parseSetChannelCommand('!setchannel not-an-id').channelId, null);
});

test('buildFeedbackEmbed formats fields safely and maps rating color', () => {
  const embedGood = buildFeedbackEmbed({
    testerName: 'Anna',
    featureKey: 'perf_lite',
    rating: 5,
    note: 'Smooth @everyone test!'
  });
  assert.equal(embedGood.color, 0x10b981);
  assert.equal(embedGood.fields[0].value, 'Anna');
  assert.match(embedGood.fields[1].value, /5\/5/);
  assert.equal(embedGood.fields[2].value, 'Low-End Hardware Mode (UI Lite)');
  assert.equal(embedGood.description, 'Smooth @everyone test!');

  const embedLow = buildFeedbackEmbed({
    testerName: 'Jan',
    featureKey: 'general',
    rating: 1,
    note: 'x'.repeat(1500)
  });
  assert.equal(embedLow.color, 0xef4444);
  assert.equal(embedLow.description.length, 1000);
});

test('!setchannel enforces admin permissions, same-guild boundary, and persists via parameterized SQL', async () => {
  const savedQueries = [];
  const sentMessages = [];
  const replies = [];

  const mockPg = {
    async query(sql, params) {
      savedQueries.push({ sql, params });
      return { rows: [] };
    }
  };

  const bot = createDiscordFeedbackBot({
    dbEnabled: () => true,
    getDbType: () => 'pg',
    getPgPool: () => mockPg,
    token: 'fake-test-token-never-logged',
    logger: { log() {}, error() {} }
  });

  const guildId = '111111111111111111';
  const otherGuildId = '222222222222222222';
  const textChannelId = '333333333333333333';
  const foreignChannelId = '444444444444444444';

  bot._setClientForTest({
    channels: {
      async fetch(id) {
        if (id === textChannelId) {
          return {
            id,
            guildId,
            isTextBased: () => true,
            async send(payload) {
              sentMessages.push(payload);
            }
          };
        }
        if (id === foreignChannelId) {
          return {
            id,
            guildId: otherGuildId,
            isTextBased: () => true,
            async send() {}
          };
        }
        return null;
      }
    }
  }, true);

  const makeMsg = (overrides) => ({
    guildId,
    author: { id: '555555555555555555', bot: false },
    member: { permissions: { has: () => false } },
    content: `!setchannel ${textChannelId}`,
    async reply(payload) {
      replies.push(payload);
    },
    ...overrides
  });

  // Never expose token in status
  const status = bot.getStatus();
  assert.equal(status.configured, true);
  assert.equal(JSON.stringify(status).includes('fake-test-token'), false);

  // Bot messages ignored
  const botRes = await bot.handleMessage(makeMsg({ author: { id: '1', bot: true } }));
  assert.equal(botRes.handled, false);

  // Non-admin rejected
  const unauthRes = await bot.handleMessage(makeMsg({}));
  assert.equal(unauthRes.ok, false);
  assert.equal(unauthRes.reason, 'unauthorized');

  // Admin trying to set channel from another server is blocked
  const foreignRes = await bot.handleMessage(makeMsg({
    content: `!setchannel ${foreignChannelId}`,
    member: { permissions: { has: (p) => p === PermissionFlagsBits.ManageGuild } }
  }));
  assert.equal(foreignRes.ok, false);
  assert.equal(foreignRes.reason, 'wrong_guild');

  // Admin setting valid same-guild channel succeeds and persists
  const okRes = await bot.handleMessage(makeMsg({
    member: { permissions: { has: (p) => p === PermissionFlagsBits.ManageGuild } }
  }));
  assert.equal(okRes.ok, true);
  assert.equal(okRes.channelId, textChannelId);
  assert.equal(savedQueries.length, 2);
  assert.ok(savedQueries.every((q) => q.sql.includes('$1') && q.sql.includes('$2')));
  assert.deepEqual(replies[replies.length - 1].allowedMentions, { parse: [] });

  // Sending feedback uses configured channel and disables mentions
  const sendRes = await bot.sendFeedback({
    testerName: 'Marek',
    featureKey: 'live_peak_telemetry',
    rating: 4,
    note: 'Great @everyone peak readout!'
  });
  assert.equal(sendRes.sent, true);
  assert.equal(sentMessages.length, 1);
  assert.deepEqual(sentMessages[0].allowedMentions, { parse: [] });
  assert.equal(sentMessages[0].embeds[0].fields[0].value, 'Marek');
});

test('POST /api/beta/feedback triggers Discord relay without failing when Discord is unconfigured or throws', async () => {
  const prevSend = discordBot.sendFeedback;
  const relayed = [];
  discordBot.sendFeedback = async (fb) => {
    relayed.push(fb);
    throw new Error('simulated discord outage');
  };

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const res = await fetch(`${baseUrl}/api/beta/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        testerName: 'Kasia',
        featureKey: 'instant_tier_label',
        rating: 5,
        note: 'Tier badge appeared right after the download finished.'
      })
    });
    assert.equal(res.status, 201);
    assert.equal(relayed.length, 1);
    assert.equal(relayed[0].testerName, 'Kasia');
  } finally {
    discordBot.sendFeedback = prevSend;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Discord !removereview enforces admin auth, handles missing reviews, and embed includes ID', async () => {
  const embedWithId = buildFeedbackEmbed({
    id: 'bf_12345_abcd',
    testerName: 'Tomek',
    featureKey: 'general',
    rating: 4,
    note: 'Nice update.'
  });
  assert.match(embedWithId.footer.text, /bf_12345_abcd/);

  assert.deepEqual(parseRemoveReviewCommand('!removereview bf_12345_abcd'), {
    matched: true,
    reviewId: 'bf_12345_abcd'
  });
  assert.deepEqual(parseRemoveReviewCommand('!deletereview bf_99999_ef01'), {
    matched: true,
    reviewId: 'bf_99999_ef01'
  });
  assert.equal(parseRemoveReviewCommand('!removereview').reviewId, null);

  const removed = [];
  const replies = [];
  const bot = createDiscordFeedbackBot({
    onRemoveReview: async (id) => {
      if (id === 'bf_12345_abcd') {
        removed.push(id);
        return { deleted: true, id };
      }
      return { deleted: false, id };
    },
    logger: { log() {}, error() {} }
  });

  const makeMsg = (content, isAdmin) => ({
    guildId: '111111111111111111',
    author: { id: '555555555555555555', bot: false },
    member: {
      permissions: {
        has: (p) => isAdmin && p === PermissionFlagsBits.ManageGuild
      }
    },
    content,
    async reply(payload) { replies.push(payload); }
  });

  const denied = await bot.handleMessage(makeMsg('!removereview bf_12345_abcd', false));
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'unauthorized');
  assert.equal(removed.length, 0);

  const missing = await bot.handleMessage(makeMsg('!removereview bf_does_not_exist', true));
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'not_found');

  const ok = await bot.handleMessage(makeMsg('!removereview bf_12345_abcd', true));
  assert.equal(ok.ok, true);
  assert.deepEqual(removed, ['bf_12345_abcd']);
  assert.deepEqual(replies[replies.length - 1].allowedMentions, { parse: [] });
});

test('Discord !resetadminpassword sends one-time code via DM only to verified admins', async () => {
  assert.equal(parseResetPasswordCommand('!resetadminpassword'), true);
  assert.equal(parseResetPasswordCommand('!resetadminpassword extra'), false);

  const dms = [];
  const channelReplies = [];
  const bot = createDiscordFeedbackBot({
    appBaseUrl: 'https://speedpl.example',
    onRequestPasswordReset: () => ({ ok: true, code: 'ONE_TIME_SECRET_CODE', expiresInMinutes: 10 }),
    logger: { log() {}, error() {} }
  });

  const makeMsg = (isAdmin, dmShouldFail = false) => ({
    guildId: '111111111111111111',
    author: {
      id: '555555555555555555',
      bot: false,
      async send(payload) {
        if (dmShouldFail) throw new Error('Cannot send messages to this user');
        dms.push(payload);
      }
    },
    member: {
      permissions: {
        has: (p) => isAdmin && p === PermissionFlagsBits.Administrator
      }
    },
    content: '!resetadminpassword',
    async reply(payload) {
      channelReplies.push(payload);
    }
  });

  // Non-admin blocked, no DM sent
  const denied = await bot.handleMessage(makeMsg(false));
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'unauthorized');
  assert.equal(dms.length, 0);

  // Admin with closed DMs gets friendly error, secret never leaked in channel
  const blocked = await bot.handleMessage(makeMsg(true, true));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'dm_blocked');
  assert.equal(channelReplies[channelReplies.length - 1].content.includes('ONE_TIME_SECRET_CODE'), false);

  // Admin receives code via DM only; public reply never contains the code
  const ok = await bot.handleMessage(makeMsg(true, false));
  assert.equal(ok.ok, true);
  assert.equal(dms.length, 1);
  assert.match(dms[0].content, /ONE_TIME_SECRET_CODE/);
  assert.match(dms[0].content, /admin_reset=1/);
  assert.equal(channelReplies[channelReplies.length - 1].content.includes('ONE_TIME_SECRET_CODE'), false);
});
