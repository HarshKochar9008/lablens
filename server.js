// LabLens HTTP server. Zero dependencies, Node 18.17+.
//
//   POST /<miner>/ask   {"question": "..."}   (also accepts query / claim / q / text / prompt)
//   GET  /<miner>/ask?question=...
//   GET  /health        liveness for uptime pingers
//   GET  /              index of miners
//
// Always answers 200 with a real answer when it can: Telegraph validation counts 4xx/5xx as
// "unanswered", so out-of-scope questions get an honest sourced fallback instead of an error.

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { MINERS, bySlugOrKey } from './src/miners/index.js';
import { generalAnswer } from './src/fallback.js';
import { llmConfigured } from './src/compose.js';

const PORT = Number(process.env.PORT || 8080);
const ANSWER_TIMEOUT_MS = Number(process.env.ANSWER_TIMEOUT_MS || 45000);
const MAX_BODY_BYTES = 64 * 1024;
// Per client address; 0 turns it off. The registered YAMLs allow 5 requests/s on each of 8 miners (2,400/min)
// and all network traffic can arrive from one address, so the default sits well above that.
const RATE_LIMIT_PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN || 6000);
const startedAt = new Date().toISOString();
const stats = Object.fromEntries(MINERS.map(m => [m.key, { calls: 0, errors: 0, fallbacks: 0, total_ms: 0 }]));

function send(res, status, obj, extraHeaders = {}) {
  if (res.headersSent || res.destroyed) return;
  const body = status === 204 ? undefined : JSON.stringify(obj);
  res.writeHead(status, {
    ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders,
  });
  res.end(body);
}

class BodyTooLarge extends Error {}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  // Past the limit the rest is read and thrown away (not kept), so the client can still receive the 413.
  for await (const c of req) {
    size += c.length;
    if (size > 16 * MAX_BODY_BYTES) break;
    if (size <= MAX_BODY_BYTES) chunks.push(c);
  }
  if (size > MAX_BODY_BYTES) throw new BodyTooLarge();
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return { question: raw }; }
}

function pickQuestion(obj) {
  if (typeof obj === 'string') return obj.trim().slice(0, 4000);
  for (const k of ['question', 'query', 'claim', 'q', 'text', 'prompt', 'input']) {
    const v = obj && obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 4000);
  }
  if (obj && obj.messages && Array.isArray(obj.messages)) {
    const last = [...obj.messages].reverse().find(m => m && m.role === 'user');
    if (last && typeof last.content === 'string') return last.content.slice(0, 4000);
  }
  return '';
}

function withTimeout(p, ms) {
  let timer;
  const limit = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), ms); });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

// Render's proxy puts the client first in X-Forwarded-For. A client can fake that value, which only
// moves it to another bucket; using the proxy's own address would put every caller in one bucket.
export function clientKey(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff.slice(0, 64) || req.socket.remoteAddress || 'unknown';
}

// Fixed one-minute window per client, with a cap on how many clients are remembered.
export function createLimiter({ perMinute, maxClients = 10000, now = Date.now }) {
  const seen = new Map();
  const allow = key => {
    if (!perMinute) return true;
    const t = now();
    let w = seen.get(key);
    if (!w || t - w.start >= 60000) {
      seen.delete(key);
      if (seen.size >= maxClients) seen.delete(seen.keys().next().value);
      w = { start: t, n: 0 };
      seen.set(key, w);
    }
    return ++w.n <= perMinute;
  };
  allow.size = () => seen.size;
  return allow;
}
const allowClient = createLimiter({ perMinute: RATE_LIMIT_PER_MIN });

async function handle(req, res) {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return send(res, 400, { error: 'invalid request path' }); }
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const parts = url.pathname.split('/').filter(Boolean);

  if (parts.length === 0) {
    return send(res, 200, {
      service: 'LabLens: healthcare specialist miners for Telegraph',
      started_at: startedAt, llm_composer: llmConfigured(),
      miners: MINERS.map(m => ({ slug: m.slug, name: m.name, endpoint: `/${m.key}/ask`, intent: m.intent, param: m.param, sources: m.sources, samples: m.samples })),
    });
  }
  if (parts[0] === 'health') return send(res, 200, { ok: true, started_at: startedAt });
  if (parts[0] === 'stats') return send(res, 200, { started_at: startedAt, stats });

  const miner = bySlugOrKey(parts[0]);
  if (!miner || (parts[1] && parts[1] !== 'ask')) return send(res, 404, { error: 'unknown endpoint', miners: MINERS.map(m => `/${m.key}/ask`) });

  if (!allowClient(clientKey(req))) return send(res, 429, { error: 'too many requests, retry in a minute' }, { 'Retry-After': '60' });

  let body = {};
  if (req.method === 'POST') {
    try { body = await readBody(req); } catch (e) {
      if (e instanceof BodyTooLarge) return send(res, 413, { error: `request body is over ${MAX_BODY_BYTES / 1024} KB` }, { Connection: 'close' });
      return res.destroy(); // the client went away mid-request
    }
  }
  const question = pickQuestion(body) || pickQuestion(Object.fromEntries(url.searchParams));
  if (!question) {
    return send(res, 200, { answer: `Send {"${miner.param}": "..."} to this endpoint.`, brief: 'No question supplied', source_count: 0, sources: [], miner: miner.slug, coverage: 'none' });
  }

  const s = stats[miner.key];
  s.calls++;
  const t0 = Date.now();
  try {
    const out = await withTimeout(miner.module.answer(question), ANSWER_TIMEOUT_MS);
    if (out.coverage !== 'specialist') s.fallbacks++;
    out.latency_ms = Date.now() - t0;
    s.total_ms += out.latency_ms;
    console.log(JSON.stringify({ t: new Date().toISOString(), miner: miner.key, ms: out.latency_ms, coverage: out.coverage, q_chars: question.length }));
    return send(res, 200, out);
  } catch (e) {
    s.errors++;
    console.error(JSON.stringify({ t: new Date().toISOString(), miner: miner.key, error: String(e && e.message), q_chars: question.length }));
    try {
      const out = await withTimeout(generalAnswer(question, miner.slug, 'The specialist source did not answer in time.'), 20000);
      out.latency_ms = Date.now() - t0;
      return send(res, 200, out);
    } catch {
      return send(res, 503, { error: 'upstream sources unavailable', miner: miner.slug });
    }
  }
}

export const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    console.error(JSON.stringify({ t: new Date().toISOString(), error: 'unhandled: ' + String(e && e.message) }));
    send(res, 500, { error: 'internal error' });
  });
});
// Proxies reuse idle connections; closing them first (Node's default is 5 s) shows up as random 502s.
server.keepAliveTimeout = 120000;
server.headersTimeout = 125000;
server.requestTimeout = 30000;

function shutdown(signal) {
  console.log(JSON.stringify({ t: new Date().toISOString(), shutdown: signal }));
  server.close(() => process.exit(0));
  server.closeIdleConnections?.(); // Node 18.2+
  // Render kills the process 30 s after SIGTERM; answers in progress get most of that.
  setTimeout(() => process.exit(0), 25000).unref();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  server.listen(PORT, () => {
    console.log(`LabLens listening on :${server.address().port} with ${MINERS.length} miners; LLM composer ${llmConfigured() ? 'ON' : 'off'}`);
  });
}
