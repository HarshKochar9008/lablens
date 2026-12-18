// Builds the final answer object every miner returns.
// With LLM_* env vars set, an OpenAI-compatible model rewrites the paragraph strictly from the
// retrieved evidence. Without them the deterministic template answer is used, so the miner
// always works with zero keys.

import { env, fetchJson } from './http.js';
import { clip, brief as toBrief } from './text.js';

export function llmConfigured() {
  return !!(env('LLM_BASE_URL') && env('LLM_API_KEY') && env('LLM_MODEL'));
}

export async function llmChat(messages, { maxTokens = 450, temperature = 0.1, timeoutMs = 20000, json = false } = {}) {
  if (!llmConfigured()) return null;
  try {
    const body = { model: env('LLM_MODEL'), messages, max_tokens: maxTokens, temperature };
    if (json) body.response_format = { type: 'json_object' };
    const r = await fetchJson(env('LLM_BASE_URL').replace(/\/$/, '') + '/chat/completions', {
      method: 'POST', body, timeoutMs, noCache: false,
      headers: { Authorization: 'Bearer ' + env('LLM_API_KEY') },
    });
    const text = r && r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content;
    return text ? text.trim() : null;
  } catch {
    return null;
  }
}

const SYSTEM = `You are LabLens, a careful biomedical evidence assistant.
Write ONE paragraph (max 120 words) answering the question using ONLY the evidence JSON.
Rules: cite evidence items inline as [1], [2]; copy identifiers (NCT IDs, RxCUI, LOINC, ICD-10, accession numbers, DOIs) exactly;
state the as-of date; say plainly what the evidence does not show; never give personal medical advice, dosing for a person, or a diagnosis.`;

// Used when the question is outside the miner's specialist source: answer like a careful
// research assistant, grounded in the general references where they help.
const SYSTEM_GENERAL = `You are LabLens, a careful research assistant.
Write ONE paragraph (max 120 words) that directly answers the question. Use the evidence JSON where it is relevant and cite it as [1], [2];
you may add well-established background knowledge, but flag anything time-sensitive or uncertain and never invent figures, dates or citations.
Never give personal medical advice, dosing for a person, or a diagnosis.`;

/**
 * @param {object} p
 * @param {string} p.question
 * @param {string} p.answer      deterministic template paragraph (always produced)
 * @param {string} p.brief       one-line summary (<= 80 chars)
 * @param {Array<{title:string,url:string}>} p.sources
 * @param {object} [p.data]      structured specialist payload
 * @param {string} p.miner
 * @param {string} [p.coverage]  'specialist' | 'fallback' | 'none'
 * @param {string[]} [p.limitations]
 */
export async function finish(p) {
  const sources = (p.sources || []).filter(s => s && s.url);
  let answer = p.answer;
  let composedBy = 'template';
  if (llmConfigured() && (sources.length || p.coverage === 'none')) {
    const evidence = { as_of: new Date().toISOString().slice(0, 10), sources: sources.map((s, i) => ({ n: i + 1, ...s })), data: p.data };
    const general = p.coverage === 'fallback' || p.coverage === 'none';
    const out = await llmChat([
      { role: 'system', content: general ? SYSTEM_GENERAL : SYSTEM },
      { role: 'user', content: `Question: ${p.question}\n\nEvidence JSON:\n${clip(JSON.stringify(evidence), 9000)}\n\nDraft answer from code (facts are correct; improve wording only):\n${p.answer}` },
    ]);
    if (out && out.length > 40) { answer = clip(out, 1400); composedBy = 'llm'; }
  }
  const result = {
    answer: clip(answer, 1400),
    brief: toBrief(p.brief || answer),
    source_count: sources.length,
    sources: sources.map(s => s.url),
    citations: sources.map((s, i) => ({ n: i + 1, title: clip(s.title || s.url, 160), url: s.url })),
    as_of: new Date().toISOString(),
    miner: p.miner,
    coverage: p.coverage || 'specialist',
    composed_by: composedBy,
    limitations: p.limitations || [],
    disclaimer: 'Research information from public sources, not medical advice. Confirm with the cited official source.',
  };
  if (p.data !== undefined) result.data = p.data;
  if (p.extra) Object.assign(result, p.extra);
  return result;
}
