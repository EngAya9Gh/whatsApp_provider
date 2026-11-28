// Encrypts secrets kept in the database (a member's Google tokens) with AES-256-GCM.
// The key comes from TOKEN_ENCRYPTION_KEY, or JWT_SECRET when it is not set. Changing the key makes the
// stored secrets unreadable: the people concerned connect again.
const crypto = require('crypto');

function key() {
  const raw = process.env.TOKEN_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!raw) throw new Error('TOKEN_ENCRYPTION_KEY (or JWT_SECRET) is required to keep secrets');
  return crypto.createHash('sha256').update(String(raw)).digest();
}

/** text → 'v1.<iv>.<tag>.<data>' (base64url) */
function seal(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), data].map(p => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

/** The text of a sealed value; throws when it was sealed with another key or changed */
function open(box) {
  const [version, iv, tag, data] = String(box || '').split('.');
  if (version !== 'v1' || !iv || !tag || data === undefined) throw new Error('Not a sealed value');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

module.exports = { seal, open };
