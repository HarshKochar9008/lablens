import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installMockFetch } from './fixtures.js';

const calls = installMockFetch();
const { MINERS } = await import('../src/miners/index.js');
const { server } = await import('../server.js');
const ask = (key, q) => MINERS.find(m => m.key === key).module.answer(q);

function common(out, miner) {
  assert.equal(out.miner, miner);
  assert.ok(out.answer.length > 60, 'answer has substance');
  assert.ok(out.brief.length <= 80, 'brief <= 80 chars');
  assert.equal(out.source_count, out.sources.length);
  assert.ok(Array.isArray(out.sources));
}

test('trials: filters phase, status and country, returns NCT IDs', async () => {
  calls.length = 0;
  const out = await ask('trials', 'Find recruiting phase 3 trials for type 2 diabetes in India');
  common(out, 'lablens-trials');
  assert.equal(out.coverage, 'specialist');
  assert.match(out.answer, /NCT05000001/);
  assert.match(out.answer, /24 registered studies/);
  const url = new URL(calls.find(c => c.includes('clinicaltrials.gov')));
  assert.equal(url.searchParams.get('filter.overallStatus'), 'RECRUITING');
  assert.match(url.searchParams.get('filter.advanced'), /AREA\[Phase\]PHASE3/);
  assert.match(url.searchParams.get('filter.advanced'), /AREA\[LocationCountry\]"India"/);
  assert.equal(url.searchParams.get('query.term'), 'type 2 diabetes');
});

test('trials: NCT ID lookup', async () => {
  const out = await ask('trials', 'What is the status of NCT04368728?');
  common(out, 'lablens-trials');
  assert.match(out.answer, /NCT04368728.*completed/i);
  assert.equal(out.sources[0], 'https://clinicaltrials.gov/study/NCT04368728');
});

test('druglabel: quotes contraindications + boxed warning verbatim with version/date', async () => {
  const out = await ask('druglabel', 'What are the contraindications on the US label for metformin?');
  common(out, 'lablens-druglabel');
  assert.match(out.answer, /SPL version 21 effective 2026-12-10/);
  assert.match(out.answer, /Boxed warning \(verbatim excerpt\): "WARNING: LACTIC ACIDOSIS/);
  assert.match(out.answer, /Contraindications \(verbatim excerpt\): "Metformin hydrochloride tablets are contraindicated/);
  assert.doesNotMatch(out.answer, /"4 CONTRAINDICATIONS/);
  assert.doesNotMatch(out.answer, /Indications and usage/, 'only the asked-for section plus any boxed warning');
  assert.match(out.sources[0], /dailymed\.nlm\.nih\.gov.*setid=set-123/);
});

test('recalls: FDA enforcement with class and recall number', async () => {
  const out = await ask('recalls', 'Have there been FDA recalls of metformin?');
  common(out, 'lablens-recalls');
  assert.match(out.answer, /91 drug recall records/);
  assert.match(out.answer, /D-0657-2026 \(Class II, ongoing\)/);
});

test('rxnorm: brand -> ingredient, and spelling correction picks the closest suggestion', async () => {
  const a = await ask('rxnorm', 'What is the RxCUI and active ingredient of Glucophage?');
  common(a, 'lablens-rxnorm');
  assert.match(a.answer, /Glucophage \(RxCUI 151827, brand name\)/);
  assert.match(a.answer, /metformin \(RxCUI 6809\)/);
  const b = await ask('rxnorm', 'Normalise metfromin to RxNorm');
  assert.equal(b.data.corrected_to, 'metformin');
  assert.match(b.answer, /RxCUI 6809/);
});

test('genes: binds NCBI, Ensembl and UniProt identifiers', async () => {
  const out = await ask('genes', 'What protein does CFTR encode and which diseases is it linked to?');
  common(out, 'lablens-genes');
  assert.match(out.answer, /NCBI Gene ID 1080/);
  assert.match(out.answer, /Ensembl ENSG00000001626/);
  assert.match(out.answer, /UniProtKB P13569/);
  assert.match(out.answer, /Cystic fibrosis/);
});

test('labtests: unit conversion is computed in code', async () => {
  const a = await ask('labtests', 'Convert fasting glucose 126 mg/dL to mmol/L');
  common(a, 'lablens-labtests');
  assert.equal(a.data.loinc, '1558-6');
  assert.equal(a.data.loinc_confirmed, true);
  assert.equal(a.data.conversion.value, 6.99);
  const b = await ask('labtests', 'What is the LOINC code and tube for HbA1c, and what is 7% in IFCC units?');
  assert.equal(b.data.loinc, '4548-4');
  assert.equal(b.data.conversion.value, 53);
  assert.match(b.answer, /Lavender/);
  const c = await ask('labtests', 'What is the order of draw for blood collection tubes?');
  assert.match(c.answer, /Light blue \(sodium citrate\)/);
  const d = await ask('labtests', 'Creatinine 88 µmol/L in mg/dL?');
  assert.equal(d.data.conversion.value, 0.995);
  const e = await ask('labtests', 'ALT 40 U/L in SI units');
  assert.equal(e.data.conversion.value, 0.668);
  const f = await ask('labtests', 'potassium 4.5 mEq/L in mmol/L');
  assert.equal(f.data.conversion.value, 4.5);
});

test('icd10: code -> title, category, and condition -> codes', async () => {
  const a = await ask('icd10', 'What is ICD-10 code E11.9?');
  common(a, 'lablens-icd10');
  assert.match(a.answer, /E11\.9 is "Type 2 diabetes mellitus without complications"/);
  const b = await ask('icd10', 'What does E11 cover?');
  assert.match(b.answer, /category/);
  const c = await ask('icd10', 'ICD-10-CM codes for iron deficiency anemia');
  assert.match(c.answer, /D50\.9/);
});

test('evidence: design filter, retraction flag, ACADEMIC_SEARCH fields', async () => {
  calls.length = 0;
  const out = await ask('evidence', 'Recent randomised trials comparing SGLT2 inhibitors and GLP-1 agonists in type 2 diabetes');
  common(out, 'lablens-evidence');
  assert.ok(Array.isArray(out.paper_titles) && out.paper_titles.length === 2);
  assert.deepEqual(out.dois, ['10.1000/example.1']);
  assert.equal(out.total_matches, 650);
  assert.match(out.answer, /flagged as retracted/);
  const q = new URL(calls.find(c => c.includes('europepmc'))).searchParams.get('query');
  assert.match(q, /PUB_TYPE:"Randomized Controlled Trial"/);
  assert.match(q, /PUB_YEAR:\[\d{4} TO \d{4}\]/);
});

test('evidence: non-biomedical query falls back to Crossref', async () => {
  const out = await ask('evidence', 'transformer attention mechanism papers');
  assert.equal(out.data.source, 'Crossref');
  assert.match(out.answer, /Attention Is All You Need/);
});

test('out-of-domain question still gets a sourced fallback answer (never an error)', async () => {
  const out = await ask('trials', 'What is the GDP of India?');
  assert.equal(out.coverage, 'fallback');
  assert.match(out.answer, /economy of India/i);
  assert.ok(out.source_count >= 1);
});

test('HTTP server: POST /<miner>/ask returns 200 JSON, accepts query/question, CORS on', async () => {
  await new Promise(ok => server.listen(0, ok));
  const port = server.address().port;
  try {
    const r = await (await import('node:http')).default;
    const post = (path, body) => new Promise((resolve, reject) => {
      const req = r.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
        let data = ''; res.on('data', d => (data += d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: JSON.parse(data) }));
      });
      req.on('error', reject); req.end(JSON.stringify(body));
    });
    const a = await post('/labtests/ask', { question: 'Convert glucose 180 mg/dL to mmol/L' });
    assert.equal(a.status, 200);
    assert.equal(a.headers['access-control-allow-origin'], '*');
    assert.equal(a.json.data.conversion.value, 9.99);
    const b = await post('/evidence/ask', { query: 'metformin systematic review' });
    assert.equal(b.status, 200);
    assert.ok(b.json.total_matches > 0);
    const c = await post('/nope/ask', { question: 'x' });
    assert.equal(c.status, 404);
  } finally {
    server.close();
  }
});

test('LLM composer: used when LLM_* env is set, falls back to template on failure', async () => {
  process.env.LLM_BASE_URL = 'https://llm.test/v1'; process.env.LLM_API_KEY = 'test'; process.env.LLM_MODEL = 'm';
  const prev = globalThis.fetch;
  let sawPrompt = '';
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://llm.test/')) {
      sawPrompt = JSON.parse(init.body).messages[1].content;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'LOINC 4548-4 is the HbA1c code; 7% NGSP equals 53 mmol/mol IFCC [1].' } }] }), { status: 200 });
    }
    return prev(url, init);
  };
  try {
    const out = await ask('labtests', 'HbA1c 7% in mmol/mol?');
    assert.equal(out.composed_by, 'llm');
    assert.match(out.answer, /53 mmol\/mol/);
    assert.match(sawPrompt, /Evidence JSON/);
    globalThis.fetch = async (url, init) => String(url).startsWith('https://llm.test/') ? new Response('err', { status: 500 }) : prev(url, init);
    const out2 = await ask('labtests', 'HbA1c 8% in mmol/mol?');
    assert.equal(out2.composed_by, 'template');
  } finally {
    globalThis.fetch = prev;
    delete process.env.LLM_BASE_URL; delete process.env.LLM_API_KEY; delete process.env.LLM_MODEL;
  }
});
