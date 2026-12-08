// Search inside one conversation (Live Chat's 🔍 in the chat header): the messages whose text matches,
// newest first, each with a short snippet around the match and the page it is on (Live Chat loads a
// conversation 100 messages at a time, newest first), so the dashboard can load back to an old message.
const ChatMessage = require('../../models/mongo/ChatMessage');
const ChatThread = require('../../models/mongo/ChatThread');

const PAGE_SIZE = 100;
const MAX_RESULTS = 30;
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** ~90 characters of the text around the first match, with … where it was cut */
function snippetOf(text, term) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  const at = s.toLowerCase().indexOf(term.toLowerCase());
  if (at < 0) return s.slice(0, 90);
  const start = Math.max(0, at - 35);
  const end = Math.min(s.length, at + term.length + 55);
  return `${start > 0 ? '…' : ''}${s.slice(start, end)}${end < s.length ? '…' : ''}`;
}

async function searchMessages(tenantId, threadId, query) {
  const text = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (text.length < 2) return { query: text, results: [] };
  const thread = await ChatThread.findOne({ _id: threadId, tenantId }).select('_id').lean();
  if (!thread) throw Object.assign(new Error('Thread not found'), { status: 404 });

  const like = { $regex: escapeRegex(text), $options: 'i' };
  const found = await ChatMessage.find({ threadId: thread._id, $or: [{ content: like }, { 'interactive.body': like }] })
    .sort({ createdAt: -1 })
    .limit(MAX_RESULTS)
    .select('_id direction content interactive createdAt isInternal type')
    .lean();

  const results = await Promise.all(found.map(async (m) => {
    const newer = await ChatMessage.countDocuments({ threadId: thread._id, createdAt: { $gt: m.createdAt } });
    const body = String(m.content || '').toLowerCase().includes(text.toLowerCase()) ? m.content : m.interactive?.body;
    return {
      id: m._id.toString(),
      direction: m.direction,
      isInternal: !!(m.isInternal || m.type === 'INTERNAL_NOTE'),
      createdAt: m.createdAt,
      snippet: snippetOf(body, text),
      page: Math.floor(newer / PAGE_SIZE) + 1
    };
  }));
  return { query: text, results, pageSize: PAGE_SIZE };
}

module.exports = { searchMessages, snippetOf, PAGE_SIZE };
