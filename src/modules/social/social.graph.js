// Graph API calls for Instagram and Messenger channels (Messenger Platform). Pages are connected with the
// platform's own Meta app through Facebook Login for Business; the page access token (never expires when
// it comes from a long-lived user token) is kept on the channel (metaAccessToken).
const axios = require('axios');

const VERSION = process.env.GRAPH_API_VERSION || 'v21.0';
const GRAPH = `https://graph.facebook.com/${VERSION}`;
const appId = () => process.env.META_FB_APP_ID;
const appSecret = () => process.env.META_APP_SECRET;

/** The one-time code from the login popup → a user access token. A code that the JavaScript SDK issued is
 *  tied to the SDK's own redirect address, which Graph accepts as an empty redirect_uri. */
async function exchangeCode(code) {
  const params = { client_id: appId(), client_secret: appSecret(), code };
  try {
    const res = await axios.get(`${GRAPH}/oauth/access_token`, { params, timeout: 20000 });
    return res.data.access_token;
  } catch (err) {
    if (!/redirect_uri/i.test(err.response?.data?.error?.message || '')) throw err;
    const res = await axios.get(`${GRAPH}/oauth/access_token`, { params: { ...params, redirect_uri: '' }, timeout: 20000 });
    return res.data.access_token;
  }
}

/** A user token from the login popup is only taken when Meta confirms it was issued to our app */
async function checkUserToken(userToken) {
  const res = await axios.get(`${GRAPH}/debug_token`, { params: { input_token: userToken, access_token: `${appId()}|${appSecret()}` }, timeout: 20000 });
  const d = res.data?.data || {};
  if (!d.is_valid || String(d.app_id) !== String(appId())) throw Object.assign(new Error('This Facebook login was not made for this app'), { status: 400 });
  return userToken;
}

/** A long-lived user token, so the page tokens taken from it do not expire */
async function longLived(userToken) {
  const res = await axios.get(`${GRAPH}/oauth/access_token`, {
    params: { grant_type: 'fb_exchange_token', client_id: appId(), client_secret: appSecret(), fb_exchange_token: userToken },
    timeout: 20000
  });
  return res.data.access_token || userToken;
}

/** The Facebook Pages the person shared, with their token and linked Instagram professional account */
async function listPages(userToken) {
  const pages = [];
  let url = `${GRAPH}/me/accounts`;
  let params = { fields: 'id,name,access_token,picture{url},instagram_business_account{id,username,profile_picture_url}', limit: 100, access_token: userToken };
  for (let i = 0; url && i < 5; i++) {
    const res = await axios.get(url, { params, timeout: 20000 });
    for (const p of res.data.data || []) {
      pages.push({
        id: String(p.id),
        name: p.name,
        token: p.access_token,
        picture: p.picture?.data?.url || null,
        instagram: p.instagram_business_account
          ? { id: String(p.instagram_business_account.id), username: p.instagram_business_account.username || '', picture: p.instagram_business_account.profile_picture_url || null }
          : null
      });
    }
    url = res.data.paging?.next || null;
    params = undefined; // the next link carries its own query
  }
  return pages;
}

/** Our app receives the page's messages (Messenger, and Instagram through the linked page) */
async function subscribePage(pageId, pageToken) {
  await axios.post(`${GRAPH}/${pageId}/subscribed_apps`, null, {
    params: { subscribed_fields: 'messages,messaging_postbacks', access_token: pageToken },
    timeout: 20000
  });
}

async function unsubscribePage(pageId, pageToken) {
  await axios.delete(`${GRAPH}/${pageId}/subscribed_apps`, { params: { access_token: pageToken }, timeout: 20000 });
}

/** Name and picture of the person writing (Messenger needs "Business Asset User Profile Access") */
async function profile(channel, customerId) {
  const fields = channel.providerType === 'INSTAGRAM' ? 'name,username,profile_pic' : 'first_name,last_name,profile_pic';
  const res = await axios.get(`${GRAPH}/${customerId}`, { params: { fields, access_token: channel.metaAccessToken }, timeout: 10000 });
  const d = res.data || {};
  const name = d.name || [d.first_name, d.last_name].filter(Boolean).join(' ') || d.username || null;
  return { name, username: d.username || null, avatarUrl: d.profile_pic || null };
}

/**
 * Send API (works for Messenger and for Instagram with the linked page's token). A reply inside the 24h
 * window is a RESPONSE; a person's reply after it carries the HUMAN_AGENT tag (Meta: up to 7 days, needs
 * the app's Human Agent feature).
 */
/**
 * Meta's refusal of a message → { status, code, message, error } with Meta's own words, so Live Chat can say
 * why instead of "Request failed with status code 400":
 *   SOCIAL_NOT_APPROVED     the app may reply only to people with a role on it until App Review grants
 *                           Advanced Access to pages_messaging / instagram_manage_messages
 *   REPLY_WINDOW_CLOSED     outside the 24h window
 *   SOCIAL_USER_UNAVAILABLE the person cannot receive messages (blocked the page, account gone…)
 *   SOCIAL_RECONNECT        the page token no longer works: connect the page again
 *   SOCIAL_SEND_FAILED      anything else
 */
function sendError(err) {
  const e = err?.response?.data?.error;
  if (!e) return err;
  const text = String(e.message || '');
  let code = 'SOCIAL_SEND_FAILED';
  if (e.code === 190) code = 'SOCIAL_RECONNECT';
  else if (/outside of allowed window/i.test(text) || [2018278, 2534022].includes(e.error_subcode)) code = 'REPLY_WINDOW_CLOSED';
  else if (e.code === 551 || [2018001, 2018108, 2534014].includes(e.error_subcode)) code = 'SOCIAL_USER_UNAVAILABLE';
  else if ([3, 10, 200].includes(e.code) || /permission|capability|advanced access/i.test(text)) code = 'SOCIAL_NOT_APPROVED';
  return { status: 400, code, message: text || 'Meta refused the message', error: e };
}

async function send(channel, recipientId, message, { humanAgent = false } = {}) {
  const kind = humanAgent ? { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' } : { messaging_type: 'RESPONSE' };
  try {
    const res = await axios.post(`${GRAPH}/me/messages`, { recipient: { id: recipientId }, ...kind, message }, {
      params: { access_token: channel.metaAccessToken },
      timeout: 20000
    });
    return res.data;
  } catch (err) {
    throw sendError(err);
  }
}

module.exports = { GRAPH, exchangeCode, checkUserToken, longLived, listPages, subscribePage, unsubscribePage, profile, send, sendError };
