// Quick actions of the Live Chat composer: a team member sends more than text to the customer.
//   interactive.options → a question with buttons (a list when there are more than the channel draws)
//   interactive.link    → a message with one button that opens a link (a meeting, a payment page…)
//   location            → a place: a map pin on WhatsApp, a Google Maps link on the other channels
// outboundShape() checks what the dashboard sent and describes the message to send and to keep; the
// sending itself goes through chat.service sendMessage, like any reply a person writes (reply window,
// ticket claim, first response time).
const crypto = require('crypto');
const axios = require('axios');

const BODY_MAX = 1024; // WhatsApp's limit for the text of an interactive message
const BUTTON_MAX = 20; // WhatsApp and Messenger cut button titles at 20 characters
const LIST_LABEL_MAX = 20;

const bad = (message) => ({ status: 400, code: 'INVALID_QUICK_ACTION', message });
const text = (v) => (typeof v === 'string' ? v.trim() : '');

function httpUrl(value) {
  try {
    const url = new URL(text(value));
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

const mapsUrl = (p) => `https://maps.google.com/?q=${p.latitude},${p.longitude}`;

/** The text kept in the conversation (and sent where a map pin cannot be) for a place */
const locationText = (p) => ['📍 ' + (p.name || 'Location'), p.address, mapsUrl(p)].filter(Boolean).join('\n');

function place(value) {
  const latitude = Number(value?.latitude);
  const longitude = Number(value?.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    throw bad('The location needs a latitude (-90 to 90) and a longitude (-180 to 180)');
  }
  return {
    latitude: Math.round(latitude * 1e6) / 1e6,
    longitude: Math.round(longitude * 1e6) / 1e6,
    name: text(value.name).slice(0, 100) || null,
    address: text(value.address).slice(0, 200) || null
  };
}

/**
 * What a quick action sends, or null for a plain message. caps = capabilitiesOf(channel).
 * → { kind: 'options' | 'link' | 'location', type, content, interactive?, location?, buttonLabel? }
 */
function outboundShape(payload, caps) {
  if (payload?.location) {
    const p = place(payload.location);
    return { kind: 'location', type: 'LOCATION', content: locationText(p), location: p };
  }
  const it = payload?.interactive;
  if (!it) return null;

  const body = text(it.body);
  if (!body) throw bad('Write the message text');
  if (body.length > BODY_MAX) throw bad(`The message text can have up to ${BODY_MAX} characters`);

  if (it.link) {
    const url = httpUrl(it.link.url);
    const label = text(it.link.text);
    if (!url) throw bad('The link must start with http:// or https://');
    if (!label || label.length > BUTTON_MAX) throw bad(`The button text needs 1 to ${BUTTON_MAX} characters`);
    return { kind: 'link', type: 'INTERACTIVE', content: `${body}\n🔗 ${label}: ${url}`, interactive: { body, link: { text: label, url } } };
  }

  const titles = Array.isArray(it.options) ? it.options.map(o => text(typeof o === 'string' ? o : o?.title)).filter(Boolean) : [];
  if (titles.length < 1) throw bad('Add at least one button');
  if (titles.some(t => t.length > BUTTON_MAX)) throw bad(`Each button can have up to ${BUTTON_MAX} characters`);
  if (new Set(titles).size !== titles.length) throw bad('Two buttons have the same text');
  const max = Math.max(caps.replyButtons || 0, caps.listRows || 0);
  if (titles.length > max) throw bad(`This channel shows up to ${max} choices`);
  const asList = titles.length > (caps.replyButtons || 0);
  const buttonLabel = asList ? (text(it.buttonLabel) || 'Choose').slice(0, LIST_LABEL_MAX) : null;
  // Ids only need to be unique: the customer's tap comes back as the button's title
  const tag = crypto.randomBytes(4).toString('hex');
  const options = titles.map((title, i) => ({ id: `ask_${tag}_${i + 1}`, title }));
  return {
    kind: 'options',
    type: 'INTERACTIVE',
    content: [body, ...titles.map(t => `• ${t}`)].join('\n'),
    interactive: { body, options },
    buttonLabel
  };
}

/** Sends the shaped quick action on the conversation's channel (channel.sender) */
function deliver(sender, channel, to, shape, opts) {
  if (shape.kind === 'location') return sender.sendLocation(channel, to, shape.location, opts);
  const { body } = shape.interactive;
  if (shape.kind === 'link') return sender.sendLinkButton(channel, to, body, shape.interactive.link.text, shape.interactive.link.url, opts);
  const buttons = shape.interactive.options.map(o => ({ id: o.id, text: o.title }));
  if (!shape.buttonLabel) return sender.sendButtons(channel, to, body, buttons, opts);
  return sender.sendList(channel, to, null, body, shape.buttonLabel, [{ title: shape.buttonLabel, rows: shape.interactive.options }], opts);
}

// ─── Places from a Google Maps link ──────────────────────────────────────────────────────────────

const COORDS = '(-?\\d{1,2}(?:\\.\\d+)?)\\s*,\\s*(-?\\d{1,3}(?:\\.\\d+)?)';

/** { latitude, longitude, name } from a Google Maps address, or from "24.71, 46.67"; null when it has none */
function placeFromText(input) {
  let value = text(input);
  try { value = decodeURIComponent(value); } catch { /* keep as is */ }
  const pin = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(value); // the place itself
  const query = new RegExp(`[?&](?:q|query|ll|destination|daddr|center)=(?:loc:)?${COORDS}`).exec(value);
  const at = new RegExp(`@${COORDS}`).exec(value); // the map's center
  const plain = new RegExp(`^${COORDS}$`).exec(value);
  const hit = pin || query || at || plain;
  if (!hit) return null;
  const latitude = Number(hit[1]);
  const longitude = Number(hit[2]);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const named = /\/maps\/place\/([^/@?]+)/.exec(value);
  return { latitude, longitude, name: named ? named[1].replace(/\+/g, ' ').trim().slice(0, 100) : null };
}

const SHORT_HOSTS = ['maps.app.goo.gl', 'goo.gl'];
const isGoogleHost = (host) => SHORT_HOSTS.includes(host) || /(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host);

/**
 * A place from what a team member pasted: a Google Maps link (short maps.app.goo.gl links are followed,
 * only through Google's own addresses) or coordinates.
 */
async function resolvePlace(input, { http = axios } = {}) {
  const direct = placeFromText(input);
  if (direct) return direct;
  let url = httpUrl(input);
  if (!url || !SHORT_HOSTS.includes(new URL(url).hostname)) throw bad('Paste a Google Maps link or coordinates such as 24.7136, 46.6753');
  for (let hop = 0; hop < 5; hop++) {
    const res = await http.get(url, { maxRedirects: 0, timeout: 5000, validateStatus: (s) => s >= 200 && s < 400, responseType: 'text' });
    const next = res.headers?.location;
    if (!next) break;
    url = new URL(next, url).toString();
    if (!isGoogleHost(new URL(url).hostname)) break;
    const found = placeFromText(url);
    if (found) return found;
  }
  throw bad('This link has no coordinates. Open the place in Google Maps, then copy the address bar link or the coordinates');
}

module.exports = { outboundShape, deliver, locationText, mapsUrl, place, placeFromText, resolvePlace, httpUrl };
