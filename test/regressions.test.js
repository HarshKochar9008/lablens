// Regression tests for wrong answers and crashes found by asking the live service real questions
// (27 Dec 2026). Reply shapes are cut down from the real upstream replies.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { route } from './fixtures.js';

const { MINERS } = await import('../src/miners/index.js');
const { clearCache } = await import('../src/http.js');
const text = await import('../src/text.js');
const ask = (key, q) => MINERS.find(m => m.key === key).module.answer(q);

let calls = [];
let routes = [];
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
// First matching [substring-or-regex, body | (URL, init) => body | Response] wins, then the shared fixtures.
function mock(...r) { routes = r; }

beforeEach(() => {
  calls = []; routes = []; clearCache();
  globalThis.fetch = async (url, init) => {
    const s = String(url);
    const decoded = decodeURIComponent(s.replace(/\+/g, ' '));
    calls.push(decoded);
    for (const [m, body] of routes) {
      if (!(m instanceof RegExp ? m.test(decoded) : decoded.includes(m))) continue;
      const b = typeof body === 'function' ? body(new URL(s), init) : body;
      return b instanceof Response ? b : reply(b ?? { error: 'not found' }, b ? 200 : 404);
    }
    const b = route(s);
    return reply(b ?? { error: 'not found' }, b ? 200 : 404);
  };
});
afterEach(() => { for (const k of ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL']) delete process.env[k]; });

// --- text parsing ---

test('countries are found next to punctuation, as abbreviations and as aliases', () => {
  const cases = {
    'type 2 diabetes in India.': ['India'], 'trials in India?': ['India'], 'trials (India)': ['India'], "India's trials": ['India'],
    'melanoma in the UK.': ['United Kingdom'], 'melanoma in the U.K.': ['United Kingdom'], 'in England, please': ['United Kingdom'],
    'in the United States.': ['United States'], 'in the U.S.': ['United States'], 'in the U.S.A.': ['United States'], 'US trials': ['United States'], 'obesity, US': ['United States'],
    'Germany/France': ['Germany', 'France'], 'trials in South Korea.': ['Korea'], 'in Uganda.': ['Uganda'],
    'trials that help us sleep': [], 'indiana university trials': [],
  };
  for (const [q, want] of Object.entries(cases)) assert.deepEqual(text.detectCountries(q).sort(), [...want].sort(), q);
});

test('statuses: "not yet recruiting" and "active, not recruiting" do not also mean recruiting', () => {
  assert.deepEqual(text.detectStatuses('not yet recruiting malaria trials'), ['NOT_YET_RECRUITING']);
  assert.deepEqual(text.detectStatuses('active, not recruiting breast cancer trials'), ['ACTIVE_NOT_RECRUITING']);
  assert.deepEqual(text.detectStatuses('recruiting trials'), ['RECRUITING']);
  assert.deepEqual(text.detectStatuses('recruiting or not yet recruiting').sort(), ['NOT_YET_RECRUITING', 'RECRUITING']);
});

test('key terms keep "vitamin D" and "hepatitis B", drop "yet" and "2/3"', () => {
  assert.deepEqual(text.keyTerms('systematic reviews on vitamin D and fractures'), ['vitamin D', 'fractures']);
  assert.deepEqual(text.keyTerms('ICD-10 code for hepatitis B'), ['hepatitis B']);
  assert.deepEqual(text.keyTerms('not yet recruiting malaria vaccine trials'), ['malaria', 'vaccine']);
  assert.deepEqual(text.keyTerms('Completed phase 2/3 trials of semaglutide'), ['semaglutide']);
});

test('clipSentence ends on a complete sentence', () => {
  assert.equal(text.clipSentence('One is here. Two is e.g. longer than that. Three.', 45), 'One is here. Two is e.g. longer than that.');
  assert.equal(text.clipSentence('Short.', 45), 'Short.');
  assert.match(text.clipSentence('no sentence end anywhere in this text at all', 20), /…$/);
});

// --- trials ---

test('trials: "in India." filters by India', async () => {
  const out = await ask('trials', 'Find recruiting phase 3 clinical trials for type 2 diabetes in India.');
  assert.deepEqual(out.data.query.countries, ['India']);
  assert.match(calls.find(c => c.includes('clinicaltrials.gov')), /AREA\[LocationCountry\]"India"/);
  assert.match(out.answer, /in India/);
});

test('trials: country aliases are not searched as terms', async () => {
  const out = await ask('trials', 'diabetes trials in the USA');
  assert.equal(out.data.query.terms, 'diabetes');
  assert.deepEqual(out.data.query.countries, ['United States']);
});

test('trials: when filters have to be dropped the answer says so and does not claim them', async () => {
  mock(['filter.advanced', { totalCount: 0, studies: [] }]);
  const out = await ask('trials', 'phase 3 diabetes trials in Kenya');
  assert.match(out.answer, /no registered stud(y|ies) match.*Kenya/i);
  assert.doesNotMatch(out.answer, /matching "diabetes" \(phase 3/);
  assert.deepEqual(out.data.query.countries, []);
  assert.ok(out.limitations.length);
});

test('trials: an off-topic question is not answered with random trials', async () => {
  mock(['clinicaltrials.gov', () => route('https://clinicaltrials.gov/api/v2/studies?query.term=diabetes')]);
  const out = await ask('trials', 'What is the capital of Australia?');
  assert.notEqual(out.coverage, 'specialist');
});

test('trials: a registry outage is not reported as "no studies"', async () => {
  mock(['clinicaltrials.gov', () => reply({}, 503)]);
  const out = await ask('trials', 'recruiting diabetes trials in India');
  assert.doesNotMatch(out.answer, /returned no registered studies/);
  assert.match(out.answer, /could not be reached/);
});

// --- LLM composer ---

const llm = content => ['llm.test', { choices: [content] }];
function llmOn() { process.env.LLM_BASE_URL = 'https://llm.test/v1'; process.env.LLM_API_KEY = 'k'; process.env.LLM_MODEL = 'm'; }
const Q = 'What is the LOINC code for HbA1c?'; // a single-record answer, so the model may write it

test('composer: a reply cut by the token limit falls back to the template', async () => {
  llmOn();
  mock(llm({ finish_reason: 'length', message: { content: 'HbA1c is measured in whole blood from an EDTA tube. The code is LOINC 4548-4, reported for HEMOGLOBIN' } }));
  const out = await ask('labtests', Q);
  assert.equal(out.composed_by, 'template');
  assert.match(out.answer, /\.$/);
});

test('composer: an unfinished sentence falls back even when finish_reason is stop', async () => {
  llmOn();
  mock(llm({ finish_reason: 'stop', message: { content: 'HbA1c is measured in whole blood from an EDTA tube. The code is LOINC 4548-4 for HEMOGLOBIN' } }));
  assert.equal((await ask('labtests', Q)).composed_by, 'template');
});

test('composer: a trailing citation still counts as a finished sentence', async () => {
  llmOn();
  mock(llm({ finish_reason: 'stop', message: { content: 'HbA1c is measured in whole blood from an EDTA tube and is coded LOINC 4548-4. [1]' } }));
  assert.equal((await ask('labtests', Q)).composed_by, 'llm');
});

test('composer: an identifier that is not in the evidence is rejected', async () => {
  llmOn();
  mock(llm({ finish_reason: 'stop', message: { content: 'HbA1c is measured in whole blood from an EDTA tube and is coded LOINC 4549-2 [1].' } }));
  assert.equal((await ask('labtests', Q)).composed_by, 'template');
});

// --- recalls ---

const recall = (over = {}) => ({
  recall_number: 'Z-0001-2026', classification: 'Class I', status: 'Ongoing', product_description: 'Infusion pump', reason_for_recall: 'Battery fault.',
  recalling_firm: 'Acme', recall_initiation_date: '20260601', report_date: '20260708', ...over,
});

test('recalls: "class I recalls of infusion pumps" searches devices, class I, singular and plural', async () => {
  mock(['/device/enforcement.json', { meta: { results: { total: 86 } }, results: [recall()] }]);
  const out = await ask('recalls', 'Recent class I recalls of infusion pumps');
  assert.equal(out.data.category, 'device');
  const url = calls.find(c => c.includes('/device/enforcement.json'));
  assert.match(url, /classification\.exact:"Class I"/);
  assert.match(url, /"infusion pump"/);
  assert.doesNotMatch(url, /description:"class/i);
  assert.match(out.answer, /86 Class I device recall records matching "infusion pumps"/);
});

test('recalls: each food term may match the product or the reason', async () => {
  mock(['/food/enforcement.json', { meta: { results: { total: 200 } }, results: [recall({ recall_number: 'H-1-2027' })] }]);
  await ask('recalls', 'Food recalls for listeria in cheese in 2024');
  const url = calls.find(c => c.includes('/food/enforcement.json'));
  assert.match(url, /\(product_description:"cheese"[^)]* reason_for_recall:"cheese"[^)]*\) AND/);
  assert.match(url, /report_date:\[20240101 TO 20241231\]/);
  assert.doesNotMatch(url, /"Food"/);
});

test('recalls: a known drug with no recalls gets a direct "none listed" answer', async () => {
  const out = await ask('recalls', 'Any recalls of atorvastatin?');
  assert.equal(out.coverage, 'specialist');
  assert.equal(out.data.total_matches, 0);
  assert.match(out.answer, /no drug recall records matching "atorvastatin"/);
});

test('recalls: an openFDA outage is not reported as "no recalls"', async () => {
  mock(['api.fda.gov', () => reply({}, 429)]);
  const out = await ask('recalls', 'Any recalls of atorvastatin?');
  assert.doesNotMatch(out.answer, /no drug recall/);
  assert.match(out.answer, /could not be reached/);
});

test('recalls: an off-topic question is not answered with a random recall', async () => {
  mock(['enforcement.json', { meta: { results: { total: 1 } }, results: [recall()] }]);
  assert.notEqual((await ask('recalls', 'What is the capital of Australia?')).coverage, 'specialist');
});

// --- drug labels ---

test('druglabel: single-ingredient question asks for single-ingredient prescription labels', async () => {
  await ask('druglabel', 'contraindications for metformin');
  const url = calls.find(c => c.includes('/label.json'));
  assert.match(url, /AND NOT openfda\.generic_name:"and"/);
  assert.match(url, /HUMAN PRESCRIPTION DRUG/);
});

test('druglabel: a brand question looks up that brand only, and says when it is missing', async () => {
  mock([/label\.json.*brand_name/, () => null]);
  const out = await ask('druglabel', 'contraindications for Glucophage');
  const brand = calls.find(c => c.includes('openfda.brand_name'));
  assert.doesNotMatch(brand, /brand_name:"metformin"/);
  assert.match(out.answer, /No label is indexed under the brand name Glucophage/);
});

// --- rxnorm ---

test('rxnorm: reverse lookup of an RxCUI', async () => {
  const out = await ask('rxnorm', 'What drug is RxCUI 6809?');
  assert.equal(out.data.name, 'metformin');
});

test('rxnorm: a combination brand reports its own products, not those of one ingredient', async () => {
  const g = (tty, ...names) => ({ tty, conceptProperties: names.map((name, i) => ({ rxcui: String(i + 1), name, tty })) });
  mock([/rxcui\.json.*janumet/i, { idGroup: { rxnormId: ['1372738'] } }],
    ['/rxcui/1372738/properties.json', { properties: { rxcui: '1372738', name: 'Janumet', tty: 'BN' } }],
    ['/rxcui/1372738/related.json', u => ({ relatedGroup: { conceptGroup: u.searchParams.get('tty').includes('SCD')
      ? [g('BN', 'Janumet'), g('SCD', 'metformin / sitagliptin Oral Tablet'), g('SBD', 'x [Janumet]')] : [g('IN', 'sitagliptin', 'metformin')] } })]);
  const out = await ask('rxnorm', 'Janumet active ingredients');
  assert.match(out.answer, /sitagliptin .*metformin/);
  assert.match(out.answer, /1 generic clinical drug and 1 branded product for Janumet/);
});

// --- genes ---

const gene = (id, name) => ({ [id]: { name, description: name, organism: { scientificname: 'Homo sapiens' } } });

test('genes: an alias resolves to the official symbol before Ensembl and UniProt are asked', async () => {
  mock(['esearch', { esearchresult: { idlist: ['99', '2064'] } }],
    ['esummary', { result: { ...gene('99', 'OTHER'), ...gene('2064', 'ERBB2') } }],
    ['rest.ensembl.org/lookup/symbol/homo_sapiens/OTHER', { id: 'ENSG0', assembly_name: 'GRCh38' }]);
  const out = await ask('genes', 'What does OTHER encode?');
  assert.equal(out.data.ncbi_gene.symbol, 'OTHER');
  mock(['esearch', { esearchresult: { idlist: ['2064'] } }], ['esummary', { result: gene('2064', 'ERBB2') }],
    ['homo_sapiens/ERBB2', { id: 'ENSG00000141736', assembly_name: 'GRCh38' }]);
  const her2 = await ask('genes', 'What does HER2 encode?');
  assert.equal(her2.data.ensembl.id, 'ENSG00000141736');
  assert.ok(calls.some(c => c.includes('gene_exact:ERBB2')));
});

test('genes: lowercase symbols are recognised with a digit or next to the word gene', async () => {
  const { detectGeneSymbols } = await import('../src/miners/genes.js');
  assert.deepEqual(detectGeneSymbols('What is p53?'), ['p53']);
  assert.deepEqual(detectGeneSymbols('Which chromosome is the hbb gene on?'), ['hbb']);
  assert.deepEqual(detectGeneSymbols('what does the gene cftr do'), ['cftr']);
  assert.deepEqual(detectGeneSymbols('Where is the gene located'), []);
  assert.deepEqual(detectGeneSymbols('What is the capital of Australia?'), []);
});

// --- lab tests ---

const conv = async q => (await ask('labtests', q)).data.conversion;

test('labtests: thousands separators and ranges are read correctly', async () => {
  assert.equal((await conv('Convert triglycerides 1,200 mg/dL to mmol/L')).value, 13.5);
  assert.equal((await conv('HbA1c 7,5 % in mmol/mol')).value, 58.5);
  assert.equal((await conv('fasting glucose 100-126 mg/dL in mmol/L')).value, 6.99);
});

test('labtests: other units of the same quantity are rescaled in code', async () => {
  assert.equal((await conv('Convert CRP 5 mg/dL to mg/L')).value, 50);
  assert.equal((await conv('Convert troponin I 0.04 ng/mL to ng/L')).value, 40);
  assert.equal((await conv('haemoglobin 135 g/L in g/dL')).value, 13.5);
  assert.equal((await conv('creatinine 0.088 mmol/L in mg/dL')).value, 0.995);
  assert.equal((await conv('vitamin d 50 nmol/L to ng/mL')).value, 20);
});

test('labtests: a target unit that is not supported is not silently replaced', async () => {
  const out = await ask('labtests', 'Convert haemoglobin 13.5 g/dL to mmol/L');
  assert.match(out.answer, /no conversion to mmol\/L/i);
});

test('labtests: small values keep significant digits', async () => {
  assert.equal((await conv('troponin 0.0004 ng/mL in µg/L')).value, 0.0004);
});

test('labtests: a urine or CSF question never gets the serum code', async () => {
  const rows = [['1-1', 'Methadone [Mass/volume] in Urine -- adjusted for urine creatinine', 'Methadone^^adjusted'], ['2-2', 'Creatinine renal clearance in Urine', 'Creatinine renal clearance'], ['2161-8', 'Creatinine [Mass/volume] in Urine', 'Creatinine']];
  mock(['loinc_items', [3, [], null, rows]]);
  const out = await ask('labtests', 'urine creatinine LOINC code');
  assert.doesNotMatch(out.answer, /2160-0/);
  assert.equal(out.data.candidates[0].loinc, '2161-8');
});

test('labtests: LOINC search sends only the analyte and skips the question filter', async () => {
  mock(['loinc_items', [1, [], null, [['33959-8', 'Procalcitonin [Mass/volume] in Serum or Plasma', 'Procalcitonin']]]]);
  const out = await ask('labtests', 'What is the LOINC for serum procalcitonin?');
  assert.equal(out.data.candidates[0].loinc, '33959-8');
  const u = calls.find(c => c.includes('loinc_items'));
  assert.doesNotMatch(u, /type=question|terms=[^&]*loinc/i);
});

test('labtests: a misspelt test name is matched and flagged', async () => {
  const out = await ask('labtests', 'Creatinin 1.2 mg/dL to umol/L');
  assert.equal(out.data.conversion.value, 106);
  assert.match(out.answer, /read "creatinin" as "creatinine"/i);
});

// --- ICD-10 ---

test('icd10: U codes are recognised (COVID-19)', async () => {
  mock(['icd10cm', [1, ['U07.1'], null, [['U07.1', 'COVID-19']]]]);
  const out = await ask('icd10', 'What is U07.1?');
  assert.equal(out.data.mode, 'code_to_title');
});

test('icd10: the plain condition ranks its unspecified code first', async () => {
  mock(['icd10cm', [4, [], null, [['J45.998', 'Other asthma'], ['J82.83', 'Eosinophilic asthma'], ['J45.909', 'Unspecified asthma, uncomplicated'], ['J45.991', 'Cough variant asthma']]]]);
  assert.match((await ask('icd10', 'ICD-10 code for asthma')).brief, /^J45\.909/);
});

test('icd10: lay names go through the NLM conditions table, not a one-word match', async () => {
  mock(['conditions/v3', [1, [], null, [['Myocardial infarction', 'Heart attack (myocardial infarction)', 'I21.9']]]],
    [/icd10cm.*terms=I21\.9/, [1, [], null, [['I21.9', 'Acute myocardial infarction, unspecified']]]],
    [/icd10cm.*terms=heart(&|$)/, [273, [], null, [['I11.0', 'Hypertensive heart disease with heart failure']]]]);
  const out = await ask('icd10', 'ICD 10 code for heart attack');
  assert.match(out.brief, /^I21\.9: Acute myocardial infarction/);
  assert.doesNotMatch(out.answer, /I11\.0/);
});

test('icd10: a code that does not exist is reported as such, with its category', async () => {
  mock([/icd10cm.*terms=Z99(&|$)/, [7, [], null, [['Z99.2', 'Dependence on renal dialysis']]]]);
  const out = await ask('icd10', 'What is code Z99.999?');
  assert.equal(out.coverage, 'specialist');
  assert.match(out.answer, /Z99\.999 is not a code in/);
  assert.match(out.answer, /Z99\.2/);
});

// --- evidence ---

test('evidence: searches titles and abstracts first, with phrases kept together', async () => {
  await ask('evidence', 'Systematic reviews on vitamin D supplementation and fractures');
  assert.match(calls.find(c => c.includes('europepmc')), /TITLE_ABS:"vitamin D" AND TITLE_ABS:"supplementation" AND TITLE_ABS:"fractures"/);
});

// --- fetch layer ---

test('fetch: a 429 or 503 is retried once', async () => {
  const { fetchJson } = await import('../src/http.js');
  let n = 0;
  mock(['retry.test', () => (++n === 1 ? reply({}, 503) : { ok: 1 })]);
  assert.deepEqual(await fetchJson('https://retry.test/x'), { ok: 1 });
  assert.equal(n, 2);
});

test('fetch: the cache is bounded by size, not only by entry count', async () => {
  const { fetchJson, cacheStats } = await import('../src/http.js');
  const big = 'x'.repeat(3 * 1024 * 1024);
  mock(['big.test', { big }]);
  for (let i = 0; i < 20; i++) await fetchJson('https://big.test/' + i);
  assert.ok(cacheStats().bytes <= 32 * 1024 * 1024, `${cacheStats().bytes} bytes cached`);
  assert.ok(cacheStats().entries < 20);
});

test('fetch: a dropped connection is retried once, a timeout is not', async () => {
  const { fetchJson } = await import('../src/http.js');
  let n = 0;
  mock(['drop.test', () => { if (++n === 1) throw new TypeError('fetch failed'); return { ok: 1 }; }]);
  assert.deepEqual(await fetchJson('https://drop.test/x'), { ok: 1 });
  n = 0;
  mock(['slow.test', () => { n++; throw new DOMException('timed out', 'TimeoutError'); }]);
  await assert.rejects(fetchJson('https://slow.test/x'));
  assert.equal(n, 1);
});

test('composer: typographic hyphens in identifiers become plain ones and are still checked', async () => {
  llmOn();
  mock(llm({ finish_reason: 'stop', message: { content: 'HbA1c is measured in whole blood from an EDTA tube and is coded LOINC 4548\u20114 [1].' } }));
  const out = await ask('labtests', Q);
  assert.equal(out.composed_by, 'llm');
  assert.match(out.answer, /LOINC 4548-4 /);
  clearCache();
  mock(llm({ finish_reason: 'stop', message: { content: 'HbA1c is measured in whole blood from an EDTA tube and is coded LOINC 4549\u20112 [1].' } }));
  assert.equal((await ask('labtests', Q)).composed_by, 'template');
});

test('composer: the model is not used when only some of the matches are listed', async () => {
  llmOn();
  mock(llm({ finish_reason: 'stop', message: { content: 'ClinicalTrials.gov shows three recruiting phase 3 studies for diabetes in India: NCT05000001 and others [1].' } }));
  const out = await ask('trials', 'recruiting phase 3 diabetes trials in India');
  assert.equal(out.composed_by, 'template');
  assert.match(out.answer, /24 registered studies/);
  assert.ok(!calls.some(c => c.includes('llm.test')));
});

test('trials: one passing mention of a word does not make a question on-topic', async () => {
  const s = t => ({ protocolSection: { identificationModule: { nctId: 'NCT00000001', briefTitle: t } } });
  mock(['clinicaltrials.gov', { totalCount: 400, studies: [s('Vaccination in the Australian Capital Territory'), s('A cancer study'), s('A retatrutide study')] }]);
  assert.notEqual((await ask('trials', 'What is the capital of Australia?')).coverage, 'specialist');
});

test('genes: an unreachable database is reported, not shown as "no record"', async () => {
  mock(['rest.uniprot.org', () => reply({}, 503)]);
  const out = await ask('genes', 'CFTR identifiers');
  assert.match(out.answer, /UniProt could not be reached/);
  assert.doesNotMatch(out.brief, /no UniProt/);
});

test('evidence: the year in "since 2020" is a filter, not a search word', async () => {
  const out = await ask('evidence', 'metformin mortality since 2020');
  assert.equal(out.data.query, 'metformin mortality');
  assert.match(out.data.year_filter, /2020 TO/);
});

test('icd10: "hepatitis B" does not match codes that merely start with B', async () => {
  mock(['icd10cm', [3, [], null, [['B00.81', 'Herpesviral hepatitis'], ['B16.0', 'Acute hepatitis B with delta-agent with hepatic coma'], ['B19.10', 'Unspecified viral hepatitis B without hepatic coma']]]]);
  const out = await ask('icd10', 'hepatitis B icd 10');
  assert.equal(out.data.total_matches, 2);
  assert.match(out.brief, /^B19\.10/);
});

test('labtests: a CSF question searches for the CSF code', async () => {
  mock(['loinc_items', [2, [], null, [['2339-0', 'Glucose [Mass/volume] in Blood', 'Glucose'], ['2342-4', 'Glucose [Mass/volume] in Cerebral spinal fluid', 'Glucose']]]]);
  const out = await ask('labtests', 'CSF glucose LOINC code');
  assert.match(calls.find(c => c.includes('loinc_items')), /glucose cerebral spinal fluid/);
  assert.equal(out.data.candidates[0].loinc, '2342-4');
});

test('evidence: "primary prevention" stays whole and design words are not searched twice', async () => {
  const out = await ask('evidence', 'guidelines on metformin for primary prevention');
  assert.equal(out.data.query, 'metformin primary prevention');
});

test('icd10: "stroke" leads with the code NLM lists for it, not a rare syndrome', async () => {
  mock(['conditions/v3', [1, [], null, [['Stroke', 'Stroke', 'I63.9']]]],
    [/icd10cm.*terms=I63\.9/, [1, [], null, [['I63.9', 'Cerebral infarction, unspecified']]]],
    [/icd10cm.*terms=stroke/, [2, [], null, [['G46.4', 'Cerebellar stroke syndrome'], ['Z82.3', 'Family history of stroke']]]]);
  const out = await ask('icd10', 'stroke icd-10 code');
  assert.match(out.brief, /^I63\.9/);
  assert.equal(out.data.codes.length, 3);
});

test('icd10: "flu" is influenza, not fluke infection', async () => {
  mock(['conditions/v3', [2, [], null, [['Viral flu syndrome', 'Viral flu syndrome', 'J06.9'], ['Influenza', 'Flu (Influenza)', 'J11.1']]]],
    [/icd10cm.*terms=J11\.1/, [1, [], null, [['J11.1', 'Influenza due to unidentified influenza virus with other respiratory manifestations']]]],
    [/icd10cm.*terms=flu/, [2, [], null, [['B66.9', 'Fluke infection, unspecified'], ['T50.0X5A', 'Adverse effect of fluid']]]]);
  assert.match((await ask('icd10', 'icd 10 for flu')).brief, /^J11\.1/);
});
