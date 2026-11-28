// Meta does not promise the order of status webhooks, and the webhook queue runs several jobs at once: a
// "delivered" handled after "read" must not turn a read message back into delivered (grey ticks again),
// and a late "sent" must not undo either. A message's status only moves forward.

const EARLIER = {
  sent: ['pending', 'queued'],
  delivered: ['pending', 'queued', 'sent'],
  read: ['pending', 'queued', 'sent', 'delivered'],
  failed: ['pending', 'queued', 'sent', 'delivered']
};

/** Statuses `status` may replace; null for a status this file does not know (then nothing is checked) */
const earlierThan = (status) => EARLIER[status] || null;

/** MySQL message_logs rows (deliveryStatus is lower case) that `status` may update */
function messageLogWhere(wamid, status) {
  const earlier = earlierThan(status);
  return { metaMessageId: wamid, ...(earlier && { OR: [{ deliveryStatus: null }, { deliveryStatus: { in: earlier } }] }) };
}

/** Mongo chat_messages (status is upper case; null also matches a message without one) */
function chatMessageFilter(wamid, status) {
  const earlier = earlierThan(status);
  return { metaMessageId: wamid, ...(earlier && { status: { $in: [null, ...earlier.map(s => s.toUpperCase())] } }) };
}

module.exports = { earlierThan, messageLogWhere, chatMessageFilter };
