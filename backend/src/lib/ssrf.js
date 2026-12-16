import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * SSRF guard for URL import. Allows only http(s) URLs that resolve to public
 * unicast addresses. Each redirect hop must be re-validated by the caller.
 */

const BLOCKED_HOSTNAMES = new Set(['localhost', 'localhost.localdomain', 'metadata.google.internal']);

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, oct) => (acc << 8) + Number(oct), 0) >>> 0;
}

const PRIVATE_V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4], ['255.255.255.255', 32],
];

export function isPrivateIPv4(ip) {
  if (net.isIPv4(ip) === false) return true;
  const n = ipv4ToInt(ip);
  return PRIVATE_V4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  });
}

export function isPrivateIPv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd')) return true; // link-local / ULA
  if (lower.startsWith('ff')) return true; // multicast
  const v4mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4mapped) return isPrivateIPv4(v4mapped[1]);
  return false;
}

export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  if (net.isIPv6(ip)) return isPrivateIPv6(ip);
  return true;
}

/** Synchronous structural validation. Throws with a user-safe message. */
export function parsePublicUrl(input) {
  let url;
  try {
    url = new URL(String(input));
  } catch {
    throw new Error('Invalid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http and https URLs are supported');
  if (url.username || url.password) throw new Error('URLs with embedded credentials are not allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new Error('Local or internal hosts are not allowed');
  }
  if (net.isIP(host) && isPrivateAddress(host)) throw new Error('Private or reserved IP addresses are not allowed');
  return url;
}

/** Resolves the hostname and rejects if any resolved address is private. Returns the URL. */
export async function assertPublicUrl(input, lookup = dns.lookup) {
  const url = parsePublicUrl(input);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return url;
  let addresses;
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new Error('Could not resolve the host name');
  }
  if (!addresses.length) throw new Error('Could not resolve the host name');
  for (const a of addresses) {
    if (isPrivateAddress(a.address)) throw new Error('The host resolves to a private or reserved address');
  }
  return url;
}
