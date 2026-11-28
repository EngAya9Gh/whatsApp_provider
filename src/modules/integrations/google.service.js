// A team member's Google account, for the Live Chat "Meeting" quick action: Wakeel creates the meeting in
// their Google Calendar with a Google Meet link, and the link goes to the customer.
//
// Connecting: the member clicks "Connect Google", approves on Google's page (a popup), and Google sends them
// back to the dashboard page /google-connected with a one-time code; the dashboard hands the code to
// POST /api/v1/integrations/google/connect/finish. The refresh token is kept encrypted; the access token
// (1 hour) is renewed right before it is needed. Each person connects their own account.
//
// Server settings (Google Cloud console › APIs & Services):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET — an OAuth client of type "Web application", Calendar API enabled
//   GOOGLE_REDIRECT_URL (optional) — defaults to APP_URL/google-connected; must be listed in the client's
//                                     "Authorized redirect URIs" exactly
const crypto = require('crypto');
const axios = require('axios');
const logger = require('../../utils/logger');
const secretBox = require('../../utils/secretBox');
const MemberIntegration = require('../../models/mongo/MemberIntegration');

const SCOPE_CALENDAR = 'https://www.googleapis.com/auth/calendar.events';
const SCOPES = ['openid', 'email', SCOPE_CALENDAR];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const STATE_TTL_S = 15 * 60;
const RENEW_BEFORE_MS = 2 * 60 * 1000;

const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });
const reconnect = (why) => httpError(409, `${why} Connect your Google account again.`, 'GOOGLE_RECONNECT');
const googleText = (err) => err.response?.data?.error_description || err.response?.data?.error?.message || err.response?.data?.error || err.message;

const configured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
const redirectUrl = () => process.env.GOOGLE_REDIRECT_URL || `${String(process.env.APP_URL || '').replace(/\/+$/, '')}/google-connected`;

// Who started each connect (the state Google echoes back), kept 15 minutes
const memory = new Map();
async function keepState(state, owner) {
  const { redisClient } = require('../../config/redis');
  if (redisClient.status === 'ready') return redisClient.set(`google:connect:${state}`, owner, 'EX', STATE_TTL_S);
  memory.set(state, { owner, until: Date.now() + STATE_TTL_S * 1000 });
}
async function takeState(state) {
  const { redisClient } = require('../../config/redis');
  if (redisClient.status === 'ready') {
    const key = `google:connect:${state}`;
    const owner = await redisClient.get(key);
    if (owner) await redisClient.del(key);
    return owner;
  }
  const hit = memory.get(state);
  memory.delete(state);
  return hit && hit.until > Date.now() ? hit.owner : null;
}

const ownerOf = (tenantId, memberKey) => `${tenantId}:${memberKey}`;

/** The e-mail in Google's ID token (received straight from Google's token endpoint, so not re-verified) */
function emailOf(idToken) {
  try {
    return JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8')).email || null;
  } catch {
    return null;
  }
}

const tokenRequest = (fields, http) => http.post(TOKEN_URL, new URLSearchParams({
  client_id: process.env.GOOGLE_CLIENT_ID,
  client_secret: process.env.GOOGLE_CLIENT_SECRET,
  ...fields
}).toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 });

class GoogleService {
  constructor({ http = axios } = {}) {
    this.http = http;
  }

  async status(tenantId, memberKey) {
    const doc = memberKey ? await MemberIntegration.findOne({ tenantId, memberKey }).lean() : null;
    return { available: configured(), connected: !!doc?.google, email: doc?.google?.email || null };
  }

  /** Step 1: Google's page where the member allows Wakeel to add meetings to their calendar */
  async connectUrl(tenantId, memberKey) {
    if (!configured()) throw httpError(503, 'Google is not set up on this server yet', 'NOT_CONFIGURED');
    const state = crypto.randomBytes(16).toString('hex');
    await keepState(state, ownerOf(tenantId, memberKey));
    const params = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      redirect_uri: redirectUrl(),
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent', // always returns a refresh token, also when the account was connected before
      include_granted_scopes: 'true',
      state
    });
    return { url: `${AUTH_URL}?${params}` };
  }

  /** Step 2: back from Google with ?code=…&state=… → the member's connection */
  async finishConnect(tenantId, memberKey, { code, state } = {}) {
    if (!code || !state) throw httpError(400, 'Missing the Google authorization code');
    const owner = await takeState(String(state));
    if (!owner || owner !== ownerOf(tenantId, memberKey)) {
      throw httpError(400, 'This Google authorization expired or was started from another account. Connect again.', 'SESSION_EXPIRED');
    }

    let t;
    try {
      t = (await tokenRequest({ code: String(code), redirect_uri: redirectUrl(), grant_type: 'authorization_code' }, this.http)).data;
    } catch (err) {
      logger.error(`[Google] Authorization failed: ${googleText(err)}`);
      throw httpError(400, `Google did not accept the authorization: ${googleText(err)}`);
    }
    // Google lets people untick the calendar on its page
    if (!String(t.scope || '').split(' ').includes(SCOPE_CALENDAR)) {
      throw httpError(400, 'Wakeel needs access to your Google Calendar to create meetings. Connect again and keep the calendar option ticked.', 'GOOGLE_SCOPE_MISSING');
    }
    if (!t.refresh_token) throw httpError(400, 'Google did not give a lasting authorization. Connect again.');

    const email = emailOf(t.id_token);
    await MemberIntegration.updateOne({ tenantId, memberKey }, {
      $set: {
        google: {
          email,
          refreshToken: secretBox.seal(t.refresh_token),
          accessToken: t.access_token ? secretBox.seal(t.access_token) : null,
          expiresAt: new Date(Date.now() + (Number(t.expires_in) || 3600) * 1000),
          connectedAt: new Date()
        }
      }
    }, { upsert: true });
    logger.info(`[Google] Member ${memberKey} of tenant ${tenantId} connected Google`);
    return { connected: true, email };
  }

  async disconnect(tenantId, memberKey) {
    const doc = await MemberIntegration.findOne({ tenantId, memberKey }).lean();
    if (doc?.google?.refreshToken) {
      try {
        await this.http.post(REVOKE_URL, new URLSearchParams({ token: secretBox.open(doc.google.refreshToken) }).toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000
        });
      } catch (err) {
        logger.warn(`[Google] Could not revoke the token of ${memberKey}: ${googleText(err)}`); // removed here anyway
      }
    }
    await MemberIntegration.updateOne({ tenantId, memberKey }, { $unset: { google: 1 } });
    return { connected: false };
  }

  /** A valid access token for the member, renewed when it is about to expire */
  async accessToken(tenantId, memberKey, { force = false } = {}) {
    const doc = await MemberIntegration.findOne({ tenantId, memberKey }).lean();
    if (!doc?.google) throw httpError(409, 'Connect your Google account first.', 'GOOGLE_NOT_CONNECTED');
    const g = doc.google;
    if (!force && g.accessToken && g.expiresAt && new Date(g.expiresAt).getTime() - Date.now() > RENEW_BEFORE_MS) {
      try { return secretBox.open(g.accessToken); } catch { /* renewed below */ }
    }

    let refreshToken;
    try {
      refreshToken = secretBox.open(g.refreshToken);
    } catch {
      await MemberIntegration.updateOne({ tenantId, memberKey }, { $unset: { google: 1 } });
      throw reconnect('The saved Google authorization can no longer be read.');
    }
    let t;
    try {
      t = (await tokenRequest({ refresh_token: refreshToken, grant_type: 'refresh_token' }, this.http)).data;
    } catch (err) {
      // invalid_grant: the person removed Wakeel from their Google account, changed their password…
      if (err.response?.data?.error === 'invalid_grant') {
        await MemberIntegration.updateOne({ tenantId, memberKey }, { $unset: { google: 1 } });
        throw reconnect('Google ended the authorization.');
      }
      throw httpError(502, `Google is not answering: ${googleText(err)}`, 'GOOGLE_UNAVAILABLE');
    }
    await MemberIntegration.updateOne({ tenantId, memberKey }, {
      $set: {
        'google.accessToken': secretBox.seal(t.access_token),
        'google.expiresAt': new Date(Date.now() + (Number(t.expires_in) || 3600) * 1000)
      }
    });
    return t.access_token;
  }

  /**
   * A meeting in the member's Google Calendar with a Google Meet link.
   * { title, start: Date, end: Date, timeZone, description, attendeeEmail } → { url, eventUrl }
   * With attendeeEmail Google also e-mails the customer an invitation.
   */
  async createMeet(tenantId, memberKey, { title, start, end, timeZone, description, attendeeEmail }) {
    const event = {
      summary: title,
      description,
      start: { dateTime: start.toISOString(), timeZone },
      end: { dateTime: end.toISOString(), timeZone },
      conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } }
    };
    if (attendeeEmail) event.attendees = [{ email: attendeeEmail }];
    const query = `conferenceDataVersion=1&sendUpdates=${attendeeEmail ? 'all' : 'none'}`;

    const call = async (method, url, data, retried = false) => {
      const token = await this.accessToken(tenantId, memberKey, { force: retried });
      try {
        return (await this.http.request({ method, url, data, headers: { Authorization: `Bearer ${token}` }, timeout: 15000 })).data;
      } catch (err) {
        if (err.response?.status === 401 && !retried) return call(method, url, data, true);
        if (err.response?.status === 403 && /insufficient|scope/i.test(googleText(err))) throw reconnect('Wakeel is not allowed to use your calendar.');
        throw httpError(err.response?.status === 400 ? 400 : 502, `Google Calendar refused the meeting: ${googleText(err)}`, 'GOOGLE_CALENDAR_ERROR');
      }
    };

    let created = await call('post', `${EVENTS_URL}?${query}`, event);
    // Google usually adds the Meet link at once; when the conference is still being set up, ask again
    for (let i = 0; i < 3 && !meetLink(created); i++) {
      await new Promise(r => setTimeout(r, 800));
      created = await call('get', `${EVENTS_URL}/${encodeURIComponent(created.id)}`);
    }
    const url = meetLink(created);
    if (!url) throw httpError(502, 'Google created the event but no Meet link yet. Try again in a moment.', 'GOOGLE_MEET_PENDING');
    return { url, eventUrl: created.htmlLink || null };
  }
}

function meetLink(event) {
  return event?.hangoutLink || event?.conferenceData?.entryPoints?.find(e => e.entryPointType === 'video')?.uri || null;
}

module.exports = new GoogleService();
module.exports.GoogleService = GoogleService;
module.exports.configured = configured;
module.exports.redirectUrl = redirectUrl;
