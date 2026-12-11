const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers, fetchLatestWaWebVersion, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const pino = require('pino');
const fs = require('fs');
const path = require('path');
const logger = require('../../utils/logger');
const socketService = require('../../services/socket.service');

const prisma = require('../../config/prisma');
const qrNumbers = require('./qr.numbers');
const qrPacer = require('./qr.pacer');
const qrEvents = require('../events/qr.events');
// One folder per QR number: sessions/<channel id> (accounts from before several numbers had sessions/<tenant id>,
// moved by migrateLegacySessions)
const SESSIONS_DIR = process.env.WA_SESSIONS_DIR || path.join(__dirname, '../../../sessions');

// Ensure sessions directory exists
if (!fs.existsSync(SESSIONS_DIR)) {
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
}

// WhatsApp refuses a client that announces an outdated WhatsApp Web version: the connection closes with
// 405 "Connection Failure" before any QR, so the dashboard waits forever. The version built into Baileys
// goes stale within weeks, so every session announces the current one: WA_WEB_VERSION (e.g. 2,3000,1056491763)
// when set, otherwise asked from web.whatsapp.com (then Baileys' repository), kept 6 hours and asked again
// after a 405. When nothing answers, Baileys' own version is used.
const WA_VERSION_TTL_MS = 6 * 60 * 60 * 1000;
const CONNECTION_FAILURE = 405;
// Asked by WhatsApp right after a scan (and now and then): a new connection at once, not a failed attempt
const RESTART_REQUIRED = 515;
// A linked number whose connection closed tries again and again, waiting longer each time (3 s, 10 s, 30 s,
// 1 min, 2 min, then every 5 min), ±20 % so numbers that dropped together do not all knock at the same moment.
// QR_RECONNECT_DELAYS_MS (e.g. 3000,10000,30000) replaces the steps.
const RECONNECT_DELAYS_MS = (() => {
  const steps = String(process.env.QR_RECONNECT_DELAYS_MS || '3000,10000,30000,60000,120000,300000').split(',').map(Number).filter(n => Number.isFinite(n) && n >= 0);
  return steps.length ? steps : [3000];
})();
const reconnectDelay = (attempt) => Math.round(RECONNECT_DELAYS_MS[Math.min(Math.max(attempt, 1), RECONNECT_DELAYS_MS.length) - 1] * (0.8 + Math.random() * 0.4));
// After this many failed attempts in a row the dashboard shows the number disconnected (error CONNECTION_LOST).
// Its session is kept and the attempts go on until it opens, is logged out from the phone, banned or unlinked:
// a network outage must never cost the customer a new scan.
const LOST_AFTER_ATTEMPTS = Math.max(1, Number(process.env.QR_LOST_AFTER_ATTEMPTS) || 3);
const waVersion = { value: null, at: 0 };
// A keyword auto-reply goes once to the same chat for the same rule within this time: two bots answering each
// other, or a customer repeating the keyword, must not turn into a stream of messages from the number
const AUTO_REPLY_COOLDOWN_MS = Number(process.env.QR_AUTOREPLY_COOLDOWN_MS || 60000);
// Chats that are not one person: groups, status updates, broadcast lists, channels. No auto-replies there.
const NOT_A_PERSON = /@(g\.us|broadcast|newsletter)$/;
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const withTimeout = (promise, ms) => Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(null), ms))]);

async function currentWaVersion({ refresh = false } = {}) {
  const fromEnv = String(process.env.WA_WEB_VERSION || '').split(',').map(Number);
  if (fromEnv.length === 3 && fromEnv.every(n => Number.isInteger(n) && n >= 0)) return fromEnv;
  if (!refresh && waVersion.value && Date.now() - waVersion.at < WA_VERSION_TTL_MS) return waVersion.value;
  for (const ask of [
    () => fetchLatestWaWebVersion({ signal: AbortSignal.timeout(8000) }),
    () => withTimeout(fetchLatestBaileysVersion(), 8000)
  ]) {
    try {
      const found = await ask();
      if (found?.isLatest && Array.isArray(found.version)) {
        if (String(found.version) !== String(waVersion.value)) logger.info(`[WhatsApp QR] Announcing WhatsApp Web version ${found.version.join('.')}`);
        waVersion.value = found.version;
        waVersion.at = Date.now();
        return found.version;
      }
    } catch (err) {
      logger.warn(`[WhatsApp QR] Could not read the current WhatsApp Web version: ${err.message}`);
    }
  }
  return waVersion.value || undefined; // undefined: Baileys' own
}

// Every QR number of every company is one Baileys socket here, keyed by its channel id (qr.numbers.js).
class SessionManager {
  constructor() {
    this.sessions = new Map(); // channelId -> sock
    this.qrs = new Map(); // channelId -> latest qr
    this.reconnectAttempts = new Map(); // channelId -> failed attempts in a row
    this.reconnectTimers = new Map(); // channelId -> the next attempt (cancelled when the number is unlinked)
    this.lostSince = new Map(); // channelId -> when the connection of a linked number closed (first of a series)
    this.tenants = new Map(); // channelId -> tenantId of a session held here
    this.autoReplied = new Map(); // "channel|chat|rule" -> when that auto-reply went (AUTO_REPLY_COOLDOWN_MS)
    // Dashboard events (the QR, connection status, button replies) go through socket.service: this
    // process's Socket.io server, or Redis when the sessions run in their own process (PROCESS_ROLE=sessions)
    this.io = { to: (room) => ({ emit: (event, data) => socketService.emitToRoom(room, event, data) }) };
  }

  _channel(channelId) {
    return prisma.whatsAppChannel.findUnique({
      where: { id: String(channelId) },
      select: { id: true, tenantId: true, providerType: true, status: true, phoneNumber: true, settings: true }
    });
  }

  /**
   * Tells the dashboards about a number. The state goes to the whole company, the QR (it links a phone to the
   * account) only to the QR page (tenant_X:settings); both also go to the employee linking it from their panel.
   */
  _notify(tenantId, channelId, event, data, linkingBy = null) {
    if (!this.io) return;
    const payload = { channelId, ...data };
    this.io.to(event === 'qr' ? `tenant_${tenantId}:settings` : `tenant_${tenantId}`).emit(event, payload);
    if (linkingBy) this.io.to(socketService.memberRoom(tenantId, linkingBy)).emit(event, payload);
  }

  /** Saves a number's state, then the account's summary */
  async _setStatus(tenantId, channelId, { status, phone, error } = {}) {
    const row = await this._channel(channelId).catch(() => null);
    if (row && row.status !== qrNumbers.REMOVED) {
      await prisma.whatsAppChannel.update({
        where: { id: row.id },
        data: {
          status,
          ...(phone !== undefined && { phoneNumber: phone }),
          ...(error !== undefined && { settings: { ...qrNumbers.settingsOf(row), error } })
        }
      }).catch(err => logger.error(`[WhatsApp QR] Could not save the state of number ${channelId}: ${err.message}`));
    }
    await qrNumbers.summarize(tenantId).catch(() => {});
  }

  /**
   * The daily limit of a number grows over the first two weeks of a newly linked phone (qr.pacer.js). Kept in
   * the number's settings: linkedPhone, linkedAt (null: the phone was already working on this number before
   * the warm-up existed, so it gets the full limit).
   */
  async _warmUp(channelId, phone) {
    const row = await this._channel(channelId).catch(() => null);
    if (!row) return;
    const s = qrNumbers.settingsOf(row);
    let linkedAt = s.linkedAt || null;
    if (s.linkedPhone !== phone) {
      const known = !s.linkedPhone && row.phoneNumber === phone;
      linkedAt = known ? null : new Date().toISOString();
      await qrNumbers.patchSettings(row.id, { linkedPhone: phone, linkedAt })
        .catch(err => logger.warn(`[WhatsApp QR] Warm-up of number ${channelId} not saved: ${err.message}`));
    }
    qrPacer.setLinkedAt(channelId, linkedAt);
  }

  /** The auto-reply in the message log: the number's statistics then show everything it sent (not billed) */
  _logAutoReply(tenantId, channelId, phone, status, errorMessage = null) {
    prisma.messageLog.create({
      data: { tenantId, channelId, phone, messageType: 'AUTO_REPLY', status, ...(errorMessage && { errorMessage: String(errorMessage).slice(0, 500) }) }
    }).catch(err => logger.warn(`[AutoResponder] Reply to ${phone} not logged: ${err.message}`));
  }

  /** May this rule auto-reply in this chat now? (once per AUTO_REPLY_COOLDOWN_MS) */
  _mayAutoReply(channelId, chatJid, ruleId) {
    const key = `${channelId}|${chatJid}|${ruleId}`;
    const now = Date.now();
    if (now - (this.autoReplied.get(key) || 0) < AUTO_REPLY_COOLDOWN_MS) return false;
    if (this.autoReplied.size > 5000) {
      for (const [k, at] of this.autoReplied) if (now - at >= AUTO_REPLY_COOLDOWN_MS) this.autoReplied.delete(k);
    }
    this.autoReplied.set(key, now);
    return true;
  }

  _trash(sessionPath, label) {
    if (!fs.existsSync(sessionPath)) return;
    // Renamed first, deleted a moment later: a new link of the same number can start at once
    const trashPath = `${sessionPath}_trash_${label}${Date.now()}`;
    try {
      fs.renameSync(sessionPath, trashPath);
      setTimeout(() => {
        if (fs.existsSync(trashPath)) {
          try { fs.rmSync(trashPath, { recursive: true, force: true }); } catch (e) {}
        }
      }, 2000);
    } catch (err) {
      logger.error(`Failed to move session to trash: ${err.message}`);
      try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch (e) {}
    }
  }

  /** The next attempt to connect the number, in `ms` (a pending one is replaced) */
  _scheduleReconnect(channelId, ms) {
    clearTimeout(this.reconnectTimers.get(channelId));
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(channelId);
      this.createSession(channelId).catch(err => {
        // Removed from the account meanwhile: nothing to reconnect
        if (err?.status === 404) {
          this.reconnectAttempts.delete(channelId);
          this.lostSince.delete(channelId);
          return;
        }
        // The database or the disk failed this time: the attempts must not stop for that
        const attempts = (this.reconnectAttempts.get(channelId) || 0) + 1;
        this.reconnectAttempts.set(channelId, attempts);
        logger.warn(`[WhatsApp QR] Number ${channelId} not reconnected (attempt ${attempts}): ${err?.message || err}`);
        this._scheduleReconnect(channelId, reconnectDelay(attempts));
      });
    }, ms);
    this.reconnectTimers.set(channelId, timer);
  }

  async createSession(channelId) {
    channelId = String(channelId);
    if (this.sessions.has(channelId)) {
      return this.sessions.get(channelId);
    }
    const channel = await this._channel(channelId);
    if (!channel || channel.providerType !== qrNumbers.PROVIDER || channel.status === qrNumbers.REMOVED) {
      throw { status: 404, message: 'QR number not found' };
    }
    const tenantId = channel.tenantId;
    const linkingBy = qrNumbers.settingsOf(channel).linkingBy || null;

    const sessionPath = path.join(SESSIONS_DIR, channelId);
    let state, saveCreds;
    try {
      const auth = await useMultiFileAuthState(sessionPath);
      state = auth.state;
      saveCreds = auth.saveCreds;
    } catch (err) {
      logger.warn(`Corrupt session for number ${channelId}, deleting...`);
      fs.rmSync(sessionPath, { recursive: true, force: true });
      const auth = await useMultiFileAuthState(sessionPath);
      state = auth.state;
      saveCreds = auth.saveCreds;
    }

    // A phone is linked on this session (its scan succeeded once): such a session is never thrown away for a
    // connection that fails, only when the phone logs it out or WhatsApp bans the number
    const isLinked = () => Boolean(state?.creds?.me?.id || state?.creds?.registered);

    // Baileys' own logs: warnings and errors only (info prints every frame, and the QR, into the pm2 logs)
    const baileysLogger = pino({ level: process.env.BAILEYS_LOG_LEVEL || 'warn' });
    const version = await currentWaVersion();

    // Another call may have created it while the version was being asked
    if (this.sessions.has(channelId)) return this.sessions.get(channelId);

    const sock = makeWASocket({
      ...(version && { version }),
      auth: state,
      logger: baileysLogger,
      browser: ['Ubuntu', 'Chrome', '120.0.6099.109'],
      connectTimeoutMs: 60000,
      keepAliveIntervalMs: 25000,
      qrTimeout: 40000,
      // Not "online" for as long as we are connected (Baileys' default): a number online around the clock does
      // not look like a person, and the phone stops getting notifications while another device is online
      markOnlineOnConnect: false
    });

    this.sessions.set(channelId, sock);
    this.tenants.set(channelId, tenantId);

    sock.ev.on('creds.update', saveCreds);

    // A reply belongs to the campaigns this number sent (and those from before numbers were kept apart)
    const campaignScope = { tenantId, OR: [{ channelId }, { channelId: null }] };

    // Listen for incoming messages (button replies, list replies, etc.)
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        if (!msg.message) continue;
        // Some users reply using @lid, their real number is in remoteJidAlt
        const senderPhone = (msg.key.remoteJidAlt || msg.key.remoteJid || '').replace(/@.*$/, '');

        // Sync contact to CRM for both incoming and outgoing messages
        try {
          const webhookService = require('../webhook/webhook.service');
          webhookService.dispatchClientSync(tenantId, senderPhone, msg.pushName || 'WhatsApp Lead');
        } catch (e) {}

        // If the message was sent by us (outgoing), skip button replies and auto-responders
        if (msg.key.fromMe) continue;

        // Signed webhooks: message.received (QR numbers have no Live Chat, so it leaves from here)
        require('../webhooks/webhook.events').qrMessageReceived(tenantId, msg, channelId)
          .catch(e => logger.warn(`[Webhooks] QR message.received: ${e.message}`));

        // "1" / "2" answering a connected store's cash-on-delivery question (modules/stores): nothing else answers it
        const plainText = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
        if (plainText && plainText.trim().length <= 12) {
          const storeReply = await require('../stores/store.service').fromQrText(tenantId, channelId, senderPhone, plainText)
            .catch(e => { logger.warn(`[Stores] QR answer: ${e.message}`); return { handled: false }; });
          if (storeReply.handled) continue;
        }

        // Button Reply
        const btnReply = msg.message?.buttonsResponseMessage;
        if (btnReply) {
          logger.info(`[Button Reply] Tenant ${tenantId} | Number ${channelId} | Phone: ${senderPhone} | Button: ${btnReply.selectedDisplayText}`);
          try {
            // Find matching campaign target
            const target = await prisma.campaignTarget.findFirst({
              where: { phone: senderPhone, campaign: campaignScope },
              include: { campaign: true },
              orderBy: { campaign: { createdAt: 'desc' } }
            });
            if (target) {
              await prisma.buttonInteraction.create({
                data: {
                  campaignId: target.campaignId,
                  campaignTargetId: target.id,
                  tenantId,
                  phone: senderPhone,
                  buttonId: btnReply.selectedButtonId || '',
                  buttonText: btnReply.selectedDisplayText || '',
                  interactionType: 'BUTTON'
                }
              });
              // Emit to dashboard via Socket.IO
              if (this.io) {
                this.io.to(`tenant_${tenantId}`).emit('button_interaction', {
                  channelId,
                  campaignId: target.campaignId,
                  phone: senderPhone,
                  buttonText: btnReply.selectedDisplayText,
                  buttonId: btnReply.selectedButtonId,
                  type: 'BUTTON'
                });
              }
            }
          } catch (err) {
            logger.error(`[Button Reply] Error saving interaction: ${err.message}`);
          }
        }

        // List Reply
        const listReply = msg.message?.listResponseMessage;
        if (listReply) {
          logger.info(`[List Reply] Tenant ${tenantId} | Number ${channelId} | Phone: ${senderPhone} | Item: ${listReply.title}`);
          try {
            const target = await prisma.campaignTarget.findFirst({
              where: { phone: senderPhone, campaign: campaignScope },
              include: { campaign: true },
              orderBy: { campaign: { createdAt: 'desc' } }
            });
            if (target) {
              await prisma.buttonInteraction.create({
                data: {
                  campaignId: target.campaignId,
                  campaignTargetId: target.id,
                  tenantId,
                  phone: senderPhone,
                  buttonId: listReply.singleSelectReply?.selectedRowId || '',
                  buttonText: listReply.title || '',
                  interactionType: 'LIST'
                }
              });
              if (this.io) {
                this.io.to(`tenant_${tenantId}`).emit('button_interaction', {
                  channelId,
                  campaignId: target.campaignId,
                  phone: senderPhone,
                  buttonText: listReply.title,
                  buttonId: listReply.singleSelectReply?.selectedRowId,
                  type: 'LIST'
                });
              }
            }
          } catch (err) {
            logger.error(`[List Reply] Error saving interaction: ${err.message}`);
          }
        }
        
        // Auto Responder (Chatbot) Logic
        try {
          const incomingText = msg.message?.conversation || 
                               msg.message?.extendedTextMessage?.text || 
                               btnReply?.selectedDisplayText || 
                               listReply?.title || '';

          if (incomingText) {
            
            // --- Campaign Text Reply Tracking ---
            try {
              // Find the most recent campaign target for this phone
              const target = await prisma.campaignTarget.findFirst({
                where: {
                  phone: senderPhone,
                  campaign: campaignScope
                },
                include: { campaign: true },
                orderBy: { campaign: { createdAt: 'desc' } }
              });

              if (target && target.campaign) {
                const campaign = target.campaign;
                const now = new Date();
                let isActiveCampaign = true;

                if (campaign.startDate && now < new Date(campaign.startDate)) {
                  isActiveCampaign = false;
                  logger.info(`[Text Reply] Campaign ${campaign.id} not started yet.`);
                }
                if (campaign.endDate && now > new Date(campaign.endDate)) {
                  isActiveCampaign = false;
                  logger.info(`[Text Reply] Campaign ${campaign.id} already ended.`);
                }

                if (isActiveCampaign) {
                  // Ensure we don't log the exact same text reply twice for the same campaign to avoid spam
                  const existingInteraction = await prisma.buttonInteraction.findFirst({
                    where: {
                      campaignId: target.campaignId,
                      phone: senderPhone,
                      buttonText: incomingText,
                      interactionType: 'TEXT_REPLY'
                    }
                  });

                  if (!existingInteraction) {
                    await prisma.buttonInteraction.create({
                      data: {
                        campaignId: target.campaignId,
                        campaignTargetId: target.id,
                        tenantId,
                        phone: senderPhone,
                        buttonId: 'TEXT',
                        buttonText: incomingText,
                        interactionType: 'TEXT_REPLY'
                      }
                    });
                    logger.info(`[Text Reply] Logged text reply from ${senderPhone} for Campaign ${target.campaignId}: "${incomingText}"`);
                  } else {
                    logger.info(`[Text Reply] Duplicate reply from ${senderPhone} for Campaign ${target.campaignId} ignored.`);
                  }
                }
              } else {
                logger.info(`[Text Reply] No campaign target found for ${senderPhone}.`);
                // Let's log the full message payload to see where the real phone number is hidden
                logger.info(`[Debug] Full msg payload for ${senderPhone}: ${JSON.stringify(msg)}`);
              }
            } catch (trackErr) {
              logger.error(`[Text Reply Tracking] Error: ${trackErr.message}`);
            }
            // --- End Campaign Text Reply Tracking ---

            const target = await prisma.campaignTarget.findFirst({
              where: {
                phone: { contains: senderPhone },
                campaign: campaignScope
              },
              orderBy: { id: 'desc' }
            });

            // The QR bot's rules only (rules of Meta numbers have a channel), and only in a chat with one person
            const chatJid = msg.key.remoteJid || '';
            const rules = NOT_A_PERSON.test(chatJid) ? [] : await prisma.autoResponder.findMany({
              where: { tenantId, isActive: true, channelId: null }
            });

            const applicableRules = rules.filter(rule => {
              if (!rule.campaignId) return true;
              return target && target.campaignId === rule.campaignId;
            }).sort((a, b) => {
              if (a.campaignId && !b.campaignId) return -1;
              if (!a.campaignId && b.campaignId) return 1;
              return 0;
            });

            for (const rule of applicableRules) {
              const textLower = incomingText.trim().toLowerCase();
              const keywordLower = rule.keyword.trim().toLowerCase();
              let isMatch = false;

              // Validate expiration dates
              const now = new Date();
              if (rule.startDate && now < new Date(rule.startDate)) {
                continue; // Not started yet
              }
              if (rule.endDate && now > new Date(rule.endDate)) {
                continue; // Expired
              }

              if (rule.matchType === 'EXACT' && textLower === keywordLower) {
                isMatch = true;
              } else if (rule.matchType === 'CONTAINS' && textLower.includes(keywordLower)) {
                isMatch = true;
              }

              if (isMatch) {
                logger.info(`[AutoResponder] Matched rule ${rule.id} for ${senderPhone}`);
                
                const payload = {};
                if (rule.responseType === 'TEXT') {
                  payload.text = rule.message || '';
                } else if (rule.responseType === 'IMAGE' || rule.responseType === 'PDF') {
                  const type = rule.responseType === 'IMAGE' ? 'image' : 'document';
                  const fs = require('fs');
                  if (rule.mediaPath && fs.existsSync(rule.mediaPath)) {
                    payload[type] = { url: rule.mediaPath };
                    if (rule.message) payload.caption = rule.message;
                    if (type === 'document') payload.mimetype = rule.mediaMime || 'application/pdf';
                  } else {
                    payload.text = rule.message || 'Media file is missing';
                  }
                } else if (rule.responseType === 'LOCATION') {
                  payload.location = {
                    degreesLatitude: rule.lat || 0,
                    degreesLongitude: rule.lng || 0,
                    name: rule.locationName || '',
                    address: rule.locationAddress || ''
                  };
                }
                
                if (Object.keys(payload).length > 0 && this._mayAutoReply(channelId, chatJid, rule.id)) {
                  // In the number's turn like every other message it sends (qr.pacer.js), after "typing…". Not
                  // awaited: a long line must not hold up the messages that arrive after this one.
                  qrPacer.run(channelId, async () => {
                    const live = this.sessions.get(channelId);
                    if (!live) throw new Error('the number is not connected');
                    await live.sendPresenceUpdate('composing', chatJid).catch(() => {});
                    await sleep(qrPacer.typingMs(payload.text || payload.caption || ''));
                    await live.sendPresenceUpdate('paused', chatJid).catch(() => {});
                    return live.sendMessage(chatJid, payload);
                  }, { tenantId }).then(() => {
                    this._logAutoReply(tenantId, channelId, senderPhone, 'SENT');
                    try {
                      require('../webhook/webhook.service').dispatchClientSync(tenantId, senderPhone);
                    } catch (e) {}
                  }).catch(err => {
                    logger.warn(`[AutoResponder] Reply to ${senderPhone} on number ${channelId} not sent: ${err.message}`);
                    this._logAutoReply(tenantId, channelId, senderPhone, 'FAILED', err.message);
                  });
                }
                break; // Stop after first match
              }
            }
          }
        } catch (err) {
          logger.error(`[AutoResponder] Error: ${err.message}`);
        }
      }
    });

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      // Events of a socket this number no longer uses (unlinked, or replaced by a new link) change nothing
      if (this.sessions.get(channelId) !== sock) return;

      if (qr) {
        this.qrs.set(channelId, qr);
        // The QR links a phone to this account: only the QR page (and the employee linking it) receive it
        this._notify(tenantId, channelId, 'qr', { qr }, linkingBy);
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const isLoggedOut = (lastDisconnect?.error instanceof Boom) ? statusCode === DisconnectReason.loggedOut : false;
        // 403: WhatsApp banned the phone. Reconnecting cannot help (and keeps knocking from a banned number)
        const isBanned = statusCode === DisconnectReason.forbidden;
        const shouldReconnect = !isLoggedOut && !isBanned;
        const linked = isLinked();
        const phone = sock.user?.id ? String(sock.user.id).split(':')[0] : null;
        const errorText = lastDisconnect?.error?.message || null;

        logger.warn(`Number ${channelId} (tenant ${tenantId}) connection closed. StatusCode: ${statusCode} | Error: ${errorText} | Linked: ${linked} | Reconnecting: ${shouldReconnect}`);
        // Refused for an outdated version: ask for the current one before the next attempt
        if (statusCode === CONNECTION_FAILURE) await currentWaVersion({ refresh: true });
        this.sessions.delete(channelId);

        if (shouldReconnect) {
          const attempts = (this.reconnectAttempts.get(channelId) || 0) + 1;
          this.reconnectAttempts.set(channelId, attempts);

          if (!linked) {
            // Waiting for a scan, and no QR came after 3 attempts: give up. The folder holds no phone yet
            if (attempts >= 3 && !this.qrs.get(channelId)) {
              logger.error(`Number ${channelId} failed to get QR after ${attempts} attempts. Marking DISCONNECTED.`);
              this.reconnectAttempts.delete(channelId);
              if (fs.existsSync(sessionPath)) {
                try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch (e) {}
              }
              await this._setStatus(tenantId, channelId, { status: 'DISCONNECTED' });
              this._notify(tenantId, channelId, 'status', { status: 'DISCONNECTED' }, linkingBy);
              qrEvents.linkFailed(tenantId, channelId, { code: statusCode, attempts });
              return;
            }
            this._scheduleReconnect(channelId, 3000);
            return;
          }

          // A linked phone: its session stays, and the attempts go on, waiting longer each time. A first 515
          // (asked right after a scan) is routine: at once, and not in the company's log
          if (!this.lostSince.has(channelId)) this.lostSince.set(channelId, Date.now());
          const routine = statusCode === RESTART_REQUIRED && attempts === 1;
          const wait = routine ? 0 : reconnectDelay(attempts);
          if (!routine) qrEvents.disconnected(tenantId, channelId, { code: statusCode, error: errorText, attempt: attempts, nextInMs: wait, phone });
          if (attempts === LOST_AFTER_ATTEMPTS) {
            logger.error(`Number ${channelId} (tenant ${tenantId}) not reconnected after ${attempts} attempts: shown disconnected, the attempts go on`);
            await this._setStatus(tenantId, channelId, { status: 'DISCONNECTED', error: 'CONNECTION_LOST' });
            this._notify(tenantId, channelId, 'status', { status: 'DISCONNECTED', error: 'CONNECTION_LOST' }, linkingBy);
            qrEvents.connectionLost(tenantId, channelId, { code: statusCode, attempts, phone });
          }
          this._scheduleReconnect(channelId, wait);
        } else {
          this.reconnectAttempts.delete(channelId);
          this.lostSince.delete(channelId);
          if (isBanned) {
            logger.error(`Number ${channelId} (tenant ${tenantId}) was banned by WhatsApp (403). Its campaigns are stopped.`);
            this._trash(sessionPath, 'banned_');
            await this._setStatus(tenantId, channelId, { status: 'DISCONNECTED', error: 'BANNED' });
            this._notify(tenantId, channelId, 'status', { status: 'DISCONNECTED', error: 'BANNED' }, linkingBy);
            qrEvents.banned(tenantId, channelId, { phone });
            await require('../campaign/campaign.service').stopNumberCampaigns(tenantId, channelId)
              .catch(err => logger.error(`[WhatsApp QR] Campaigns of banned number ${channelId} not stopped: ${err.message}`));
          } else {
            // Logged out: from the phone (Linked devices), or by WhatsApp
            logger.info(`Number ${channelId} (tenant ${tenantId}) logged out.`);
            this._trash(sessionPath, '');
            await this._setStatus(tenantId, channelId, { status: 'DISCONNECTED', error: 'LOGGED_OUT' });
            this._notify(tenantId, channelId, 'status', { status: 'DISCONNECTED', error: 'LOGGED_OUT' }, linkingBy);
            qrEvents.loggedOut(tenantId, channelId, { code: statusCode, error: errorText, phone });
          }
        }
      } else if (connection === 'open') {
        // What led here: a scan (its QR was shown), or a connection that closed and is back
        const scanned = this.qrs.has(channelId);
        const downSince = this.lostSince.get(channelId);
        const attempts = this.reconnectAttempts.get(channelId) || 0;
        this.reconnectAttempts.delete(channelId);
        this.lostSince.delete(channelId);
        this.qrs.delete(channelId);

        // Extract phone number from the session
        const phone = sock.user.id.split(':')[0];

        // The phone already works on another of the company's numbers: two sessions of one phone would both
        // answer every message, so this one is unlinked again
        const twin = await prisma.whatsAppChannel.findFirst({
          where: { tenantId, providerType: qrNumbers.PROVIDER, status: 'CONNECTED', phoneNumber: phone, id: { not: channelId } },
          select: { id: true }
        }).catch(() => null);
        if (twin) {
          logger.warn(`Number ${channelId}: phone ${phone} is already linked on number ${twin.id} of tenant ${tenantId}. Unlinking.`);
          qrEvents.alreadyLinked(tenantId, channelId, { phone, twinId: twin.id });
          await this.deleteSession(channelId, { error: 'ALREADY_LINKED', phone });
          return;
        }

        logger.info(`Number ${channelId} (tenant ${tenantId}) connected successfully!`);
        await this._warmUp(channelId, phone);
        await this._setStatus(tenantId, channelId, { status: 'CONNECTED', phone, error: null });
        this._notify(tenantId, channelId, 'status', { status: 'CONNECTED', phone }, linkingBy);
        if (scanned) qrEvents.linked(tenantId, channelId, { phone });
        else if (downSince) qrEvents.reconnected(tenantId, channelId, { downMs: Date.now() - downSince, attempts, phone });
      }
    });

    return sock;
  }

  getQr(channelId) {
    return this.qrs.get(String(channelId));
  }

  getSession(channelId) {
    return this.sessions.get(String(channelId));
  }

  /** The company a session held here belongs to */
  tenantOf(channelId) {
    return this.tenants.get(String(channelId)) || null;
  }

  /**
   * Logs the number's phone out and forgets its session. The number stays on the account, DISCONNECTED (error:
   * why, when it was refused), unless it was removed.
   */
  async deleteSession(channelId, { error = null, phone } = {}) {
    channelId = String(channelId);
    this.qrs.delete(channelId); // a QR of the old session can no longer be scanned
    this.reconnectAttempts.delete(channelId);
    this.lostSince.delete(channelId);
    clearTimeout(this.reconnectTimers.get(channelId)); // no attempt to bring back what is unlinked
    this.reconnectTimers.delete(channelId);
    const sock = this.sessions.get(channelId);
    if (sock) {
      this.sessions.delete(channelId);
      try {
        await sock.logout();
      } catch (err) {
        // Ignore logout errors
      }
    }
    this.tenants.delete(channelId);

    // To prevent race conditions if the user immediately reconnects,
    // we rename the folder to a trash folder and delete the trash folder later.
    this._trash(path.join(SESSIONS_DIR, channelId), 'manual_');

    const channel = await this._channel(channelId).catch(() => null);
    if (!channel) return;
    await this._setStatus(channel.tenantId, channelId, { status: 'DISCONNECTED', error, ...(phone && { phone }) });
    this._notify(channel.tenantId, channelId, 'status', { status: 'DISCONNECTED', error, ...(phone && { phone }) }, qrNumbers.settingsOf(channel).linkingBy || null);
  }

  /**
   * Accounts from before several numbers kept their one session in sessions/<tenant id>. Each becomes a QR number
   * (the account's oldest QR row without a session of its own, or a new one) and its folder sessions/<channel id>,
   * so the phone stays linked with no new scan. Safe to run again: a moved folder is not found twice.
   */
  async migrateLegacySessions() {
    let dirs = [];
    try {
      dirs = fs.readdirSync(SESSIONS_DIR, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.includes('_trash_')).map(d => d.name);
    } catch {
      return 0;
    }
    let moved = 0;
    for (const name of dirs) {
      try {
        if (await prisma.whatsAppChannel.findUnique({ where: { id: name }, select: { id: true } })) continue; // already a number's
        const tenant = await prisma.tenant.findUnique({ where: { id: name }, select: { id: true, sessionStatus: true, whatsappPhone: true } });
        if (!tenant) continue;
        const rows = await prisma.whatsAppChannel.findMany({
          where: { tenantId: tenant.id, providerType: qrNumbers.PROVIDER, status: { not: qrNumbers.REMOVED }, metaPhoneNumberId: null },
          select: { id: true, phoneNumber: true },
          orderBy: { createdAt: 'asc' }
        });
        const free = rows.find(r => !fs.existsSync(path.join(SESSIONS_DIR, r.id)));
        const data = {
          status: tenant.sessionStatus === 'CONNECTED' ? 'CONNECTED' : 'DISCONNECTED',
          phoneNumber: tenant.whatsappPhone || free?.phoneNumber || null
        };
        const channel = free
          ? await prisma.whatsAppChannel.update({ where: { id: free.id }, data, select: { id: true } })
          : await prisma.whatsAppChannel.create({ data: { tenantId: tenant.id, providerType: qrNumbers.PROVIDER, name: '', settings: { linkedBy: null }, ...data }, select: { id: true } });
        fs.renameSync(path.join(SESSIONS_DIR, name), path.join(SESSIONS_DIR, channel.id));
        moved++;
        logger.info(`[WhatsApp QR] Session of tenant ${tenant.id} is now number ${channel.id}`);
      } catch (err) {
        logger.error(`[WhatsApp QR] Could not move the session folder ${name}: ${err.message}`);
      }
    }
    return moved;
  }

  async restoreAllSessions() {
    try {
      await this.migrateLegacySessions();
      // A scan that was waiting when the process stopped cannot finish: its QR is gone
      await prisma.whatsAppChannel.updateMany({ where: { providerType: qrNumbers.PROVIDER, status: 'CONNECTING' }, data: { status: 'DISCONNECTED' } });

      // Connected numbers, and linked numbers still trying to reconnect when the process stopped (their
      // session is kept: CONNECTION_LOST)
      const numbers = (await prisma.whatsAppChannel.findMany({
        where: { providerType: qrNumbers.PROVIDER, status: { in: ['CONNECTED', 'DISCONNECTED'] }, tenant: { isActive: true } },
        select: { id: true, tenantId: true, status: true, settings: true }
      })).filter(n => n.status === 'CONNECTED' || qrNumbers.settingsOf(n).error === 'CONNECTION_LOST');
      logger.info(`Restoring ${numbers.length} active WhatsApp sessions...`);
      const tenants = new Set();
      for (const number of numbers) {
        tenants.add(number.tenantId);
        // Without its folder the phone is no longer linked: a QR nobody waits for would only loop
        if (!fs.existsSync(path.join(SESSIONS_DIR, number.id))) {
          if (number.status === 'CONNECTED') await prisma.whatsAppChannel.update({ where: { id: number.id }, data: { status: 'DISCONNECTED' } }).catch(() => {});
          continue;
        }
        await this.createSession(number.id).catch(err => logger.error(`[WhatsApp QR] Number ${number.id} not restored: ${err.message}`));
      }

      // Accounts whose summary says connected: in line with their numbers again
      const marked = await prisma.tenant.findMany({ where: { sessionStatus: { not: 'DISCONNECTED' } }, select: { id: true } });
      for (const t of marked) tenants.add(t.id);
      for (const tenantId of tenants) await qrNumbers.summarize(tenantId).catch(() => {});
    } catch (error) {
      logger.error('Failed to restore sessions', error);
    }
  }
}

// Export as singleton
module.exports = new SessionManager();
module.exports.currentWaVersion = currentWaVersion;
