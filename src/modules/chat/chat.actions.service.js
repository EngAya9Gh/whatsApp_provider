// What the Live Chat composer's quick actions need besides sending (chat.quick shapes the messages):
//   - a meeting link: Google Meet from the member's Google Calendar, their own fixed room, or a free
//     instant room (Jitsi Meet, no account needed for the customer)
//   - the business's saved places (ChatSettings.places), and places read from a Google Maps link
const crypto = require('crypto');
const mongoose = require('mongoose');
const ChatSettings = require('../../models/mongo/ChatSettings');
const ChatThread = require('../../models/mongo/ChatThread');
const MemberIntegration = require('../../models/mongo/MemberIntegration');
const google = require('../integrations/google.service');
const PaymentGateway = require('../../models/mongo/PaymentGateway');
const quick = require('./chat.quick');

const PROVIDERS = ['google', 'personal', 'instant'];
const MAX_PLACES = 30;
const bad = (message, code = 'INVALID_QUICK_ACTION') => ({ status: 400, code, message });

async function timeZoneOf(tenantId) {
  const settings = await ChatSettings.findOne({ tenantId }).select('timezone').lean();
  return settings?.timezone || 'Asia/Riyadh';
}

const placeRow = (p) => ({ id: String(p._id), name: p.name, address: p.address || null, latitude: p.latitude, longitude: p.longitude });

/** An instant room on Jitsi Meet: free, nothing to install, the name is hard to guess */
const instantRoom = () => `https://meet.jit.si/Wakeel-${crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'x')}`;

class ChatActionsService {
  /** Everything the composer shows: the member's meeting options and the saved places */
  async config(tenantId, memberKey) {
    const [settings, mine, googleStatus, gateway] = await Promise.all([
      ChatSettings.findOne({ tenantId }).select('timezone places').lean(),
      memberKey ? MemberIntegration.findOne({ tenantId, memberKey }).select('meetingLink').lean() : null,
      google.status(tenantId, memberKey),
      PaymentGateway.findOne({ tenantId }).select('provider currency live').lean()
    ]);
    return {
      timeZone: settings?.timezone || 'Asia/Riyadh',
      meetingLink: mine?.meetingLink || null,
      google: googleStatus,
      places: (settings?.places || []).map(placeRow),
      // Payment links: the connected gateway (never its key)
      payments: gateway
        ? { connected: true, provider: gateway.provider, currency: gateway.currency, live: !!gateway.live }
        : { connected: false }
    };
  }

  /** The member's fixed meeting room (null removes it) */
  async saveMeetingLink(tenantId, memberKey, link) {
    if (!memberKey) throw bad('Only a person can save a meeting link');
    const value = link ? quick.httpUrl(link) : null;
    if (link && !value) throw bad('The meeting link must start with http:// or https://');
    await MemberIntegration.updateOne({ tenantId, memberKey }, { $set: { meetingLink: value } }, { upsert: true });
    return { meetingLink: value };
  }

  /**
   * A meeting link to send to the customer.
   * { provider: google | personal | instant, start (ISO), durationMin, title, threadId, inviteEmail }
   * → { provider, url, start, end, timeZone, eventUrl }
   */
  async createMeeting(tenantId, memberKey, input = {}) {
    const provider = PROVIDERS.includes(input.provider) ? input.provider : null;
    if (!provider) throw bad('Choose how to create the meeting');
    const start = input.start ? new Date(input.start) : new Date();
    if (Number.isNaN(start.getTime())) throw bad('The meeting time is not valid');
    if (start.getTime() < Date.now() - 60 * 60 * 1000) throw bad('The meeting time has already passed');
    if (start.getTime() > Date.now() + 366 * 24 * 60 * 60 * 1000) throw bad('The meeting must be within a year');
    const durationMin = Math.round(Number(input.durationMin) || 30);
    if (durationMin < 5 || durationMin > 480) throw bad('The meeting can last 5 minutes to 8 hours');
    const end = new Date(start.getTime() + durationMin * 60 * 1000);
    const timeZone = await timeZoneOf(tenantId);

    if (provider === 'instant') return { provider, url: instantRoom(), start, end, timeZone, eventUrl: null };

    if (provider === 'personal') {
      const mine = memberKey ? await MemberIntegration.findOne({ tenantId, memberKey }).select('meetingLink').lean() : null;
      if (!mine?.meetingLink) throw bad('Save your meeting link first', 'NO_MEETING_LINK');
      return { provider, url: mine.meetingLink, start, end, timeZone, eventUrl: null };
    }

    if (!memberKey) throw bad('Only a person can create a Google meeting');
    let customer = 'customer';
    if (input.threadId && mongoose.isValidObjectId(input.threadId)) {
      const thread = await ChatThread.findOne({ _id: input.threadId, tenantId }).select('contactName contactPhone').lean();
      if (thread) customer = thread.contactName || thread.contactPhone || customer;
    }
    const inviteEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(input.inviteEmail || '').trim()) ? String(input.inviteEmail).trim() : null;
    const title = String(input.title || '').trim().slice(0, 200) || `Meeting with ${customer}`;
    const made = await google.createMeet(tenantId, memberKey, {
      title,
      start,
      end,
      timeZone,
      description: `Created from Wakeel Live Chat (conversation with ${customer}).`,
      attendeeEmail: inviteEmail
    });
    return { provider, url: made.url, start, end, timeZone, eventUrl: made.eventUrl };
  }

  /** A place from a Google Maps link or coordinates, to check before sending or saving */
  async resolvePlace(input) {
    return quick.resolvePlace(input);
  }

  async addPlace(tenantId, input = {}) {
    const name = String(input.name || '').trim();
    if (!name) throw bad('Give the place a name');
    const p = quick.place({ ...input, name });
    const settings = await ChatSettings.findOne({ tenantId }).select('places').lean();
    if ((settings?.places || []).length >= MAX_PLACES) throw bad(`Up to ${MAX_PLACES} places can be saved`);
    const saved = await ChatSettings.findOneAndUpdate(
      { tenantId },
      { $push: { places: { name: p.name, address: p.address, latitude: p.latitude, longitude: p.longitude } } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    return saved.places.map(placeRow);
  }

  async removePlace(tenantId, placeId) {
    if (!mongoose.isValidObjectId(placeId)) throw { status: 404, message: 'Place not found' };
    const saved = await ChatSettings.findOneAndUpdate({ tenantId }, { $pull: { places: { _id: placeId } } }, { new: true }).lean();
    return (saved?.places || []).map(placeRow);
  }
}

module.exports = new ChatActionsService();
