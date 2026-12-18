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
const startedAt = new Date().toISOString();
const stats = Object.fromEntries(MINERS.map(m => [m.key, { calls: 0, errors: 0, fallbacks: 0, total_ms: 0 }]));

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) break;
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return { question: raw }; }
}

function pickQuestion(obj) {
  for (const k of ['question', 'query', 'claim', 'q', 'text', 'prompt', 'input']) {
    const v = obj && obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 4000);
  }
  if (obj && obj.messages && Array.isArray(obj.messages)) {
    const last = [...obj.messages].reverse().find(m => m.role === 'user');
    if (last && typeof last.content === 'string') return last.content.slice(0, 4000);
  }
  return '';
}

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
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

  const body = req.method === 'POST' ? await readBody(req) : {};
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
    console.log(JSON.stringify({ t: new Date().toISOString(), miner: miner.key, ms: out.latency_ms, coverage: out.coverage, q: question.slice(0, 120) }));
    return send(res, 200, out);
  } catch (e) {
    s.errors++;
    console.error(JSON.stringify({ t: new Date().toISOString(), miner: miner.key, error: String(e && e.message), q: question.slice(0, 120) }));
    try {
      const out = await withTimeout(generalAnswer(question, miner.slug, 'The specialist source did not answer in time.'), 20000);
      out.latency_ms = Date.now() - t0;
      return send(res, 200, out);
    } catch {
      return send(res, 503, { error: 'upstream sources unavailable', miner: miner.slug });
    }
  }
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  server.listen(PORT, () => {
    console.log(`LabLens listening on :${PORT} with ${MINERS.length} miners; LLM composer ${llmConfigured() ? 'ON' : 'off'}`);
  });
}
