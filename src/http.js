// Small fetch helpers shared by every miner. Works in Node 18+ and in browsers.

const isNode = typeof process !== 'undefined' && !!(process.versions && process.versions.node);
const UA = 'LabLens/0.1 (+https://github.com/HarshKochar9008/lablens; Telegraph miner)';

const cache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 500;

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.t > CACHE_TTL_MS) { cache.delete(key); return undefined; }
  return hit.v;
}
function cacheSet(key, v) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { t: Date.now(), v });
}

export async function fetchJson(url, { timeoutMs = 12000, headers = {}, method = 'GET', body, noCache = false } = {}) {
  const key = method + ' ' + url + (body ? ' ' + JSON.stringify(body) : '');
  if (!noCache) {
    const c = cacheGet(key);
    if (c !== undefined) return c;
  }
  const h = { Accept: 'application/json', ...headers };
  if (isNode) h['User-Agent'] = UA;
  if (body) h['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers: h,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 404) { if (!noCache) cacheSet(key, null); return null; }
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`Non-JSON reply from ${new URL(url).host}`); }
  if (!noCache) cacheSet(key, data);
  return data;
}

// Returns null instead of throwing: miners must keep answering when one source is down.
export async function tryJson(url, opts) {
  try { return await fetchJson(url, opts); } catch { return null; }
}

export function qs(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.set(k, String(v));
  return u.toString();
}

export function env(name, fallback = undefined) {
  if (isNode && process.env[name] !== undefined && process.env[name] !== '') return process.env[name];
  if (typeof globalThis !== 'undefined' && globalThis.LABLENS_ENV && globalThis.LABLENS_ENV[name]) return globalThis.LABLENS_ENV[name];
  return fallback;
}

export function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}
