/**
 * The same address check main does (electron/services/home-assistant.js checkUrl), here only to
 * warn while the user types. Main decides; this never lets anything through by itself.
 */
function privateIpv4(host: string): boolean | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const n = m.slice(1).map(Number);
  if (n.some((x) => x > 255)) return null;
  const [a, b] = n;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  const v4 = privateIpv4(host);
  if (v4 !== null) return v4;
  if (host.includes(':')) return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  if (host === 'localhost' || !host.includes('.')) return true;
  return /\.(local|lan|home|home\.arpa|internal|localdomain)$/.test(host);
}

/** 'bad' (not an address), 'plain' (http across the internet: warn), 'local' (http at home), 'https'. */
export function urlKind(raw: string): 'empty' | 'bad' | 'plain' | 'local' | 'https' {
  const text = raw.trim();
  if (!text) return 'empty';
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return 'bad';
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || !u.hostname || u.search || u.hash) return 'bad';
  if (u.protocol === 'https:') return 'https';
  return isPrivateHost(u.hostname) ? 'local' : 'plain';
}
