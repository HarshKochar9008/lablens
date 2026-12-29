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

// Europe PMC replies in the shape of the real "core" records (29 Dec 2026).
const pub = (title, x = {}) => ({ title, pubYear: '2021', pmid: '1', doi: '10.1000/' + title.length, citedByCount: 0, journalInfo: { journal: { title: 'Test Journal' } }, pubTypeList: { pubType: ['Journal Article'] }, ...x });
const epmcReply = (list, hitCount = 500) => ({ hitCount, resultList: { result: list } });
const epmcQuery = () => calls.find(c => c.includes('europepmc'));
const STEP1 = '<h4>Background</h4>Obesity is common.<h4>Methods</h4>In this double-blind trial, we enrolled 1961 adults with obesity and randomly assigned them to semaglutide or placebo.<h4>Results</h4>Follow-up was complete in most participants. The mean change in body weight was -14.9% with semaglutide and -2.4% with placebo (95% CI, -13.4 to -11.5; P&lt;0.001).<h4>Conclusions</h4>Semaglutide was associated with sustained weight loss. The open-label extension is a limitation. (Funded by Example.)';

test('evidence: relative and closed date ranges become filters, not search words', async () => {
  const y = new Date().getUTCFullYear();
  const cases = {
    'Find peer-reviewed papers on CRISPR gene editing published in the last two years.': [`PUB_YEAR:[${y - 2} TO ${y}]`, 'CRISPR editing'],
    'CRISPR editing over the past 10 years': [`PUB_YEAR:[${y - 10} TO ${y}]`, 'CRISPR editing'],
    'Studies published between 2019 and 2022 on COVID fatigue': ['PUB_YEAR:[2019 TO 2022]', 'COVID fatigue'],
    'COVID fatigue between 2022 and 2019': ['PUB_YEAR:[2019 TO 2022]', 'COVID fatigue'],
    'COVID fatigue papers from 2021': ['PUB_YEAR:[2021 TO 3000]', 'COVID fatigue'],
    'COVID fatigue papers published in 2021': ['PUB_YEAR:[2021 TO 2021]', 'COVID fatigue'],
  };
  mock(['europepmc', epmcReply([pub('Any paper')])]);
  for (const [q, [years, query]] of Object.entries(cases)) {
    const out = await ask('evidence', q);
    assert.equal(out.data.year_filter, years, q);
    assert.equal(out.data.query, query, q);
  }
});

test('evidence: words about the request are not searched for', async () => {
  const cases = {
    'What does the evidence say about vitamin D supplementation for preventing fractures?': 'vitamin D supplementation fractures',
    'Has ivermectin been shown to work for COVID-19 in randomised trials?': 'ivermectin COVID-19',
    'Can you find me academic papers about microplastics in blood?': 'microplastics blood',
    'What are the most cited papers on CAR-T therapy for lymphoma?': 'CAR-T therapy lymphoma',
  };
  mock(['europepmc', epmcReply([pub('Any paper')])]);
  for (const [q, query] of Object.entries(cases)) assert.equal((await ask('evidence', q)).data.query, query, q);
});

test('evidence: a question that asks for trials and reviews searches for both', async () => {
  const out = await ask('evidence', 'Randomised trials and systematic reviews of metformin');
  assert.match(epmcQuery(), /Randomized Controlled Trial.* OR .*Systematic Review/);
  assert.match(out.answer, /trials and systematic reviews/);
  assert.match((await ask('evidence', 'Meta-analyses of randomised trials of metformin')).answer, /lists 650 systematic reviews/);
});

test('evidence: the well-cited paper on the topic comes before a passing mention', async () => {
  mock([/europepmc.*sort=CITED/, epmcReply([pub('Semaglutide in Adults with Obesity', { citedByCount: 4223 })])],
    ['europepmc', epmcReply([pub('Trevogrumab for muscle loss', { pubYear: '2026' })])]);
  const out = await ask('evidence', 'semaglutide for obesity');
  assert.deepEqual(out.paper_titles, ['Semaglutide in Adults with Obesity', 'Trevogrumab for muscle loss']);
});

test('evidence: the same paper from both searches is listed once', async () => {
  mock(['europepmc', epmcReply([pub('Semaglutide in Adults with Obesity')])]);
  assert.equal((await ask('evidence', 'semaglutide for obesity')).source_count, 1);
});

test('evidence: the answer quotes the measured result, sample size and limitation from the abstract', async () => {
  mock(['europepmc', epmcReply([pub('Semaglutide in Adults with Obesity', { abstractText: STEP1, pubTypeList: { pubType: ['Randomized Controlled Trial', 'Journal Article'] } })])]);
  const out = await ask('evidence', 'semaglutide for obesity');
  assert.match(out.answer, /randomised trial, 1961 adults/);
  assert.match(out.answer, /“The mean change in body weight was -14\.9% with semaglutide and -2\.4% with placebo \(95% CI, -13\.4 to -11\.5; P<0\.001\)\.”/);
  assert.match(out.answer, /“The open-label extension is a limitation\.”/);
  assert.equal(out.data.papers[0].sample_size, '1961 adults');
});

test('evidence: an abstract without headings gives its concluding sentence', async () => {
  mock(['europepmc', epmcReply([pub('Graph networks for molecules', { abstractText: 'Predicting properties is hard. We propose a model. Our results show that it beats earlier models on ten datasets. Code is available online.' })])]);
  assert.match((await ask('evidence', 'graph networks molecules')).answer, /“Our results show that it beats earlier models on ten datasets\.”/);
});

test('evidence: a paper without an abstract says so and reports no finding', async () => {
  mock(['europepmc', epmcReply([pub('Semaglutide in Adults with Obesity')])]);
  const out = await ask('evidence', 'semaglutide for obesity');
  assert.match(out.answer, /no abstract/i);
  assert.equal(out.data.papers[0].finding, null);
});

test('evidence: a screened count is not reported as the sample size', async () => {
  mock(['europepmc', epmcReply([pub('Semaglutide in Adults with Obesity', { abstractText: 'Of 5000 patients screened, 529 patients were randomly assigned to treatment.' })])]);
  assert.equal((await ask('evidence', 'semaglutide for obesity')).data.papers[0].sample_size, '529 patients');
});

test('evidence: titles and quotes contain no markup', async () => {
  mock(['europepmc', epmcReply([pub('Effect of &lt;i&gt;APOE4&lt;/i&gt; on <i>white matter</i>', { abstractText: '<h4>Conclusions</h4>H<sub>2</sub>O &amp; <bold>APOE4</bold> matter <xref rid="r1">here</xref> if p<a and b>c.' })])]);
  const out = await ask('evidence', 'APOE4 white matter');
  assert.equal(out.paper_titles[0], 'Effect of APOE4 on white matter');
  assert.match(out.answer, /“H2O & APOE4 matter here if p<a and b>c\.”/);
});

test('evidence: a retracted paper is named in a warning, listed last and never quoted', async () => {
  mock(['europepmc', epmcReply([pub('Ivermectin cures COVID-19', { citedByCount: 900, abstractText: '<h4>Conclusions</h4>Ivermectin cures it.', pubTypeList: { pubType: ['Retracted Publication'] } }), pub('Ivermectin for COVID-19: a trial', { doi: '10.1000/b' })])]);
  const out = await ask('evidence', 'ivermectin COVID-19');
  assert.equal(out.paper_titles.at(-1), 'Ivermectin cures COVID-19');
  assert.match(out.answer, /Warning: .*Ivermectin cures COVID-19.* flagged as retracted/);
  assert.doesNotMatch(out.answer, /Ivermectin cures it/);
});

test('evidence: correction notices are left out', async () => {
  mock(['europepmc', epmcReply([pub('Author Correction: Quantum error correction'), pub('Quantum error correction in practice', { doi: '10.1000/c' })])]);
  assert.deepEqual((await ask('evidence', 'quantum error correction')).paper_titles, ['Quantum error correction in practice']);
});

test('evidence: a long answer still ends with its caution', async () => {
  const long = '<h4>Methods</h4>We enrolled 1961 adults.<h4>Results</h4>The change was 5% ' + 'with a long explanation '.repeat(12) + '(P<0.001).<h4>Conclusions</h4>One limitation is ' + 'the long follow-up '.repeat(12) + 'here.';
  mock(['europepmc', epmcReply(Array.from({ length: 6 }, (_, i) => pub(`Semaglutide in adults with obesity and a rather long descriptive title number ${i}`, { doi: '10.1000/' + i, abstractText: long })))]);
  const out = await ask('evidence', 'semaglutide for obesity');
  assert.ok(out.answer.length <= 1800, `${out.answer.length} characters`);
  assert.match(out.answer, /full papers before relying on them\.$/);
});

test('evidence: powers of ten survive, and superscript reference numbers are dropped', async () => {
  mock(['europepmc', epmcReply([pub('Quantum error correction', { abstractText: '<h4>Conclusions</h4>Errors<sup>3-6</sup> occur once every 3 × 10<sup>9</sup> cycles per m<sup>2</sup>.' })])]);
  assert.match((await ask('evidence', 'quantum error correction')).answer, /“Errors occur once every 3 × 10\^9 cycles per m\^2\.”/);
});

test('evidence: only a stated weakness is given as a caveat', async () => {
  const caveat = async sentence => {
    clearCache();
    mock(['europepmc', epmcReply([pub('Semaglutide for obesity', { abstractText: `<h4>Results</h4>Weight fell by 5% (P<0.001). ${sentence}<h4>Conclusions</h4>It works.` })])]);
    return (await ask('evidence', 'semaglutide obesity')).data.papers[0].limitation;
  };
  for (const no of ['The effect was similar in subgroups (P-heterogeneity=0.26).', 'Logical performance is limited by rare correlated events.', 'We discuss the challenges and limitations that need to be overcome.', 'The model is efficient when training data is limited.']) assert.equal(await caveat(no), null, no);
  for (const yes of ['There was substantial heterogeneity between trials.', 'The certainty of evidence was low, a limitation of this review.', 'Larger trials are needed.', 'The evidence is limited by short follow-up.']) assert.equal(await caveat(yes), yes);
});

test('evidence: a guideline published in two journals is listed once', async () => {
  mock(['europepmc', epmcReply([pub('2023 Guideline for Atrial Fibrillation', { doi: '10.1000/a' }), pub('2023 guideline for atrial fibrillation.', { doi: '10.1000/b' })])]);
  assert.equal((await ask('evidence', 'atrial fibrillation')).source_count, 1);
});

test('evidence: a letter with the same title does not hide that the paper was retracted', async () => {
  const title = 'Bowel disease and developmental disorder in children';
  mock(['europepmc', epmcReply([
    pub(title, { pubTypeList: { pubType: ['Retracted Publication', 'Journal Article'] } }),
    pub(title, { pmid: '2', pubTypeList: { pubType: ['Letter', 'Comment'] } }),
    pub('Retraction--' + title, { pmid: '3', pubTypeList: { pubType: ['Retraction Notice'] } }),
  ])]);
  const out = await ask('evidence', 'bowel disease developmental disorder children');
  assert.match(out.answer, /Warning: .*Bowel disease.* flagged as retracted/);
  assert.doesNotMatch(out.answer, /Retraction--/);
});

test('evidence: a download notice is not quoted as the key sentence', async () => {
  mock(['europepmc', epmcReply([pub('Atrial fibrillation guide', { abstractText: 'This guide covers dosing in common clinical situations. Additional information and downloads can be found on a website (www.example.eu). The tool can be accessed at https://example.eu/tool.' })])]);
  assert.match((await ask('evidence', 'atrial fibrillation')).answer, /“This guide covers dosing in common clinical situations\.”/);
});

test('evidence: another form of the same word counts as a title match', async () => {
  mock(['europepmc', epmcReply([pub('Vitamin D status and fractures', { citedByCount: 5 }), pub('Supplemental Vitamin D and Incident Fractures')])]);
  assert.match((await ask('evidence', 'vitamin D supplementation fractures')).paper_titles[0], /^Supplemental/);
});

test('evidence: the sample size is the randomised total, and is left out when only one arm is given', async () => {
  const cases = {
    'A total of 902 participants received a run-in. After 20 weeks, 803 participants (89.0%; mean age 46 years) who tolerated it were randomized.': '803 participants',
    'We included 33 studies. 4719 and 4645 participants were randomised to therapy and control.': '33 studies',
    'A total of 1431 patients underwent randomization.': '1431 patients',
    'We randomly assigned 529 patients to drug or placebo. A total of 40 patients withdrew.': '529 patients',
    'Among 120 women with the condition, 60 were treated.': null,
    'The trial ran from August 2018 to April 2020 in adults without diabetes (N = 611), and participants were randomized 2:1.': null,
  };
  for (const [abstractText, size] of Object.entries(cases)) {
    clearCache();
    mock(['europepmc', epmcReply([pub('Semaglutide for obesity', { abstractText })])]);
    assert.equal((await ask('evidence', 'semaglutide obesity')).data.papers[0].sample_size, size, abstractText);
  }
});

test('evidence: quotes are promised only when there are some, and the topic is never blank', async () => {
  const out = await ask('evidence', 'what is the evidence');
  assert.equal(out.data.source, 'Crossref');
  assert.doesNotMatch(out.answer, /quoted from|matching ""/);
});

test('evidence: malformed abstracts cannot stall the server', async () => {
  const n = 2500;
  const bad = ['<h4>' + ' '.repeat(n), 'Results' + ' '.repeat(n), '1'.repeat(n), '1,'.repeat(n), 'a'.repeat(n) + '<sup>', '<sup>' + '1 '.repeat(n), '<a' + ' '.repeat(n), 'enrolled 12 ' + 'a-'.repeat(n), '12 patients '.repeat(n / 5)];
  for (const abstractText of bad) {
    clearCache();
    mock(['europepmc', epmcReply([pub('Semaglutide for obesity', { abstractText })])]);
    const t = performance.now();
    await ask('evidence', 'semaglutide obesity');
    assert.ok(performance.now() - t < 300, `${JSON.stringify(abstractText.slice(0, 12))} took ${Math.round(performance.now() - t)} ms`);
  }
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

// ===== Independent review, 27 Dec 2026: an uncertain match must fall back, not sound certain =====

const lab = async q => (await ask('labtests', q));

// --- recalls ---

const rxOnly = map => [/rxcui\.json/, u => { const id = map[u.searchParams.get('name').toLowerCase()]; return { idGroup: id ? { rxnormId: [id] } : {} }; }];
const props = (id, name, tty = 'IN') => [`/rxcui/${id}/properties.json`, { properties: { rxcui: id, name, tty } }];
const hits = (n, over) => ({ meta: { results: { total: n } }, results: [recall(over)] });

test('recalls: "romaine lettuce" is a food search, not lettuce allergenic extract', async () => {
  mock(rxOnly({ lettuce: '899448' }), props('899448', 'lettuce allergenic extract'),
    [/food\/enforcement.*lettuce/, hits(86, { recall_number: 'F-1-2026', product_description: 'Romaine lettuce' })]);
  const out = await ask('recalls', 'Has romaine lettuce been recalled by the FDA?');
  assert.equal(out.data.category, 'food');
  assert.equal(out.data.total_matches, 86);
});

test('recalls: foods not on the word list are still found through the food search', async () => {
  mock(rxOnly({ jackfruit: '1' }), props('1', 'jackfruit preparation'), [/food\/enforcement.*jackfruit/, hits(4)]);
  const out = await ask('recalls', 'Has jackfruit been recalled?');
  assert.equal(out.data.category, 'food');
});

test('recalls: ground beef finds food records and says meat is mostly a USDA matter', async () => {
  mock(rxOnly({ beef: '892599' }), props('892599', 'beef allergenic extract'), [/food\/enforcement.*beef/, hits(3)]);
  const out = await ask('recalls', 'Has ground beef been recalled?');
  assert.equal(out.data.category, 'food');
  assert.match(out.answer, /USDA/);
});

test('recalls: "eye drops" is not spelling-corrected into a drug', async () => {
  mock(rxOnly({ dops: '9' }), props('9', 'droxidopa'), ['spellingsuggestions.json?name=drops', { suggestionGroup: { suggestionList: { suggestion: ['dops'] } } }],
    [/drug\/enforcement.*"eye drops"/, hits(30)]);
  const out = await ask('recalls', 'Recall of eye drops for contamination');
  assert.equal(out.data.total_matches, 30);
  assert.doesNotMatch(out.answer, /droxidopa/i);
});

test('recalls: a drug with no records under its name still gets the keyword search', async () => {
  mock(rxOnly({ benzene: '1311295' }), props('1311295', 'benzene'), [/drug\/enforcement.*"sunscreen".*"benzene"/, hits(8)]);
  const out = await ask('recalls', 'Any recent recalls of sunscreen for benzene?');
  assert.equal(out.data.total_matches, 8);
  assert.match(out.data.subject, /sunscreen/);
});

test('recalls: everyday words that RxNorm also lists are not treated as the drug', async () => {
  mock(rxOnly({ water: '11295' }), props('11295', 'water'), [/drug\/enforcement.*"water"\)?$/, hits(900)], [/food\/enforcement.*"bottled water"/, hits(12)]);
  const out = await ask('recalls', 'Has bottled water been recalled?');
  assert.equal(out.data.total_matches, 12);
});

test('recalls: dropping words down to one unrelated word is not an answer', async () => {
  mock([/enforcement.*"baby"/, u => (/stroller/.test(decodeURIComponent(u.search)) ? null : hits(500))]);
  assert.notEqual((await ask('recalls', 'baby stroller recall')).coverage, 'specialist');
});

// --- lab tests ---

test('labtests: near names of other analytes never map to a curated test', async () => {
  mock(['loinc_items', [0, [], null, []]]);
  for (const q of ['LOINC for creatine kinase', 'haptoglobin tube', 'lactase level', 'amylose LOINC', 'platelet function test tube', 'platelet aggregation tube',
    'chlorine level', 'cholesteryl ester LOINC', 'lactate dehydrogenase LOINC', 'creatinine clearance LOINC', 'total iron binding capacity LOINC', 'ionized calcium LOINC',
    'hemoglobin electrophoresis tube', 'glucose 6 phosphate dehydrogenase tube', 'glucose tolerance test LOINC', 'indirect bilirubin LOINC', 'non-HDL cholesterol LOINC', 'hemoglobin A2 LOINC', 'calcitonin tube', '1,25-dihydroxy vitamin D LOINC']) {
    const out = await lab(q);
    assert.equal(out.data.loinc, undefined, `${q} -> ${out.data.name}`);
  }
});

test('labtests: known misspellings still work', async () => {
  for (const [q, id] of [['creatinin tube', 'creatinine'], ['cholestrol LOINC', 'cholesterol'], ['hemoglobine LOINC', 'hemoglobin'], ['triglicerides tube', 'triglycerides'], ['platlet count tube', 'platelets']]) {
    assert.equal((await lab(q)).data.test, id, q);
  }
});

test('labtests: a cutoff in the same unit is not the target unit', async () => {
  const out = await lab('Is a fasting glucose of 126 mg/dL above the 100 mg/dL cutoff? Give it in mmol/L.');
  assert.equal(out.data.conversion.value, 6.99);
  assert.match(out.answer, /100 mg\/dL = 5\.55 mmol\/L/);
});

test('labtests: with two values the one asked about is converted', async () => {
  const out = await lab('HbA1c rose from 6.5% to 8% - what is 8% in IFCC?');
  assert.equal(out.data.conversion.value, 63.9);
  assert.match(out.data.conversion.from, /^8 %/);
});

test('labtests: each value belongs to the analyte next to it', async () => {
  const out = await lab('glucose 126 mg/dL and creatinine 1.2 mg/dL in SI units');
  assert.equal(out.data.test, 'glucose');
  assert.equal(out.data.conversion.value, 6.99);
  assert.match(out.answer, /Creatinine[^.]*1\.2 mg\/dL = 106 µmol\/L/);
  assert.equal((await lab('Convert 5 mg/dL CRP to mg/L')).data.conversion.value, 50);
});

test('labtests: BUN and urea convert into each other', async () => {
  const a = (await lab('Convert BUN 20 mg/dL to urea mg/dL')).data.conversion;
  assert.equal(a.value, 42.8); assert.match(a.to, /urea/i);
  const b = (await lab('urea 6 mmol/L to BUN in mg/dL')).data.conversion;
  assert.equal(b.value, 16.8); assert.match(b.to, /mg\/dL.*urea nitrogen/i);
  assert.equal((await conv('Convert BUN 20 mg/dL to mmol/L')).value, 7.14);
  assert.equal((await conv('urea 42.8 mg/dL to BUN')).value, 20);
});

test('labtests: "urine" elsewhere in the question does not change the specimen', async () => {
  const a = await lab('A patient with low urine output has serum creatinine 2.5 mg/dL. Convert to umol/L.');
  assert.equal(a.data.conversion.value, 221);
  assert.equal(a.data.loinc, '2160-0');
  assert.equal((await conv('Convert glucose 7 mmol/L to mg/dL for a urine-negative patient')).value, 126);
});

test('labtests: a urine or CSF value is converted, with that specimen\'s codes', async () => {
  mock(['loinc_items', [1, [], null, [['2342-4', 'Glucose [Mass/volume] in Cerebrospinal Fluid', 'Glucose']]]]);
  const out = await lab('CSF glucose 40 mg/dL to mmol/L');
  assert.equal(out.data.conversion.value, 2.22);
  assert.equal(out.data.candidates[0].loinc, '2342-4');
  assert.doesNotMatch(out.answer, /2345-7/);
  const u = await lab('LOINC code for creatinine in a 24-hour urine');
  assert.equal(u.data.loinc, undefined);
});

test('labtests: troponin T is not troponin I; plain "troponin" says which was assumed', async () => {
  const t = await lab('Which tube is used for troponin T?');
  assert.equal(t.data.loinc, '6598-7');
  const plain = await lab('troponin tube');
  assert.equal(plain.data.loinc, '10839-9');
  assert.match(plain.answer, /does not say which troponin/i);
});

test('labtests: µIU/mL equals mIU/L for TSH', async () => {
  assert.equal((await conv('TSH 4.5 uIU/mL to mIU/L')).value, 4.5);
  assert.equal((await conv('TSH 4.5 µU/mL in mIU/L')).value, 4.5);
});

test('labtests: a mineral named outside a lab question is not a lab answer', async () => {
  assert.notEqual((await lab('Who directed Iron Man?')).coverage, 'specialist');
});

// --- drug labels ---

const lbl = (brand_name, generic_name, substance_name, more = {}) => ({
  id: brand_name, set_id: brand_name, version: '1', effective_time: '20261201', warnings: [`Warnings text for ${brand_name}.`], indications_and_usage: ['Uses pain.'],
  openfda: { brand_name: [brand_name], generic_name: [generic_name], substance_name, product_type: ['HUMAN OTC DRUG'], manufacturer_name: ['X'], route: ['ORAL'] }, ...more,
});
const brandMock = (id, brand, ingredientId, ingredient) => [rxOnly({ [brand.toLowerCase()]: id }), props(id, brand, 'BN'),
  [`/rxcui/${id}/related.json`, { relatedGroup: { conceptGroup: [{ tty: 'IN', conceptProperties: [{ rxcui: ingredientId, name: ingredient, tty: 'IN' }] }] } }]];
const lidocaine = lbl('Tylenol Precise', 'LIDOCAINE, MENTHOL', ['LIDOCAINE', 'MENTHOL']);

test('druglabel: a brand label must contain the brand\'s ingredient, and only that one', async () => {
  const combo = lbl('Tylenol PM Pack', 'ACETAMINOPHEN, DIPHENHYDRAMINE HYDROCHLORIDE', ['ACETAMINOPHEN', 'DIPHENHYDRAMINE HYDROCHLORIDE']);
  const plain = lbl('TYLENOL EXTRA STRENGTH', 'ACETAMINOPHEN', ['ACETAMINOPHEN'], { pregnancy_or_breast_feeding: ['If pregnant or breast-feeding, ask a health professional before use.'] });
  mock(...brandMock('202433', 'Tylenol', '161', 'acetaminophen'),
    ['label.json', u => { const s = decodeURIComponent(u.search); return /PRESCRIPTION/.test(s) ? null : { meta: { results: { total: 3 } }, results: /acetaminophen/.test(s) ? [combo, plain] : [lidocaine, combo, plain] }; }]);
  const out = await ask('druglabel', 'What are the warnings for Tylenol during pregnancy?');
  assert.equal(out.data.label.brand, 'TYLENOL EXTRA STRENGTH');
  assert.match(out.answer, /If pregnant or breast-feeding/);
});

test('druglabel: a boxed-warning question is answered even when the brand label has none', async () => {
  const rx = lbl('Ibuprofen', 'IBUPROFEN', ['IBUPROFEN'], { boxed_warning: ['WARNING: CARDIOVASCULAR RISK.'] });
  rx.openfda.product_type = ['HUMAN PRESCRIPTION DRUG'];
  mock(...brandMock('153010', 'Advil', '5640', 'ibuprofen'),
    ['label.json', u => { const s = decodeURIComponent(u.search); if (/brand_name/.test(s)) return /PRESCRIPTION/.test(s) ? null : { results: [lbl('Advil', 'IBUPROFEN', ['IBUPROFEN'])] }; return { results: [rx] }; }]);
  const out = await ask('druglabel', 'Boxed warning for Advil?');
  assert.match(out.answer, /Advil[^.]* has no boxed warning/);
  assert.match(out.answer, /prescription[^.]*ibuprofen[\s\S]*CARDIOVASCULAR RISK/i);
});

test('druglabel: a boxed-warning question on a label without one says so', async () => {
  mock(['label.json', { results: [lbl('Metformin', 'METFORMIN', ['METFORMIN'])] }]);
  assert.match((await ask('druglabel', 'Is there a boxed warning for metformin?')).answer, /has no boxed warning/);
});

// --- ICD-10 ---

const icdMock = (...rows) => [/icd10cm/, u => { const t = u.searchParams.get('terms'); const r = rows.filter(x => x[0].startsWith(t) || t.toLowerCase().split(' ').every(w => x[1].toLowerCase().includes(w))); return [r.length, [], null, r]; }];

test('icd10: tuberculosis does not lead with exposure or one rare site', async () => {
  mock(['conditions/v3', [2, [], null, [['Tuberculosis exposure', 'Tuberculosis (TB) exposure', 'Z20.1'], ['Tuberculosis - active', 'Tuberculosis - active', 'A15.9']]]],
    icdMock(['A18.39', 'Retroperitoneal tuberculosis'], ['A15.9', 'Respiratory tuberculosis unspecified'], ['Z20.1', 'Contact with and (suspected) exposure to tuberculosis']));
  assert.match((await ask('icd10', 'ICD-10 code for tuberculosis')).brief, /^A15\.9/);
});

test('icd10: breast cancer reaches C50, and family history of it reaches Z80.3', async () => {
  mock(['conditions/v3', [2, [], null, [['Breast cancer', 'Breast cancer', ''], ['Intraductal carcinoma', 'Intraductal carcinoma', 'C80.1']]]],
    icdMock(['C79.81', 'Secondary malignant neoplasm of breast'], ['C44.501', 'Unspecified malignant neoplasm of skin of breast'], ['Z80.3', 'Family history of malignant neoplasm of breast'],
      ['C50.911', 'Malignant neoplasm of unspecified site of right female breast'], ['C50.919', 'Malignant neoplasm of unspecified site of unspecified female breast']));
  const out = await ask('icd10', 'ICD-10 code for breast cancer');
  assert.match(out.brief, /^C50\.919/);
  assert.doesNotMatch(out.answer, /C80\.1/);
  assert.match((await ask('icd10', 'code for family history of breast cancer')).brief, /^Z80\.3/);
});

test('icd10: "diabetes" means diabetes mellitus', async () => {
  mock(['conditions/v3', [2, [], null, [['Diabetes mellitus', 'Diabetes mellitus (DM)', 'E11.9'], ['Diabetes insipidus', 'Diabetes insipidus', 'E23.2']]]],
    icdMock(['E23.2', 'Diabetes insipidus'], ['E11.9', 'Type 2 diabetes mellitus without complications']));
  assert.match((await ask('icd10', 'ICD-10 code for diabetes')).brief, /^E11\.9/);
  assert.match((await ask('icd10', 'ICD-10 code for diabetes insipidus')).brief, /^E23\.2/);
});

test('icd10: an abbreviation in brackets is matched; a changed meaning falls back', async () => {
  mock(['conditions/v3', u => (/heart attack$|^uti$/i.test(u.searchParams.get('terms')) ? [2, [], null, [['Urinary tract infection (UTI)', 'Urinary tract infection (UTI)', 'N39.0'], ['Myocardial infarction', 'Heart attack (myocardial infarction)', 'I21.9']]] : [0, [], null, []])],
    icdMock(['N39.0', 'Urinary tract infection, site not specified'], ['I21.9', 'Acute myocardial infarction, unspecified']));
  assert.match((await ask('icd10', 'code for UTI')).brief, /^N39\.0/);
  assert.notEqual((await ask('icd10', 'heart attack history code')).coverage, 'specialist');
});

// --- countries, genes, fetch layer ---

test('countries: regions and foods that contain a country name', () => {
  const cases = { 'trials in New South Wales': ['Australia'], 'Latin America trials': [], 'trials in New Mexico': ['United States'], 'New England Journal trial': [],
    'turkey allergy trials': [], 'Turkey allergy trials': [], 'trials in Turkey': ['Turkey'], 'Brazil nut allergy': [], 'South America trials': [], 'Northern Ireland trials': ['United Kingdom'], 'Wales trials': ['United Kingdom'], 'trials in America': ['United States'] };
  for (const [q, want] of Object.entries(cases)) assert.deepEqual(text.detectCountries(q), want, q);
});

test('trials: only the words of the detected country are removed from the search', async () => {
  const out = await ask('trials', 'turkey allergy diabetes trials in India');
  assert.match(out.data.query.terms, /turkey/);
});

test('genes: an unknown symbol (Ensembl 400) is not an outage', async () => {
  mock(['rest.ensembl.org', () => reply({ error: 'No valid lookup found' }, 400)]);
  const out = await ask('genes', 'CFTR identifiers');
  assert.doesNotMatch(out.answer, /could not be reached/);
  assert.match(out.brief, /no Ensembl/);
});

test('genes: everyday words and lowercase tokens need a gene question', async () => {
  mock(['esearch', { esearchresult: { idlist: ['1'] } }], ['esummary', { result: gene('1', 'CAT') }]);
  assert.notEqual((await ask('genes', 'What is a CAT scan?')).coverage, 'specialist');
  assert.notEqual((await ask('genes', 'Is vitamin b12 good for you?')).coverage, 'specialist');
  assert.equal((await ask('genes', 'Which chromosome is the CAT gene on?')).coverage, 'specialist');
});

test('rxnorm: an everyday word is a drug only in a drug question', async () => {
  mock(rxOnly({ water: '11295' }), props('11295', 'water'));
  assert.notEqual((await ask('rxnorm', 'What is the boiling point of water?')).coverage, 'specialist');
  assert.equal((await ask('rxnorm', 'What is the RxCUI for water?')).coverage, 'specialist');
});

// --- rxnorm: two drugs in one question ---

// name as asked: [RxCUI, RxNorm name, type, base ingredients]. RxNorm links salts (PIN) and combinations (MIN) to them.
const RX_DRUGS = {
  hydralazine: ['5470', 'hydralazine', 'IN', ['5470 hydralazine']], hydroxyzine: ['5553', 'hydroxyzine', 'IN', ['5553 hydroxyzine']],
  tylenol: ['202433', 'Tylenol', 'BN', ['161 acetaminophen']], panadol: ['202432', 'Panadol', 'BN', ['161 acetaminophen']],
  acetaminophen: ['161', 'acetaminophen', 'IN', ['161 acetaminophen']], paracetamol: ['161', 'acetaminophen', 'IN', ['161 acetaminophen']],
  janumet: ['700516', 'Janumet', 'BN', ['6809 metformin', '593411 sitagliptin']],
  metformin: ['6809', 'metformin', 'IN', ['6809 metformin']], glipizide: ['4821', 'glipizide', 'IN', ['4821 glipizide']],
  'metformin glipizide': ['352381', 'glipizide / metformin', 'MIN', ['6809 metformin', '4821 glipizide']],
  'metoprolol tartrate': ['203191', 'metoprolol tartrate', 'PIN', ['6918 metoprolol']], 'metoprolol succinate': ['221124', 'metoprolol succinate', 'PIN', ['6918 metoprolol']],
  augmentin: ['151392', 'Augmentin', 'BN', ['723 amoxicillin', '48203 clavulanate']], amoxicillin: ['723', 'amoxicillin', 'IN', ['723 amoxicillin']],
  'amoxicillin clavulanate': ['19711', 'amoxicillin / clavulanate', 'MIN', ['723 amoxicillin', '48203 clavulanate']], clavulanate: ['48203', 'clavulanate', 'IN', ['48203 clavulanate']],
  iron: ['90176', 'iron', 'IN', ['90176 iron']], cholesterol: ['2438', 'cholesterol', 'IN', ['2438 cholesterol']], coffee: ['1', 'coffee allergenic extract', 'IN', ['1 coffee']], tea: ['2', 'tea', 'IN', ['2 tea']],
};
const rxDrugs = (...first) => {
  const byId = id => Object.values(RX_DRUGS).find(d => d[0] === id);
  mock(...first, rxOnly(Object.fromEntries(Object.entries(RX_DRUGS).map(([k, d]) => [k, d[0]]))),
    [/spellingsuggestions.*hydralazin$/, { suggestionGroup: { suggestionList: { suggestion: ['hydralazine'] } } }],
    [/\/properties\.json/, u => { const d = byId(u.pathname.split('/').at(-2)); return { properties: { rxcui: d[0], name: d[1], tty: d[2] } }; }],
    [/\/related\.json/, u => ({ relatedGroup: { conceptGroup: [
      { tty: 'IN', conceptProperties: byId(u.pathname.split('/').at(-2))[3].map(i => ({ rxcui: i.split(' ')[0], name: i.split(' ')[1], tty: 'IN' })) },
      { tty: 'DF', conceptProperties: [{ rxcui: '317541', name: 'Oral Tablet', tty: 'DF' }] }] } })]);
};
const compared = async q => { const o = await ask('rxnorm', q); return [o.data.comparison, ...(o.data.drugs || []).map(d => d.name)]; };

test('rxnorm: both drugs in a comparison are looked up, whatever the wording', async () => {
  rxDrugs();
  for (const q of ['Is hydralazine the same drug as hydroxyzine?', 'Are hydralazine and hydroxyzine the same drug?', 'hydralazine vs hydroxyzine', 'Hydralazine vs. hydroxyzine',
    'What is the difference between hydralazine and hydroxyzine?', 'I want to compare hydralazine with hydroxyzine', 'How does hydralazine compare to hydroxyzine?',
    'Compare hydralazine and hydroxyzine with respect to ingredients', 'Is RxCUI 5470 the same as RxCUI 5553?', 'Can hydralazine be confused with hydroxyzine?']) {
    assert.deepEqual(await compared(q), ['different', 'hydralazine', 'hydroxyzine'], q);
  }
  const out = await ask('rxnorm', 'Is hydralazine the same drug as hydroxyzine?');
  assert.match(out.answer, /hydralazine and hydroxyzine are listed as different drugs.*closely related ingredients separately/);
  assert.match(out.answer, /RxCUI 5470.*RxCUI 5553/);
  assert.equal(out.source_count, 2);
});

test('rxnorm: names, brands and salts with the same ingredient are reported as the same ingredient', async () => {
  rxDrugs();
  assert.deepEqual(await compared('Are Tylenol and Panadol the same drug?'), ['same', 'Tylenol', 'Panadol']);
  assert.deepEqual(await compared('Is paracetamol the same as acetaminophen?'), ['same', 'acetaminophen', 'acetaminophen']);
  assert.deepEqual(await compared('metoprolol tartrate vs metoprolol succinate'), ['same', 'metoprolol tartrate', 'metoprolol succinate']);
  assert.match((await ask('rxnorm', 'metoprolol tartrate vs metoprolol succinate')).answer, /same active ingredient, metoprolol.*can still differ in salt/);
});

test('rxnorm: a combination is compared by all of its ingredients', async () => {
  rxDrugs();
  assert.deepEqual(await compared('metformin vs glipizide'), ['different', 'metformin', 'glipizide']);
  assert.deepEqual(await compared('Is Augmentin the same as amoxicillin and clavulanate?'), ['same', 'Augmentin', 'amoxicillin / clavulanate']);
  assert.deepEqual(await compared('Is Janumet the same as metformin?'), ['overlap', 'Janumet', 'metformin']);
  assert.match((await ask('rxnorm', 'Is Janumet the same as metformin?')).answer, /not the same.*metformin is in both.*sitagliptin/);
  assert.deepEqual(await compared('Compare Tylenol, Janumet and metformin'), ['overlap', 'Tylenol', 'Janumet', 'metformin']);
});

test('rxnorm: when RxNorm does not return the ingredients, two drugs are not called different', async () => {
  rxDrugs([/203191\/related/, null]);
  const out = await ask('rxnorm', 'metoprolol tartrate vs metoprolol succinate');
  assert.equal(out.data.comparison, 'unknown');
  assert.doesNotMatch(out.answer, /different drugs|same active/);
});

test('rxnorm: a name it cannot find is said so, and a corrected spelling is flagged', async () => {
  rxDrugs();
  const one = await ask('rxnorm', 'Is Tylenol the same as Zzyxol?');
  assert.equal(one.data.name, 'Tylenol');
  assert.match(one.answer, /^This miner could not match "Zzyxol"/);
  const fixed = await ask('rxnorm', 'hydroxyzine vs hydralazin');
  assert.equal(fixed.data.comparison, 'different');
  assert.match(fixed.limitations.join(), /"hydralazin" was spelling-corrected to "hydralazine"/);
});

test('rxnorm: the purpose of a comparison is not taken for one of the drugs', async () => {
  rxDrugs();
  for (const q of ['Compare metformin and glipizide for cholesterol', 'Compare metformin and glipizide in terms of cholesterol', 'Is metformin different from glipizide in people with high cholesterol?']) {
    assert.deepEqual(await compared(q), ['different', 'metformin', 'glipizide'], q);
  }
});

test('rxnorm: a comparison says that names outside the US market can mean something else', async () => {
  rxDrugs();
  assert.match((await ask('rxnorm', 'hydralazine vs hydroxyzine')).answer, /US market.*sold elsewhere/);
});

test('rxnorm: the language model cannot drop the caution from a comparison', async () => {
  llmOn();
  rxDrugs(['llm.test', { choices: [{ finish_reason: 'stop', message: { content: 'RxNorm lists hydralazine and hydroxyzine as distinct ingredients with no shared components [1][2].' } }] }]);
  const out = await ask('rxnorm', 'hydralazine vs hydroxyzine');
  assert.equal(out.composed_by, 'template');
  assert.match(out.answer, /listed as different drugs.*RxNorm covers the US market.*sold elsewhere.*RxCUI 5470/);
  assert.equal((await ask('rxnorm', 'hydralazine RxCUI')).answer.startsWith('RxNorm lists hydralazine and hydroxyzine'), true);
});

test('rxnorm: everyday words count as drugs only beside a real one, and a long list is cut', async () => {
  rxDrugs();
  assert.notEqual((await ask('rxnorm', 'Is coffee the same as tea?')).coverage, 'specialist');
  assert.deepEqual(await compared('iron vs metformin'), ['different', 'iron', 'metformin']);
  calls = [];
  const out = await ask('rxnorm', 'compare metformin, glipizide, ' + Array.from({ length: 300 }, (_, i) => 'drugname' + i).join(', '));
  assert.ok(calls.length < 40, `${calls.length} requests`);
  assert.match(out.limitations.join(), /first 4 names/);
});

// ===== Found by comparing 134 adversarial questions with origin/main =====

test('recalls: a product the FDA does not cover is not matched to devices', async () => {
  mock([/device\/enforcement/, hits(5)]);
  assert.notEqual((await ask('recalls', 'Was the Tesla Model 3 recalled?')).coverage, 'specialist');
});

test('recalls: vague reason words do not narrow the search, compounds stay whole, a bare year filters', async () => {
  mock([/enforcement/, hits(9)]);
  assert.equal((await ask('recalls', 'Recall of eye drops for contamination')).data.subject, 'eye drops');
  assert.equal((await ask('recalls', 'dog food recall')).data.subject, 'dog food');
  await ask('recalls', 'infant formula recall 2022');
  assert.ok(calls.some(c => /food\/enforcement.*"infant formula".*report_date:\[20220101 TO 20221231\]/.test(c)));
});

test('labtests: a value named twice is the one asked about', async () => {
  const c = (await lab('HbA1c went from 9% down to 7%; IFCC value of 7%?')).data.conversion;
  assert.equal(c.value, 53);
});

test('labtests: LOINC candidates put the plain serum activity code first for enzymes', async () => {
  mock(['loinc_items', [2, [], null, [['50756-6', 'Creatine kinase [Interpretation] in Serum', 'Creatine kinase'], ['2157-6', 'Creatine kinase [Enzymatic activity/volume] in Serum or Plasma', 'Creatine kinase']]]]);
  assert.equal((await lab('LOINC for creatine kinase')).data.candidates[0].loinc, '2157-6');
});

test('icd10: a history code does not lead for the condition itself', async () => {
  mock(['conditions/v3', [0, [], null, []]], icdMock(['Z86.32', 'Personal history of gestational diabetes'], ['O24.419', 'Gestational diabetes mellitus in pregnancy, unspecified control']));
  assert.match((await ask('icd10', 'gestational diabetes')).brief, /^O24\.419/);
});

test('genes: "Lep gene" and "kras mutation" are gene questions', async () => {
  const { detectGeneSymbols } = await import('../src/miners/genes.js');
  assert.deepEqual(detectGeneSymbols('mouse Lep gene'), ['Lep']);
  assert.deepEqual(detectGeneSymbols('kras mutation'), ['kras']);
  assert.deepEqual(detectGeneSymbols('what is a point mutation'), []);
  assert.deepEqual(detectGeneSymbols('The gene for eye colour'), []);
});

test('labtests: "convert ALT" converts the ALT value', async () => {
  const out = await lab('AST 40 U/L, ALT 60 U/L convert ALT to µkat/L');
  assert.equal(out.data.test, 'alt');
  assert.equal(out.data.conversion.value, 1);
});

test('labtests: 1,25-vitamin D and the urea breath test are other tests', async () => {
  mock(['loinc_items', [0, [], null, []]]);
  for (const q of ['vitamin d 1,25 LOINC', '1,25 vitamin D LOINC', 'urea breath test']) assert.equal((await lab(q)).data.loinc, undefined, q);
});

test('recalls: "Whole Foods" is a name and contact lenses are devices', async () => {
  mock([/enforcement/, hits(9)]);
  assert.equal((await ask('recalls', 'Whole Foods recall')).data.subject, 'Whole Foods');
  assert.equal((await ask('recalls', 'contact lens recall')).data.category, 'device');
});

test('icd10: "with aura" does not lead with a "without aura" code', async () => {
  const rows = [['G43.019', 'Migraine without aura, intractable, without status migrainosus'], ['G43.109', 'Migraine with aura, not intractable, without status migrainosus']];
  mock(['conditions/v3', [0, [], null, []]], ['icd10cm', [2, [], null, rows]]);
  assert.match((await ask('icd10', 'migraine with aura')).brief, /^G43\.109/);
  assert.match((await ask('icd10', 'migraine without aura')).brief, /^G43\.019/);
});

test('icd10: fixed everyday names reach the official title', async () => {
  mock(['conditions/v3', [0, [], null, []]], icdMock(['N20.0', 'Calculus of kidney'], ['J00', 'Acute nasopharyngitis [common cold]'], ['P80.0', 'Cold injury syndrome']));
  assert.match((await ask('icd10', 'kidney stones code')).brief, /^N20\.0/);
  assert.match((await ask('icd10', 'code for a cold')).brief, /^J00/);
});

test('icd10: "dog bite" matches "Bitten by dog", first encounter first', async () => {
  mock(['conditions/v3', [0, [], null, []]], icdMock(['W54.0XXS', 'Bitten by dog, sequela'], ['W54.0XXA', 'Bitten by dog, initial encounter']));
  assert.match((await ask('icd10', 'dog bite')).brief, /^W54\.0XXA/);
});

test('druglabel: a brand label without a substance list still wins over a biosimilar', async () => {
  const humira = lbl('Humira', 'ADALIMUMAB', undefined); const other = lbl('AMJEVITA', 'ADALIMUMAB', ['ADALIMUMAB']);
  mock(...brandMock('353484', 'Humira', '327361', 'adalimumab'), ['label.json', u => ({ results: [/brand_name/.test(decodeURIComponent(u.search)) ? humira : other] })]);
  assert.equal((await ask('druglabel', 'Humira indications')).data.label.brand, 'Humira');
});

test('drugs: "Claritin D" is looked up as Claritin-D, not Claritin', async () => {
  mock(rxOnly({ claritin: '1', 'claritin-d': '216076' }), props('216076', 'Claritin-D', 'BN'), props('1', 'Claritin', 'BN'));
  assert.equal((await ask('rxnorm', 'Claritin D ingredients')).data.name, 'Claritin-D');
});

test('recalls: "baby powder" does not match milk powder for babies', async () => {
  mock([/food\/enforcement.*"baby" AND .*"powder"/, hits(2)], [/food\/enforcement.*"baby".*"powder"/, hits(2)]);
  assert.notEqual((await ask('recalls', 'baby powder recall')).coverage, 'specialist');
});

// --- second review ---

test('recalls: a dose is not a report year', async () => {
  mock([/enforcement/, hits(91)]);
  for (const q of ['Has metformin 2000 mg been recalled?', 'vitamin D 2000 IU tablets recall']) {
    await ask('recalls', q);
    assert.ok(calls.some(c => /enforcement/.test(c)), q);
    assert.ok(!calls.some(c => /report_date:\[/.test(c)), q);
  }
  calls = []; clearCache();
  await ask('recalls', 'metformin recalls 2025');
  assert.ok(calls.some(c => /report_date:\[20250101/.test(c)));
});

test('recalls: "linked to" and "associated with illness" are not search terms', async () => {
  mock([/enforcement.*(linked|associated)/, null], [/food\/enforcement/, hits(111)]);
  assert.equal((await ask('recalls', 'recalls of cantaloupe linked to salmonella')).data.subject, 'cantaloupe salmonella');
  assert.equal((await ask('recalls', 'recalls of cucumbers associated with illness')).data.subject, 'cucumbers');
});

test('druglabel: no boxed warning on one label does not hide the one on another route', async () => {
  const eye = { ...lbl('CIPROFLOXACIN', 'CIPROFLOXACIN', ['CIPROFLOXACIN']) }; delete eye.boxed_warning;
  eye.openfda = { ...eye.openfda, route: ['OPHTHALMIC'], product_type: ['HUMAN PRESCRIPTION DRUG'] };
  const oral = { ...eye, set_id: 'oral-set', openfda: { ...eye.openfda, route: ['ORAL'] }, boxed_warning: ['WARNING: TENDINITIS AND TENDON RUPTURE.'] };
  mock(...brandMock('2551', 'ciprofloxacin', '2551', 'ciprofloxacin'), ['label.json', u => ({ results: [/_exists_:boxed_warning/.test(decodeURIComponent(u.search)) ? oral : eye] })]);
  const a = await ask('druglabel', 'Does ciprofloxacin carry a boxed warning?');
  assert.match(a.answer, /ophthalmic\) has no boxed warning/);
  assert.match(a.answer, /oral.*TENDON RUPTURE/s);
});

test('genes: words that describe a mutation are not gene symbols', async () => {
  const { detectGeneSymbols } = await import('../src/miners/genes.js');
  for (const q of ['What is the sickle cell mutation?', 'sickle cell gene?', 'What is a null mutation?', 'How does a stop mutation affect translation?', 'a lethal mutation', 'driver mutations in cancer']) {
    assert.deepEqual(detectGeneSymbols(q), [], q);
  }
  assert.deepEqual(detectGeneSymbols('kras mutation'), ['kras']);
  assert.deepEqual(detectGeneSymbols('CFTR mutation'), ['CFTR']);
});

test('labtests: "antihypertensive potassium" is potassium; "anti-insulin" is not insulin', async () => {
  const { matchTest } = await import('../src/miners/labtests.js');
  assert.equal(matchTest('A patient on antihypertensive potassium 5.8 mEq/L - convert to mmol/L').test.id, 'potassium');
  assert.equal(matchTest('LOINC code for anti-insulin test'), null);
});

test('trials: the country asked for is shown even at the end of a long site list', async () => {
  const country = ['United States', 'Argentina', 'Australia', 'Brazil', 'Canada', 'China', 'France', 'Germany', 'India'];
  mock(['clinicaltrials.gov', { totalCount: 1, studies: [{ protocolSection: { identificationModule: { nctId: 'NCT00000001', briefTitle: 'Diabetes study' }, statusModule: { overallStatus: 'RECRUITING' }, contactsLocationsModule: { locations: country.map(c => ({ country: c })) } } }] }]);
  const a = await ask('trials', 'Recruiting diabetes trials in India');
  assert.match(a.answer, /India\/United States/);
  assert.ok(a.data.trials[0].countries.includes('India'));
});
