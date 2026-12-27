// Small fetch helpers shared by every miner. Works in Node 18+ and in browsers.

const isNode = typeof process !== 'undefined' && !!(process.versions && process.versions.node);
const UA = 'LabLens/0.1 (+https://github.com/HarshKochar9008/lablens; Telegraph miner)';

const cache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 500;
const CACHE_MAX_BYTES = 32 * 1024 * 1024; // one FDA label reply can be over 1 MB; small hosts have 512 MB
let cacheBytes = 0;

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.t > CACHE_TTL_MS) { cacheDelete(key); return undefined; }
  return hit.v;
}
function cacheDelete(key) {
  const hit = cache.get(key);
  if (hit) { cacheBytes -= hit.size; cache.delete(key); }
}
function cacheSet(key, v, size = 0) {
  if (size > CACHE_MAX_BYTES / 4) return;
  cacheDelete(key);
  cache.set(key, { t: Date.now(), v, size });
  cacheBytes += size;
  while (cache.size > CACHE_MAX || cacheBytes > CACHE_MAX_BYTES) cacheDelete(cache.keys().next().value);
}
export function cacheStats() { return { entries: cache.size, bytes: cacheBytes }; }
export function clearCache() { cache.clear(); cacheBytes = 0; lastFailure.clear(); }

// Host -> time of its last failed call. Lets a miner say "the source could not be reached"
// instead of wrongly reporting an outage as "no records".
const lastFailure = new Map();
export function sourceDown(host, withinMs = 60000) {
  return Date.now() - (lastFailure.get(host) ?? -Infinity) < withinMs;
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const RETRY_DELAY_MS = 700;

export async function fetchJson(url, { timeoutMs = 12000, headers = {}, method = 'GET', body, noCache = false } = {}) {
  const key = method + ' ' + url + (body ? ' ' + JSON.stringify(body) : '');
  if (!noCache) {
    const c = cacheGet(key);
    if (c !== undefined) return c;
  }
  const h = { Accept: 'application/json', ...headers };
  if (isNode) h['User-Agent'] = UA;
  if (body) h['Content-Type'] = 'application/json';
  const send = () => fetch(url, {
    method,
    headers: h,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  // Public APIs throttle or hiccup briefly (NCBI allows 3 requests/s); one retry usually succeeds.
  // A timeout is not retried: the time is already spent.
  let res = null;
  try { res = await send(); } catch (e) { if (method !== 'GET' || e.name === 'TimeoutError') throw e; }
  if (!res || (method === 'GET' && RETRY_STATUS.has(res.status))) {
    await res?.body?.cancel();
    await new Promise(ok => setTimeout(ok, RETRY_DELAY_MS));
    res = await send();
  }
  if (res.status === 404) { if (!noCache) cacheSet(key, null); return null; }
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} from ${new URL(url).host}`), { status: res.status });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`Non-JSON reply from ${new URL(url).host}`); }
  if (!noCache) cacheSet(key, data, text.length);
  return data;
}

// Returns null instead of throwing: miners must keep answering when one source is down.
export async function tryJson(url, opts) {
  const host = new URL(url).host;
  try {
    const data = await fetchJson(url, opts);
    lastFailure.delete(host);
    return data;
  } catch (e) {
    // A 400 is an answer (Ensembl sends it for an unknown symbol), not an outage.
    if (!e.status || RETRY_STATUS.has(e.status)) lastFailure.set(host, Date.now());
    else lastFailure.delete(host);
    console.warn(JSON.stringify({ t: new Date().toISOString(), source: host, error: e.name === 'TimeoutError' ? 'timeout' : String(e.message).slice(0, 120) }));
    return null;
  }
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
