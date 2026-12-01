const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers, fetchLatestWaWebVersion, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const pino = require('pino');
const fs = require('fs');
const path = require('path');
const logger = require('../../utils/logger');
const socketService = require('../../services/socket.service');

const prisma = require('../../config/prisma');
const SESSIONS_DIR = path.join(__dirname, '../../../sessions');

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
const waVersion = { value: null, at: 0 };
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

class SessionManager {
  constructor() {
    this.sessions = new Map(); // tenantId -> sock
    this.qrs = new Map(); // tenantId -> latest qr
    this.reconnectAttempts = new Map(); // tenantId -> attempt count
    // Dashboard events (the QR, connection status, button replies) go through socket.service: this
    // process's Socket.io server, or Redis when the sessions run in their own process (PROCESS_ROLE=sessions)
    this.io = { to: (room) => ({ emit: (event, data) => socketService.emitToRoom(room, event, data) }) };
  }

  async createSession(tenantId) {
    if (this.sessions.has(tenantId)) {
      return this.sessions.get(tenantId);
    }

    const sessionPath = path.join(SESSIONS_DIR, tenantId);
    let state, saveCreds;
    try {
      const auth = await useMultiFileAuthState(sessionPath);
      state = auth.state;
      saveCreds = auth.saveCreds;
    } catch (err) {
      logger.warn(`Corrupt session for ${tenantId}, deleting...`);
      fs.rmSync(sessionPath, { recursive: true, force: true });
      const auth = await useMultiFileAuthState(sessionPath);
      state = auth.state;
      saveCreds = auth.saveCreds;
    }

    // Baileys' own logs: warnings and errors only (info prints every frame, and the QR, into the pm2 logs)
    const baileysLogger = pino({ level: process.env.BAILEYS_LOG_LEVEL || 'warn' });
    const version = await currentWaVersion();

    // Another call may have created it while the version was being asked
    if (this.sessions.has(tenantId)) return this.sessions.get(tenantId);

    const sock = makeWASocket({
      ...(version && { version }),
      auth: state,
      logger: baileysLogger,
      browser: ['Ubuntu', 'Chrome', '120.0.6099.109'],
      connectTimeoutMs: 60000,
      keepAliveIntervalMs: 25000,
      qrTimeout: 40000
    });

    this.sessions.set(tenantId, sock);

    sock.ev.on('creds.update', saveCreds);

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
        require('../webhooks/webhook.events').qrMessageReceived(tenantId, msg)
          .catch(e => logger.warn(`[Webhooks] QR message.received: ${e.message}`));

        // Button Reply
        const btnReply = msg.message?.buttonsResponseMessage;
        if (btnReply) {
          logger.info(`[Button Reply] Tenant ${tenantId} | Phone: ${senderPhone} | Button: ${btnReply.selectedDisplayText}`);
          try {
            // Find matching campaign target
            const target = await prisma.campaignTarget.findFirst({
              where: { phone: senderPhone, campaign: { tenantId } },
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
          logger.info(`[List Reply] Tenant ${tenantId} | Phone: ${senderPhone} | Item: ${listReply.title}`);
          try {
            const target = await prisma.campaignTarget.findFirst({
              where: { phone: senderPhone, campaign: { tenantId } },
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
                  campaign: { tenantId } 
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
                campaign: { tenantId }
              },
              orderBy: { id: 'desc' }
            });

            const rules = await prisma.autoResponder.findMany({
              where: { tenantId, isActive: true }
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
                
                if (Object.keys(payload).length > 0) {
                  await sock.sendMessage(msg.key.remoteJid, payload);
                  try {
                    const webhookService = require('../webhook/webhook.service');
                    webhookService.dispatchClientSync(tenantId, senderPhone);
                  } catch(e) {}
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

      if (qr) { this.qrs.set(tenantId, qr); }
      if (qr && this.io) {
        // Emit QR code to the dashboard for this specific tenant
        // The QR links a phone to this account: only people allowed to manage connections receive it
        this.io.to(`tenant_${tenantId}:settings`).emit('qr', { qr });
      }

      if (connection === 'close') {
        const isLoggedOut = (lastDisconnect.error instanceof Boom)
          ? lastDisconnect.error.output?.statusCode === DisconnectReason.loggedOut
          : false;

        const shouldReconnect = !isLoggedOut;

        logger.warn(`Tenant ${tenantId} connection closed. StatusCode: ${lastDisconnect?.error?.output?.statusCode} | Error: ${lastDisconnect?.error?.message} | Reconnecting: ${shouldReconnect}`);
        // Refused for an outdated version: ask for the current one before the next attempt
        if (lastDisconnect?.error?.output?.statusCode === CONNECTION_FAILURE) await currentWaVersion({ refresh: true });
        
        if (shouldReconnect) {
          const attempts = (this.reconnectAttempts.get(tenantId) || 0) + 1;
          this.reconnectAttempts.set(tenantId, attempts);

          // Stop infinite loop: if no QR was ever generated after 3 attempts, give up
          if (attempts >= 3 && !this.qrs.get(tenantId)) {
            logger.error(`Tenant ${tenantId} failed to get QR after ${attempts} attempts. Marking DISCONNECTED.`);
            this.sessions.delete(tenantId);
            this.reconnectAttempts.delete(tenantId);
            // Delete empty session folder so next connect starts fresh
            if (fs.existsSync(sessionPath)) {
              try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch(e) {}
            }
            await prisma.tenant.update({
              where: { id: tenantId },
              data: { sessionStatus: 'DISCONNECTED' }
            }).catch(() => {});
            if (this.io) {
              this.io.to(`tenant_${tenantId}`).emit('status', { status: 'DISCONNECTED' });
            }
            return;
          }

          this.sessions.delete(tenantId);
          setTimeout(() => this.createSession(tenantId), 3000);
        } else {
          // Logged out
          logger.info(`Tenant ${tenantId} logged out.`);
          this.sessions.delete(tenantId);
          
          if (fs.existsSync(sessionPath)) {
            const trashPath = `${sessionPath}_trash_${Date.now()}`;
            try {
              fs.renameSync(sessionPath, trashPath);
              setTimeout(() => {
                if (fs.existsSync(trashPath)) {
                  try { fs.rmSync(trashPath, { recursive: true, force: true }); } catch (e) {}
                }
              }, 2000);
            } catch (err) {
              logger.error(`Failed to move session to trash: ${err.message}`);
            }
          }
          await prisma.tenant.update({
            where: { id: tenantId },
            data: { sessionStatus: 'DISCONNECTED', whatsappPhone: null }
          });
          if (this.io) {
            this.io.to(`tenant_${tenantId}`).emit('status', { status: 'DISCONNECTED' });
          }
        }
      } else if (connection === 'open') {
        logger.info(`Tenant ${tenantId} connected successfully!`);
        // Reset reconnect counter on successful connection
        this.reconnectAttempts.delete(tenantId);
        this.qrs.delete(tenantId);
        
        // Extract phone number from the session
        const phone = sock.user.id.split(':')[0];
        
        await prisma.tenant.update({
          where: { id: tenantId },
          data: { sessionStatus: 'CONNECTED', whatsappPhone: phone }
        });

        if (this.io) {
          this.io.to(`tenant_${tenantId}`).emit('status', { status: 'CONNECTED', phone });
        }
      }
    });

    return sock;
  }

  getQr(tenantId) {
    return this.qrs.get(tenantId);
  }

  getSession(tenantId) {
    return this.sessions.get(tenantId);
  }

  async deleteSession(tenantId) {
    this.qrs.delete(tenantId); // a QR of the old session can no longer be scanned
    const sock = this.sessions.get(tenantId);
    if (sock) {
      this.sessions.delete(tenantId);
      try {
        await sock.logout();
      } catch (err) {
        // Ignore logout errors
      }
    }
    
    const sessionPath = path.join(SESSIONS_DIR, tenantId);
    
    // To prevent race conditions if the user immediately reconnects,
    // we rename the folder to a trash folder and delete the trash folder later.
    if (fs.existsSync(sessionPath)) {
      const trashPath = `${sessionPath}_trash_manual_${Date.now()}`;
      try {
        fs.renameSync(sessionPath, trashPath);
        setTimeout(() => {
          if (fs.existsSync(trashPath)) {
            try { fs.rmSync(trashPath, { recursive: true, force: true }); } catch (e) {}
          }
        }, 2000);
      } catch (err) {
        // Fallback to direct deletion if rename fails
        try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch (e) {}
      }
    }

    await prisma.tenant.update({
      where: { id: tenantId },
      data: { sessionStatus: 'DISCONNECTED', whatsappPhone: null }
    });
    
    if (this.io) {
      this.io.to(`tenant_${tenantId}`).emit('status', { status: 'DISCONNECTED' });
    }
  }

  async restoreAllSessions() {
    try {
      const activeTenants = await prisma.tenant.findMany({
        where: { sessionStatus: 'CONNECTED', isActive: true },
        select: { id: true }
      });

      logger.info(`Restoring ${activeTenants.length} active WhatsApp sessions...`);
      for (const tenant of activeTenants) {
        await this.createSession(tenant.id);
      }
    } catch (error) {
      logger.error('Failed to restore sessions', error);
    }
  }
}

// Export as singleton
module.exports = new SessionManager();
module.exports.currentWaVersion = currentWaVersion;
