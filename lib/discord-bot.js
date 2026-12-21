const {
  Client,
  Events,
  GatewayIntentBits,
  PermissionFlagsBits
} = require('discord.js');

const SNOWFLAKE_RE = /^\d{17,20}$/;
const CHANNEL_MENTION_RE = /^<#(\d{17,20})>$/;
const REVIEW_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const SETTING_CHANNEL_KEY = 'discord_feedback_channel_id';
const SETTING_GUILD_KEY = 'discord_feedback_guild_id';

const FEATURE_LABELS = {
  general: 'General SpeedPL Beta',
  perf_lite: 'Low-End Hardware Mode (UI Lite)',
  live_peak_telemetry: 'Extended Live Peak Telemetry',
  instant_tier_label: 'Instant Connection Tier Tag',
  experimental_theme_presets: 'Experimental Theme Presets'
};

function sanitizeText(value, maxLen) {
  return String(value || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function isValidSnowflake(value) {
  return SNOWFLAKE_RE.test(String(value || '').trim());
}

function parseAdminUserIds(raw) {
  const out = new Set();
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  for (const item of list) {
    const clean = String(item || '').trim();
    if (isValidSnowflake(clean)) out.add(clean);
  }
  return out;
}

function parseSetChannelCommand(content) {
  const text = String(content || '').trim();
  const match = text.match(/^!setchannel(?:\s+(\S+))?(?:\s+.*)?$/i);
  if (!match) return { matched: false, channelId: null, rawArg: null };
  const rawArg = match[1] ? match[1].trim() : '';
  if (!rawArg) return { matched: true, channelId: null, rawArg: '' };

  const mention = rawArg.match(CHANNEL_MENTION_RE);
  const candidate = mention ? mention[1] : rawArg;
  if (!isValidSnowflake(candidate)) {
    return { matched: true, channelId: null, rawArg };
  }
  return { matched: true, channelId: candidate, rawArg };
}

function parseRemoveReviewCommand(content) {
  const text = String(content || '').trim();
  const match = text.match(/^!(?:remove|delete)review(?:\s+(\S+))?(?:\s+.*)?$/i);
  if (!match) return { matched: false, reviewId: null };
  const rawArg = match[1] ? match[1].trim() : '';
  if (!rawArg || !REVIEW_ID_RE.test(rawArg)) {
    return { matched: true, reviewId: null };
  }
  return { matched: true, reviewId: rawArg };
}

function parseResetPasswordCommand(content) {
  const text = String(content || '').trim();
  return /^!resetadminpassword$/i.test(text);
}

function formatFeatureLabel(featureKey) {
  return FEATURE_LABELS[String(featureKey || '')] || 'General SpeedPL Beta';
}

function buildFeedbackEmbed(feedback) {
  const rating = Math.max(1, Math.min(5, Math.round(Number(feedback?.rating) || 5)));
  const color = rating >= 4 ? 0x10b981 : rating === 3 ? 0xf59e0b : 0xef4444;
  const stars = '★'.repeat(rating) + '☆'.repeat(5 - rating);
  const testerName = sanitizeText(feedback?.testerName || 'Beta Tester', 64) || 'Beta Tester';
  const note = sanitizeText(feedback?.note || '', 1000) || '(No details provided)';
  const featureLabel = formatFeatureLabel(feedback?.featureKey);
  const timestamp = feedback?.createdAt ? new Date(feedback.createdAt) : new Date();

  const footerText = feedback?.id
    ? `SpeedPL Beta Program · ID: ${sanitizeText(feedback.id, 64)}`
    : 'SpeedPL Beta Program';

  return {
    title: 'New SpeedPL Beta Feedback',
    color,
    description: note,
    fields: [
      { name: 'Tester', value: testerName, inline: true },
      { name: 'Rating', value: `${stars} (${rating}/5)`, inline: true },
      { name: 'Feature', value: featureLabel, inline: false }
    ],
    footer: { text: footerText },
    timestamp: Number.isNaN(timestamp.getTime()) ? new Date().toISOString() : timestamp.toISOString()
  };
}

function defaultClientFactory() {
  return new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent
    ],
    allowedMentions: { parse: [] }
  });
}

function createDiscordFeedbackBot({
  dbEnabled = () => false,
  getDbType = () => null,
  getPgPool = () => null,
  getMysqlPool = () => null,
  token = process.env.DISCORD_BOT_TOKEN || '',
  defaultChannelId = process.env.DISCORD_FEEDBACK_CHANNEL_ID || '',
  allowedGuildId = process.env.DISCORD_GUILD_ID || '',
  adminUserIds = process.env.DISCORD_ADMIN_USER_IDS || '',
  onRemoveReview = null,
  onRequestPasswordReset = null,
  appBaseUrl = process.env.APP_URL || '',
  clientFactory = defaultClientFactory,
  logger = console
} = {}) {
  const cleanToken = String(token || '').trim();
  const cleanAllowedGuild = isValidSnowflake(allowedGuildId) ? String(allowedGuildId).trim() : '';
  const adminSet = parseAdminUserIds(adminUserIds);

  let configuredChannelId = isValidSnowflake(defaultChannelId) ? String(defaultChannelId).trim() : '';
  let configuredGuildId = cleanAllowedGuild || '';
  let client = null;
  let ready = false;
  let starting = null;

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
      logger.error?.('Discord setting read failed:', err.message);
      return null;
    }
  }

  async function writeSetting(key, value) {
    if (!dbEnabled()) return;
    try {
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
    } catch (err) {
      logger.error?.('Discord setting save failed:', err.message);
    }
  }

  async function hydrateConfig() {
    const savedChannel = await readSetting(SETTING_CHANNEL_KEY);
    const savedGuild = await readSetting(SETTING_GUILD_KEY);
    if (savedChannel && isValidSnowflake(savedChannel)) {
      configuredChannelId = savedChannel;
    }
    if (savedGuild && isValidSnowflake(savedGuild) && !cleanAllowedGuild) {
      configuredGuildId = savedGuild;
    }
  }

  function isAuthorized(message) {
    if (!message || message.author?.bot) return false;
    if (!message.guildId) return false;
    if (cleanAllowedGuild && message.guildId !== cleanAllowedGuild) return false;
    if (message.author?.id && adminSet.has(message.author.id)) return true;
    const perms = message.member?.permissions;
    if (perms && typeof perms.has === 'function') {
      return (
        perms.has(PermissionFlagsBits.Administrator) ||
        perms.has(PermissionFlagsBits.ManageGuild)
      );
    }
    return false;
  }

  async function safeReply(message, content) {
    if (!message || typeof message.reply !== 'function') return;
    await message.reply({
      content,
      allowedMentions: { parse: [] }
    }).catch((err) => {
      logger.error?.('Discord reply failed:', err.message);
    });
  }

  async function handleMessage(message) {
    if (!message || message.author?.bot) return { handled: false };

    if (parseResetPasswordCommand(message.content)) {
      if (!message.guildId) {
        await safeReply(message, 'Run `!resetadminpassword` inside your Discord server so admin permissions can be verified.');
        return { handled: true, ok: false, reason: 'dm_not_allowed' };
      }
      if (cleanAllowedGuild && message.guildId !== cleanAllowedGuild) {
        return { handled: true, ok: false, reason: 'guild_not_allowed' };
      }
      if (!isAuthorized(message)) {
        await safeReply(message, 'Only server administrators (Manage Server permission) can reset the admin password.');
        return { handled: true, ok: false, reason: 'unauthorized' };
      }
      if (typeof onRequestPasswordReset !== 'function') {
        await safeReply(message, 'Password reset is not enabled on this server.');
        return { handled: true, ok: false, reason: 'not_configured' };
      }
      const issued = onRequestPasswordReset();
      if (!issued || !issued.ok) {
        const msg = issued?.reason === 'env_managed'
          ? 'The admin password is managed by `ADMIN_PASSWORD` in server secrets. Update it there to reset.'
          : 'Could not generate a password reset code.';
        await safeReply(message, msg);
        return { handled: true, ok: false, reason: issued?.reason || 'reset_unavailable' };
      }
      if (typeof message.author?.send !== 'function') {
        await safeReply(message, 'Could not send you a DM. Check your Discord privacy settings.');
        return { handled: true, ok: false, reason: 'dm_failed' };
      }
      const base = String(appBaseUrl || '').replace(/\/+$/, '');
      const resetPath = base ? `${base}/beta?admin_reset=1` : '/beta?admin_reset=1';
      try {
        await message.author.send({
          content: [
            'Here is your one-time SpeedPL admin password reset code (expires in ' + issued.expiresInMinutes + ' minutes):',
            '`' + issued.code + '`',
            'Open `' + resetPath + '` and enter this code to set a new admin password.'
          ].join('\n'),
          allowedMentions: { parse: [] }
        });
        await safeReply(message, 'Sent a one-time reset code to your DMs.');
        return { handled: true, ok: true };
      } catch (err) {
        await safeReply(message, 'I could not DM you the reset code. Enable DMs from this server and try again.');
        return { handled: true, ok: false, reason: 'dm_blocked' };
      }
    }

    const removeCmd = parseRemoveReviewCommand(message.content);
    if (removeCmd.matched) {
      if (!message.guildId) {
        await safeReply(message, 'Use `!removereview <review_id>` inside your Discord server.');
        return { handled: true, ok: false, reason: 'dm_not_allowed' };
      }
      if (cleanAllowedGuild && message.guildId !== cleanAllowedGuild) {
        return { handled: true, ok: false, reason: 'guild_not_allowed' };
      }
      if (!isAuthorized(message)) {
        await safeReply(message, 'Only server administrators (Manage Server permission) can remove reviews.');
        return { handled: true, ok: false, reason: 'unauthorized' };
      }
      if (!removeCmd.reviewId) {
        await safeReply(message, 'Usage: `!removereview <review_id>` (copy the ID from the feedback embed footer).');
        return { handled: true, ok: false, reason: 'invalid_review_id' };
      }
      if (typeof onRemoveReview !== 'function') {
        await safeReply(message, 'Review removal is not enabled on this server.');
        return { handled: true, ok: false, reason: 'not_configured' };
      }
      try {
        const result = await onRemoveReview(removeCmd.reviewId);
        if (!result || !result.deleted) {
          await safeReply(message, `No review found with ID \`${removeCmd.reviewId}\`.`);
          return { handled: true, ok: false, reason: 'not_found' };
        }
        await safeReply(message, `Removed beta review \`${removeCmd.reviewId}\`.`);
        return { handled: true, ok: true, reviewId: removeCmd.reviewId };
      } catch (err) {
        await safeReply(message, 'Could not remove that review.');
        return { handled: true, ok: false, reason: 'remove_failed' };
      }
    }

    const parsed = parseSetChannelCommand(message.content);
    if (!parsed.matched) return { handled: false };

    if (!message.guildId) {
      await safeReply(message, 'Use `!setchannel <channel_id>` inside your Discord server.');
      return { handled: true, ok: false, reason: 'dm_not_allowed' };
    }

    if (cleanAllowedGuild && message.guildId !== cleanAllowedGuild) {
      return { handled: true, ok: false, reason: 'guild_not_allowed' };
    }

    if (!isAuthorized(message)) {
      await safeReply(message, 'Only server administrators (Manage Server permission) can update the feedback channel.');
      return { handled: true, ok: false, reason: 'unauthorized' };
    }

    if (!parsed.channelId) {
      await safeReply(message, 'Usage: `!setchannel <channel_id>` (17–20 digit Discord channel ID or #channel mention).');
      return { handled: true, ok: false, reason: 'invalid_channel_id' };
    }

    let channel = null;
    try {
      channel = await client?.channels?.fetch(parsed.channelId);
    } catch (err) {
      channel = null;
    }

    if (!channel) {
      await safeReply(message, 'Could not find that channel. Make sure the ID is valid and the bot has access to it.');
      return { handled: true, ok: false, reason: 'channel_not_found' };
    }

    if (channel.guildId !== message.guildId) {
      await safeReply(message, 'Please choose a channel belonging to this Discord server.');
      return { handled: true, ok: false, reason: 'wrong_guild' };
    }

    const isText = typeof channel.isTextBased === 'function' ? channel.isTextBased() : false;
    if (!isText || typeof channel.send !== 'function') {
      await safeReply(message, 'That channel does not support text messages. Choose a standard text channel.');
      return { handled: true, ok: false, reason: 'not_text_channel' };
    }

    configuredChannelId = parsed.channelId;
    configuredGuildId = message.guildId;
    await writeSetting(SETTING_CHANNEL_KEY, configuredChannelId);
    await writeSetting(SETTING_GUILD_KEY, configuredGuildId);

    await safeReply(message, `SpeedPL beta feedback will now be sent to <#${configuredChannelId}>.`);
    return { handled: true, ok: true, channelId: configuredChannelId, guildId: configuredGuildId };
  }

  async function sendFeedback(feedback) {
    if (!configuredChannelId) {
      return { sent: false, reason: 'no_channel_configured' };
    }
    if (!client || !ready) {
      return { sent: false, reason: 'bot_not_ready' };
    }
    try {
      const channel = await client.channels.fetch(configuredChannelId);
      if (!channel || typeof channel.isTextBased !== 'function' || !channel.isTextBased() || typeof channel.send !== 'function') {
        return { sent: false, reason: 'invalid_channel' };
      }
      if (cleanAllowedGuild && channel.guildId && channel.guildId !== cleanAllowedGuild) {
        return { sent: false, reason: 'guild_mismatch' };
      }
      if (configuredGuildId && channel.guildId && channel.guildId !== configuredGuildId) {
        return { sent: false, reason: 'guild_mismatch' };
      }
      await channel.send({
        embeds: [buildFeedbackEmbed(feedback)],
        allowedMentions: { parse: [] }
      });
      return { sent: true, channelId: configuredChannelId };
    } catch (err) {
      logger.error?.('Discord feedback send failed:', err.message);
      return { sent: false, reason: 'send_failed' };
    }
  }

  async function start() {
    if (!cleanToken) {
      return { started: false, reason: 'missing_token' };
    }
    if (starting) return starting;
    if (client && ready) return { started: true, alreadyRunning: true };

    starting = (async () => {
      await hydrateConfig();
      client = clientFactory();

      client.on(Events.ClientReady, (c) => {
        ready = true;
        const tag = c?.user?.tag || 'Discord Bot';
        logger.log?.(`SpeedPL Discord feedback bot ready as ${tag}`);
      });

      client.on(Events.MessageCreate, (message) => {
        handleMessage(message).catch((err) => {
          logger.error?.('Discord command error:', err.message);
        });
      });

      client.on(Events.Error, (err) => {
        logger.error?.('Discord client error:', err?.message || 'unknown');
      });

      try {
        await client.login(cleanToken);
        return { started: true };
      } catch (err) {
        ready = false;
        logger.error?.('Discord bot login failed:', err.message);
        return { started: false, reason: 'login_failed' };
      } finally {
        starting = null;
      }
    })();

    return starting;
  }

  async function stop() {
    ready = false;
    if (client && typeof client.destroy === 'function') {
      await client.destroy();
    }
    client = null;
  }

  function getConfiguredChannel() {
    return {
      channelId: configuredChannelId || null,
      guildId: configuredGuildId || null
    };
  }

  function getStatus() {
    return {
      configured: Boolean(cleanToken),
      connected: ready,
      channelConfigured: Boolean(configuredChannelId)
    };
  }

  return {
    start,
    stop,
    hydrateConfig,
    handleMessage,
    sendFeedback,
    getConfiguredChannel,
    getStatus,
    _setClientForTest(mockClient, isReady = true) {
      client = mockClient;
      ready = Boolean(isReady);
    }
  };
}

module.exports = {
  isValidSnowflake,
  parseAdminUserIds,
  parseSetChannelCommand,
  parseRemoveReviewCommand,
  parseResetPasswordCommand,
  buildFeedbackEmbed,
  formatFeatureLabel,
  createDiscordFeedbackBot
};
