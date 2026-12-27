#!/usr/bin/env node
// Live end-to-end check of a deployed LabLens: every miner, every sample question.
//   BASE_URL=https://your-host node scripts/smoke.js
// Save the output: it is part of your hackathon evidence (inputs, results, latency).

import { MINERS } from '../src/miners/index.js';

const BASE = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
let fails = 0;
const rows = [];

// Miners run side by side; each miner's own questions run in order.
await Promise.all(MINERS.map(async m => {
  for (const question of [...m.samples, 'What is the capital of Australia?']) {
    const t0 = Date.now();
    try {
      const r = await fetch(`${BASE}/${m.key}/ask`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [m.param]: question }), signal: AbortSignal.timeout(90000),
      });
      const j = await r.json();
      const ok = r.status === 200 && j.answer && j.answer.length > 40;
      if (!ok) fails++;
      rows.push({ miner: m.slug, status: r.status, ms: Date.now() - t0, coverage: j.coverage, sources: j.source_count, brief: j.brief, question });
    } catch (e) {
      fails++;
      rows.push({ miner: m.slug, status: 'ERR ' + e.message, ms: Date.now() - t0, question });
    }
  }
}));
rows.sort((a, b) => a.miner.localeCompare(b.miner));

for (const r of rows) console.log(`${String(r.status).padEnd(4)} ${String(r.ms).padStart(6)}ms  ${r.miner.padEnd(18)} ${String(r.coverage || '').padEnd(10)} src=${r.sources ?? '-'}  Q: ${r.question}\n      → ${r.brief || ''}`);
console.log(`\n${rows.length - fails}/${rows.length} answered with a real answer.`);
process.exit(fails ? 1 : 0);
