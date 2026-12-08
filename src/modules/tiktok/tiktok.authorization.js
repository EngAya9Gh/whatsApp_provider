// Where a TikTok channel's authorization stands. TikTok's refresh token lasts a year from the business's
// approval (refresh_token_expires_in; renewing the access token gives a new refresh token with the same end
// date), and then the business has to approve our app again. Kept in the channel's settings:
//   refreshExpiresAt: when the authorization ends (ISO date)
//   reconnect: { reason, at, detail }, set when it ended or TikTok refused to renew it:
//     reason EXPIRED: the end date passed (or no refresh token)
//     reason REFUSED: TikTok refused the renewal (approval removed, or the token is no longer valid)
// Connecting the account again replaces the settings and clears it (social.service _upsert).
const DAY_MS = 24 * 60 * 60 * 1000;
const WARN_DAYS = 14;

const settingsOf = (settings) => (settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {});

/**
 * → { state, expiresAt, daysLeft, reason }
 *   state OK | EXPIRING (ends within 14 days: approve again before) | RECONNECT (ended: approve again)
 */
function authorizationOf(settings, now = Date.now()) {
  const s = settingsOf(settings);
  const end = s.refreshExpiresAt ? new Date(s.refreshExpiresAt) : null;
  const expiresAt = end && !Number.isNaN(end.getTime()) ? end : null;
  const ended = !!expiresAt && expiresAt.getTime() <= now;
  const daysLeft = expiresAt ? Math.max(0, Math.ceil((expiresAt.getTime() - now) / DAY_MS)) : null;
  const reconnect = !!s.reconnect || ended;
  return {
    state: reconnect ? 'RECONNECT' : daysLeft !== null && daysLeft <= WARN_DAYS ? 'EXPIRING' : 'OK',
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    daysLeft,
    reason: reconnect ? (s.reconnect?.reason || 'EXPIRED') : null
  };
}

/** A TikTok channel whose authorization ended does not work */
const needsReconnect = (channel) => channel?.providerType === 'TIKTOK' && authorizationOf(channel.settings).state === 'RECONNECT';

module.exports = { WARN_DAYS, settingsOf, authorizationOf, needsReconnect };
