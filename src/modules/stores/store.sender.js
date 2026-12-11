// Sends a connected store's message to its customer, from the number the merchant chose (stores/store.settings):
//   Meta (official) number → a WhatsApp template made from the merchant's text, sent once Meta approves it
//                            (the first message of a conversation must be a template). The answer to a
//                            customer who just wrote (an order confirmed) is a plain text: the 24-hour window
//                            is open then.
//   QR number              → the text as it is. The cash-on-delivery question asks for 1 or 2 instead of buttons.
// Every message shows in Live Chat (Meta numbers), and counts in the plan's messages like any other.
const crypto = require('crypto');
const prisma = require('../../config/prisma');
const logger = require('../../utils/logger');
const StoreConnection = require('../../models/mongo/StoreConnection');
const { fill, toTemplate, DEFAULTS } = require('./store.settings');

const LANGUAGE = 'ar';
const COD_BUTTONS = ['تأكيد الطلب', 'إلغاء الطلب'];
const QR_COD_HINT = '\n\nللتأكيد أرسل 1، وللإلغاء أرسل 2';
const RECHECK_MS = 10 * 60 * 1000;
// Marketing messages need the customer's agreement (Meta's rules); the rest are about the customer's own order
const MARKETING = (key) => key.startsWith('cart:') || key === 'review';

/** The merchant's text for one message key */
function textOf(settings, key) {
  const s = settings || DEFAULTS;
  if (key === 'orderCreated') return s.orderCreated?.text;
  if (key.startsWith('status:')) return s.statuses?.[key.slice(7)]?.text;
  if (key === 'cod') return s.cod?.text;
  if (key === 'cod:confirmed') return s.cod?.confirmedText;
  if (key === 'cod:canceled') return s.cod?.canceledText;
  if (key.startsWith('cart:')) return s.carts?.steps?.[Number(key.slice(5))]?.text;
  if (key === 'review') return s.review?.text;
  return null;
}

/** The template a message key needs on a Meta number: its name follows its text, so a changed text is a new template */
function templateDefinition(key, text) {
  const { body, slots, example } = toTemplate(text);
  const buttons = key === 'cod' ? COD_BUTTONS : [];
  const category = MARKETING(key) ? 'MARKETING' : 'UTILITY';
  const hash = crypto.createHash('sha256').update(JSON.stringify([body, buttons, category])).digest('hex').slice(0, 8);
  const name = `wakeel_${key.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}_${hash}`;
  return { name, hash, body, slots, example, buttons, category };
}

/** The number messages go from, if it is still the account's and can send */
async function senderChannel(connection) {
  const id = connection.settings?.channelId;
  if (!id || !connection.tenantId) return null;
  const channel = await prisma.whatsAppChannel.findFirst({ where: { id: String(id), tenantId: connection.tenantId } });
  return channel && ['META_CLOUD', 'BAILEYS'].includes(channel.providerType) ? channel : null;
}

/**
 * The approved template for a message key on this Meta number, made (or asked about again) when needed.
 * Returns { name, status, slots, buttons } — status other than APPROVED means it cannot be sent yet.
 */
async function ensureTemplate(connection, channel, key) {
  const text = textOf(connection.settings, key);
  if (!text) return { status: 'NO_TEXT' };
  const def = templateDefinition(key, text);
  const known = connection.templates?.[key];
  const metaTemplates = require('../meta/meta.template.service');
  let state = known && known.hash === def.hash && known.channelId === channel.id ? { ...known } : null;

  try {
    if (!state) {
      const components = [{ type: 'BODY', text: def.body, ...(def.example.length && { example: { body_text: [def.example] } }) }];
      if (def.buttons.length) components.push({ type: 'BUTTONS', buttons: def.buttons.map(t => ({ type: 'QUICK_REPLY', text: t })) });
      let created;
      try {
        created = await metaTemplates.createTemplate(channel, { name: def.name, language: LANGUAGE, category: def.category, components, allow_category_change: true });
      } catch (err) {
        // Made before (same text): look it up instead
        const found = await metaTemplates.listTemplates(channel, { name: def.name }).catch(() => null);
        const row = (found?.data || []).find(t => t.name === def.name);
        if (!row) throw err;
        created = row;
      }
      state = { name: def.name, hash: def.hash, channelId: channel.id, id: created.id || null, status: created.status || 'PENDING', checkedAt: new Date(), reason: null };
    } else if (state.status !== 'APPROVED' && state.id && Date.now() - new Date(state.checkedAt || 0).getTime() > RECHECK_MS) {
      const fresh = await metaTemplates.getTemplateById(channel, state.id);
      state = { ...state, status: fresh.status || state.status, reason: fresh.rejected_reason || null, checkedAt: new Date() };
    }
  } catch (err) {
    const why = err?.error?.error_user_msg || err?.error?.message || err?.message || 'Meta refused the template';
    logger.warn(`[Stores] Template ${def.name} for ${connection.platform}:${connection.merchantId}: ${why}`);
    state = { name: def.name, hash: def.hash, channelId: channel.id, id: null, status: 'FAILED', reason: String(why).slice(0, 300), checkedAt: new Date() };
  }
  await StoreConnection.updateOne({ _id: connection._id }, { $set: { [`templates.${key}`]: state } });
  if (connection.templates) connection.templates[key] = state;
  return { ...state, slots: def.slots, buttons: def.buttons };
}

/** The templates of every message the merchant switched on, made now on a Meta number (Meta approves them meanwhile) */
async function prepareTemplates(connection) {
  const channel = await senderChannel(connection);
  if (!channel || channel.providerType !== 'META_CLOUD') return {};
  const s = connection.settings || {};
  const keys = [];
  if (s.orderCreated?.enabled) keys.push('orderCreated');
  for (const [k, v] of Object.entries(s.statuses || {})) if (v?.enabled) keys.push(`status:${k}`);
  if (s.cod?.enabled) keys.push('cod');
  if (s.carts?.enabled) (s.carts.steps || []).forEach((_, i) => keys.push(`cart:${i}`));
  if (s.review?.enabled) keys.push('review');
  const out = {};
  for (const key of keys) out[key] = (await ensureTemplate(connection, channel, key)).status;
  return out;
}

/**
 * Sends one message. key: orderCreated | status:<slot> | cod | cod:confirmed | cod:canceled | cart:<n> | review.
 * values: the slots ({name}, {order}…). cod: { orderId } puts the order on the buttons.
 * reply: true for an answer inside the 24-hour window (plain text on a Meta number too).
 * Returns { sent: true, channelId } or { sent: false, reason }. Never throws.
 */
async function send(connection, key, phone, values, { orderId = null, reply = false } = {}) {
  try {
    if (!phone) return { sent: false, reason: 'NO_PHONE' };
    const channel = await senderChannel(connection);
    if (!channel) return { sent: false, reason: 'NO_NUMBER' };
    const text = textOf(connection.settings, key);
    if (!text) return { sent: false, reason: 'NO_TEXT' };
    const filled = fill(text, values);
    const messageService = require('../message/message.service');

    if (channel.providerType === 'BAILEYS' || reply) {
      const body = key === 'cod' && channel.providerType === 'BAILEYS' ? `${filled}${QR_COD_HINT}` : filled;
      await messageService.sendCustomMessage(connection.tenantId, phone, body, channel.id, { record: true });
      return { sent: true, channelId: channel.id };
    }

    const template = await ensureTemplate(connection, channel, key);
    if (template.status !== 'APPROVED') return { sent: false, reason: `TEMPLATE_${template.status}`, detail: template.reason || null };
    const components = [];
    if (template.slots.length) {
      // Meta refuses an empty parameter: a slot with no value becomes a dash
      components.push({ type: 'body', parameters: template.slots.map(s => ({ type: 'text', text: String(values[s] ?? '').trim() || '-' })) });
    }
    if (key === 'cod') {
      ['yes', 'no'].forEach((answer, index) => components.push({
        type: 'button', sub_type: 'quick_reply', index: String(index),
        parameters: [{ type: 'payload', payload: `STORE:${connection._id}:cod:${answer}:${orderId}` }]
      }));
    }
    await messageService.sendMetaTemplate(connection.tenantId, phone, template.name, LANGUAGE, components, channel.id, { record: true, previewText: filled });
    return { sent: true, channelId: channel.id };
  } catch (err) {
    const why = err?.message || err?.error?.message || 'Sending failed';
    logger.warn(`[Stores] ${key} to ${phone} for ${connection.platform}:${connection.merchantId}: ${why}`);
    return { sent: false, reason: 'SEND_FAILED', detail: String(why).slice(0, 300) };
  }
}

module.exports = { send, ensureTemplate, prepareTemplates, templateDefinition, textOf, senderChannel, COD_BUTTONS, QR_COD_HINT, MARKETING };
