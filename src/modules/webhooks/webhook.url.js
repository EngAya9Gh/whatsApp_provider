// Which URLs Wakeel agrees to call. Anyone with an API key can register an endpoint, so a URL must not
// make our servers reach their own network (Redis, MySQL, the cloud metadata service…): https only, and
// the host must resolve to public addresses. The check runs when the endpoint is saved and again on every
// delivery, through the DNS lookup of the request itself, so a name that later points inside is refused too.
//
// WEBHOOKS_ALLOW_PRIVATE=true (development and tests only) also allows http and local addresses.
const dns = require('dns');
const net = require('net');

const URL_MAX = 2000;

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
]) blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2001:db8::', 32]
]) blocked.addSubnet(address, prefix, 'ipv6');

const allowPrivate = () => ['true', '1'].includes(String(process.env.WEBHOOKS_ALLOW_PRIVATE || '').toLowerCase());

/** Whether an IP address is loopback, private, link-local, reserved… (IPv4-mapped IPv6 checked as IPv4) */
function isPrivateAddress(address) {
  let ip = String(address || '').replace(/^\[|\]$/g, '');
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) ip = mapped[1];
  const family = net.isIP(ip);
  if (!family) return true;
  return blocked.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/i;
const invalid = (message) => Object.assign(new Error(message), { status: 400, code: 'INVALID_WEBHOOK_URL' });

/** The URL, normalised, or throws a 400 error saying what is wrong with it */
function validateEndpointUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) throw invalid('url is required');
  if (raw.length > URL_MAX) throw invalid(`url can have up to ${URL_MAX} characters`);
  let url;
  try { url = new URL(raw); } catch { throw invalid('url is not a valid URL'); }
  const open = allowPrivate();
  if (url.protocol !== 'https:' && !(open && url.protocol === 'http:')) throw invalid('url must start with https://');
  if (url.username || url.password) throw invalid('url must not contain a user name or password');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!open) {
    if (net.isIP(host) ? isPrivateAddress(host) : LOCAL_NAMES.test(host) || !host.includes('.')) {
      throw invalid('url must be a public address on the internet');
    }
  }
  url.hash = '';
  return url.toString();
}

/**
 * DNS lookup for the delivery request (axios `lookup`): only the public addresses of the name, an error
 * when it has none. Hosts written as an IP do not come here (validateEndpointUrl checks them).
 */
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true }, (err, list) => {
    if (err) return callback(err);
    const usable = allowPrivate() ? list : list.filter(a => !isPrivateAddress(a.address));
    if (!usable.length) return callback(Object.assign(new Error(`${hostname} resolves to a private address`), { code: 'EPRIVATE' }));
    callback(null, usable);
  });
}

module.exports = { validateEndpointUrl, safeLookup, isPrivateAddress, allowPrivate };
