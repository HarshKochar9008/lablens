#!/usr/bin/env node
// Track 3 (Evaluation Pool Material): turn MLT MCQs you authored into Telegraph eval-pool rows.
//
//   node eval-pool/mcq-to-evalpool.js my-mcqs.json [--intent QUESTION_ANSWERING_GENERAL] [--out eval-pool/out/rows.jsonl]
//
// Input: a JSON array of
//   { "question": "...", "options": ["A","B","C","D"], "answer": 2 | "C text",
//     "explanation": "why", "reference": "Textbook, edition, page", "reference_url": "https://..." }
// Output: JSON Lines, one preference_pair row per MCQ, in the format of
// anjoman.ai/docs/scoring/contribute-evaluation-data (prompt, truth, chosen, rejected, provenance).
//
// The pool keeps only rows you can stand behind: every truth must be checked by you against the
// reference. Rows are credited to the wallet that signs the upload (see eval-pool/UPLOAD.md).

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const input = args.find(a => !a.startsWith('--'));
const flag = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
const intent = flag('intent', 'QUESTION_ANSWERING_GENERAL');
const outPath = flag('out', 'eval-pool/out/rows.jsonl');
if (!input) { console.error('usage: node eval-pool/mcq-to-evalpool.js <mcqs.json> [--intent X] [--out file]'); process.exit(2); }

const norm = s => String(s || '').normalize('NFC').replace(/\s+/g, ' ').trim();
const shingles = s => { const w = norm(s).toLowerCase().split(' '); const out = new Set(); for (let i = 0; i < w.length - 2; i++) out.add(w.slice(i, i + 3).join(' ')); return out; };
const similarity = (a, b) => { const A = shingles(a), B = shingles(b); if (!A.size || !B.size) return 0; let n = 0; for (const x of A) if (B.has(x)) n++; return n / Math.min(A.size, B.size); };

const mcqs = JSON.parse(readFileSync(input, 'utf8'));
const rows = []; const problems = []; const seen = [];

mcqs.forEach((m, idx) => {
  const where = `item ${idx + 1}`;
  const q = norm(m.question);
  const opts = (m.options || []).map(norm);
  const correct = typeof m.answer === 'number' ? opts[m.answer] : norm(m.answer);
  if (!q || q.length < 16) return problems.push(`${where}: question shorter than 16 characters`);
  if (!correct || !opts.includes(correct)) return problems.push(`${where}: answer must be an option index or the exact option text`);
  const distractors = opts.filter(o => o !== correct);
  if (!distractors.length) return problems.push(`${where}: needs at least one wrong option`);
  if (!m.explanation || norm(m.explanation).length < 20) return problems.push(`${where}: add an explanation (the truth needs the reasoning, not just the letter)`);
  const dup = seen.findIndex(s => similarity(s, q) >= 0.85);
  if (dup >= 0) return problems.push(`${where}: near-duplicate of item ${dup + 1} (the pool rejects prompts ≥85% similar)`);
  seen.push(q);

  // Ask it as an open question (what miners actually get), keep the options as context.
  const prompt = `${q} Options: ${opts.map((o, i) => `(${String.fromCharCode(65 + i)}) ${o}`).join('; ')}. Give the correct option and a one-sentence reason.`;
  const truth = `The correct answer is "${correct}". ${norm(m.explanation)}${m.reference ? ' Reference: ' + norm(m.reference) + '.' : ''}`;
  // Hardest distractor = the one sharing most words with the correct answer.
  const overlap = d => d.toLowerCase().split(/\W+/).filter(w => w && correct.toLowerCase().includes(w)).length;
  const wrong = [...distractors].sort((a, b) => overlap(b) - overlap(a))[0];
  const row = {
    prompt: prompt.slice(0, 16000),
    truth: truth.slice(0, 32000),
    chosen: `"${correct}". ${norm(m.explanation).split(/(?<=\.)\s/)[0]}`,
    rejected: `"${wrong}". This is the standard choice in routine practice.`,
    label_kind: 'preference_pair',
    intent_id: intent,
    provenance: { source_kind: 'human', ...(m.reference_url ? { source_url: m.reference_url } : {}) },
  };
  if (row.truth.length < 8 || row.chosen.length < 8 || row.rejected.length < 8) return problems.push(`${where}: a field is under 8 characters`);
  if (row.chosen === row.rejected || row.truth === row.rejected) return problems.push(`${where}: chosen/rejected must differ`);
  rows.push(row);
});

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
console.log(`${rows.length} rows -> ${outPath} (intent ${intent})`);
if (problems.length) { console.log(`${problems.length} item(s) skipped:\n  ` + problems.join('\n  ')); }
console.log('Next: review every truth against its reference, then follow eval-pool/UPLOAD.md to sign and upload.');
