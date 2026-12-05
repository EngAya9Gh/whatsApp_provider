// The QR numbers' WhatsApp work: linking (connect / disconnect / QR), groups and sending. Every call names the
// company and, after its own arguments, the number (channel id): one of the company's QR numbers
// (qr.numbers.js). A send without a number goes from the company's default number.
const sessionManager = require('./session.manager');
const qrNumbers = require('./qr.numbers');
const logger = require('../../utils/logger');
const { generateWAMessageFromContent, proto, prepareWAMessageMedia } = require('@whiskeysockets/baileys');

const prisma = require('../../config/prisma');

function formatPhoneOrGroup(phone) {
  if (!phone) return phone;
  let formatted = phone.toString().trim();
  if (formatted.endsWith('@g.us') || formatted.endsWith('@s.whatsapp.net')) {
    return formatted;
  }
  if (formatted.includes('-')) {
    return formatted.replace(/[^0-9-]/g, '') + '@g.us';
  }
  return formatted.replace(/[^0-9]/g, '') + '@s.whatsapp.net';
}

class WhatsAppService {
  /** The number's socket: the named number of this company, or its default number */
  async _sock(tenantId, channelId = null) {
    let id = channelId ? String(channelId) : null;
    if (id) {
      const owner = sessionManager.tenantOf(id) || (await qrNumbers.get(tenantId, id).catch(() => null))?.tenantId;
      if (owner !== tenantId) throw { status: 404, message: 'QR number not found' };
    } else {
      id = (await qrNumbers.defaultNumber(tenantId))?.id || null;
    }
    const sock = id ? sessionManager.getSession(id) : null;
    if (!sock) throw { status: 400, message: 'WhatsApp session is not connected' };
    return sock;
  }

  /**
   * Starts linking the number: a new session, whose QR goes to the QR page (and to `by`, the employee linking
   * it from their panel). A phone already linked on it is logged out first.
   */
  async connect(tenantId, channelId, { by = null } = {}) {
    const number = await qrNumbers.get(tenantId, channelId);
    await sessionManager.deleteSession(number.id);
    await qrNumbers.patchSettings(number.id, { linkingBy: by || null, error: null });
    await prisma.whatsAppChannel.update({ where: { id: number.id }, data: { status: 'CONNECTING' } });
    await qrNumbers.summarize(tenantId);
    await new Promise(r => setTimeout(r, 1000));
    await sessionManager.createSession(number.id);
    return { channelId: number.id, status: 'CONNECTING' };
  }

  /** Logs the number's phone out; the number stays on the account */
  async disconnect(tenantId, channelId) {
    const number = await qrNumbers.get(tenantId, channelId);
    await sessionManager.deleteSession(number.id);
    return { channelId: number.id, status: 'DISCONNECTED' };
  }

  async getQr(tenantId, channelId) {
    const number = await qrNumbers.get(tenantId, channelId);
    return sessionManager.getQr(number.id) || null;
  }

  /** The account's summary (every number: qr.numbers summarize), or one number's state */
  async getStatus(tenantId, channelId = null) {
    if (channelId) {
      const number = await qrNumbers.get(tenantId, channelId);
      return { channelId: number.id, sessionStatus: number.status, whatsappPhone: number.phoneNumber || null };
    }
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { sessionStatus: true, whatsappPhone: true }
    });
    return tenant;
  }

  async getGroups(tenantId, channelId = null) {
    const sock = await this._sock(tenantId, channelId);

    try {
      const groups = await sock.groupFetchAllParticipating();
      return Object.values(groups).map(g => ({
        id: g.id,
        name: g.subject,
        participantsCount: g.participants?.length || g.size,
        creation: g.creation
      }));
    } catch (error) {
      logger.error(`Failed to fetch groups for tenant ${tenantId}`, error);
      throw { status: 500, message: 'Failed to fetch WhatsApp groups' };
    }
  }

  async sendTextMessage(tenantId, phone, text, channelId = null) {
    const sock = await this._sock(tenantId, channelId);

    const formattedPhone = formatPhoneOrGroup(phone);

    try {
      // Small delay to simulate human typing and prevent bans
      await sock.presenceSubscribe(formattedPhone);
      await sock.sendPresenceUpdate('composing', formattedPhone);
      await new Promise(resolve => setTimeout(resolve, 1500));
      await sock.sendPresenceUpdate('paused', formattedPhone);

      const result = await sock.sendMessage(formattedPhone, { text });
      
      try {
        const webhookService = require('../webhook/webhook.service');
        webhookService.dispatchClientSync(tenantId, phone);
      } catch(e) {}
      
      return result;
    } catch (error) {
      logger.error(`Failed to send message for tenant ${tenantId}`, error);
      throw { status: 500, message: 'Failed to send message via WhatsApp' };
    }
  }

  async sendMediaMessage(tenantId, phone, type, url, caption, mimetype, fileName, channelId = null) {
    const sock = await this._sock(tenantId, channelId);

    const formattedPhone = formatPhoneOrGroup(phone);

    try {
      await sock.presenceSubscribe(formattedPhone);
      await sock.sendPresenceUpdate('composing', formattedPhone);
      await new Promise(resolve => setTimeout(resolve, 1500));
      await sock.sendPresenceUpdate('paused', formattedPhone);

      let messagePayload = {};
      if (type === 'image') {
        messagePayload = { 
          image: Buffer.isBuffer(url) ? url : { url }, 
          caption: caption || '' 
        };
        if (mimetype) messagePayload.mimetype = mimetype;
      } else if (type === 'pdf') {
        messagePayload = { 
          document: Buffer.isBuffer(url) ? url : { url }, 
          mimetype: mimetype || 'application/pdf', 
          fileName: fileName || 'document.pdf', 
          caption: caption || '' 
        };
      } else {
        throw new Error('Unsupported media type');
      }

      const result = await sock.sendMessage(formattedPhone, messagePayload);
      try {
        const webhookService = require('../webhook/webhook.service');
        webhookService.dispatchClientSync(tenantId, phone);
      } catch(e) {}
      return result;
    } catch (error) {
      logger.error(`Failed to send media for tenant ${tenantId}: ${error.message || error}`);
      throw { status: 500, message: `Failed to send media via WhatsApp: ${error.message || error}` };
    }
  }
  async sendButtons(tenantId, phone, text, buttons, imageBuffer, channelId = null) {
    const sock = await this._sock(tenantId, channelId);

    const formattedPhone = formatPhoneOrGroup(phone);

    try {
      await sock.presenceSubscribe(formattedPhone);
      await sock.sendPresenceUpdate('composing', formattedPhone);
      await new Promise(resolve => setTimeout(resolve, 1200));
      await sock.sendPresenceUpdate('paused', formattedPhone);

      const templateButtons = buttons.map((btn, i) => {
        if (btn.type === 'url' || btn.url) {
          return { index: i + 1, urlButton: { displayText: btn.text, url: btn.url } };
        }
        return { index: i + 1, quickReplyButton: { displayText: btn.text, id: btn.id || `btn_${i}` } };
      });

      let imageMessage;
      if (imageBuffer) {
        const media = await prepareWAMessageMedia({ image: imageBuffer }, { upload: sock.waUploadToServer });
        imageMessage = media.imageMessage;
      }

      const templateMessage = {
        hydratedTemplate: {
          hydratedContentText: text || ' ',
          hydratedFooterText: ' ',
          hydratedButtons: templateButtons
        }
      };
      
      if (imageMessage) {
        templateMessage.hydratedTemplate.imageMessage = imageMessage;
      }

      const messageContent = {
        templateMessage
      };

      const waMsg = generateWAMessageFromContent(formattedPhone, messageContent, { userJid: sock.user.id });
      const result = await sock.relayMessage(formattedPhone, waMsg.message, { messageId: waMsg.key.id });

      return result;
    } catch (error) {
      logger.error(`Failed to send buttons message for tenant ${tenantId}: ${error.message}`);
      throw { status: 500, message: `Failed to send buttons message: ${error.message}` };
    }
  }

  async sendList(tenantId, phone, title, body, buttonText, sections, channelId = null) {
    const sock = await this._sock(tenantId, channelId);

    const formattedPhone = formatPhoneOrGroup(phone);

    try {
      await sock.presenceSubscribe(formattedPhone);
      await sock.sendPresenceUpdate('composing', formattedPhone);
      await new Promise(resolve => setTimeout(resolve, 1200));
      await sock.sendPresenceUpdate('paused', formattedPhone);

      const listSections = sections.map((sec) => ({
        title: sec.title,
        rows: sec.rows.map(r => ({
          id: r.rowId || r.id || `row_${Date.now()}_${Math.random()}`,
          title: r.title,
          description: r.description || ''
        }))
      }));

      const messageContent = {
        viewOnceMessage: {
          message: {
            messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
            interactiveMessage: proto.Message.InteractiveMessage.create({
              body: proto.Message.InteractiveMessage.Body.create({ text: body || ' ' }),
              footer: proto.Message.InteractiveMessage.Footer.create({ text: ' ' }),
              header: proto.Message.InteractiveMessage.Header.create({ title: title || ' ', subtitle: ' ', hasMediaAttachment: false }),
              nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                buttons: [
                  {
                    name: "single_select",
                    buttonParamsJson: JSON.stringify({
                      title: buttonText || "Options",
                      sections: listSections
                    })
                  }
                ]
              })
            })
          }
        }
      };

      const waMsg = generateWAMessageFromContent(formattedPhone, messageContent, { userJid: sock.user.id });
      const result = await sock.relayMessage(formattedPhone, waMsg.message, { messageId: waMsg.key.id });

      return result;
    } catch (error) {
      logger.error(`Failed to send list message for tenant ${tenantId}: ${error.message}`);
      throw { status: 500, message: `Failed to send list message: ${error.message}` };
    }
  }

  async sendLocation(tenantId, phone, latitude, longitude, name, address, channelId = null) {
    const sock = await this._sock(tenantId, channelId);

    const formattedPhone = formatPhoneOrGroup(phone);

    try {
      await sock.presenceSubscribe(formattedPhone);
      await sock.sendPresenceUpdate('composing', formattedPhone);
      await new Promise(resolve => setTimeout(resolve, 800));
      await sock.sendPresenceUpdate('paused', formattedPhone);

      const result = await sock.sendMessage(formattedPhone, {
        location: {
          degreesLatitude: parseFloat(latitude),
          degreesLongitude: parseFloat(longitude),
          name: name || '',
          address: address || ''
        }
      });
      try {
        const webhookService = require('../webhook/webhook.service');
        webhookService.dispatchClientSync(tenantId, phone);
      } catch(e) {}
      return result;
    } catch (error) {
      logger.error(`Failed to send location for tenant ${tenantId}: ${error.message}`);
      throw { status: 500, message: `Failed to send location: ${error.message}` };
    }
  }
}

const service = new WhatsAppService();

// In a process that does not hold the sessions (PROCESS_ROLE=api with QR_SESSIONS=remote) every call on
// them runs in the sessions process (session.rpc.js). getStatus reads the database and stays local.
const { runsSessions } = require('../../config/processRole');
if (!runsSessions) {
  const sessionRpc = require('./session.rpc');
  for (const method of ['connect', 'disconnect', 'getQr', 'getGroups', 'sendTextMessage', 'sendMediaMessage', 'sendButtons', 'sendList', 'sendLocation']) {
    service[method] = (...args) => sessionRpc.call(method, args);
  }
}

module.exports = service;
