// LabRef: laboratory test identity and unit intelligence for MLT/clinical-lab work.
// Maps a test name to its LOINC code (confirmed live against the NLM LOINC service), specimen,
// collection tube and conventional <-> SI conversion, and does the arithmetic in code.

import { tryJson, qs } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { LAB_TESTS, ORDER_OF_DRAW } from '../data/labtests.js';
import { keyTerms } from '../text.js';

const CT = 'https://clinicaltables.nlm.nih.gov/api/loinc_items/v3/search';

// Words that turn a known test name into a different analyte: "lactate dehydrogenase", "creatinine clearance",
// "ionized calcium", "troponin T". Such a name is never answered from the curated table.
const AFTER = /^\s*(?:-\s*)?(?:dehydrogenase|breath|1,?\s?25\b|kinase|phosphatase|esterase|esters?|clearance|binding|electrophoresis|aggregation|function|antibod\w+|receptors?|channels?|transport\w*|saturation|satn|tolerance|challenge|score|oxalate|stones?|hydroxide|carbonate|citrate|gluconate|supplement\w*|distribution|variants?|index|factor|fractionation|adhesion|activation|inhibitor|precursor|gene|6[\s-]*phosph\w*|isoenzymes?|isoforms?|fraction|ratio|chloride|phosphate|bicarbonate)(?![a-z])/i;
const HB_VARIANT = /^\s*(?:a2|a1(?!c)|[sfceh]|bart'?s|variants?)(?![\w%.])/i;
const BEFORE = /(?:ioni[sz]ed|free|1,\s?25(?:[\s-]*\(oh\)\d?)?|indirect|unconjugated|non-?hdl|vldl|remnant|oxidi[sz]ed|glycated|glycosylated|fetal|foetal|dihydroxy|reticulocyte|bone|prostatic|acid|pyruvate|lipoprotein|corrected|mean (?:cell|corpuscular)|random access|galactose|iron[- ]binding|direct|small dense|serum free|corpuscular|anti-?\w*|pre)[\s-]+$/i;
// Common words or minerals: a test only when the question is about a lab test.
const EVERYDAY = new Set(['iron', 'alt', 'ast', 'pt', 'tg', 'tlc', 'acr', 'sodium', 'calcium', 'potassium', 'chloride', 'magnesium', 'phosphate', 'phosphorus', 'phosphorous', 'urea', 'hb', 'plt', 'bun', 'platelet']);
const LAB_CUE = /\b(loinc|tubes?|specimens?|samples?|serum|plasma|blood|urine|csf|levels?|tests?|lab\w*|convert\w*|conversion|units?|range|normal|results?|values?|high|low|elevated|draw|collect\w*|measure\w*|assays?|analytes?|ha?emolysis)\b/i;
const VALUE_THERE = /\d\s*(?:%|[a-zµμ]+\s*\/\s*[a-z]+)/i;

const escapeRe = x => x.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const SYNONYMS = LAB_TESTS.flatMap(test => [...test.syn, ...(test.typos || [])].map(via => ({ test, via, re: new RegExp(`(?<![\\w-])${escapeRe(via)}(?![\\w+]|-\\w)`, 'gi') })))
  .sort((a, b) => b.via.length - a.via.length);

// Every curated test named in the question, with its position; the longest name wins where names overlap.
export function findTests(question) {
  const found = [];
  let excluded = false;
  const labQuestion = LAB_CUE.test(question) || VALUE_THERE.test(question);
  for (const { test, via, re } of SYNONYMS) {
    for (const m of question.matchAll(re)) {
      const start = m.index; const end = start + m[0].length;
      if (found.some(f => start < f.end && end > f.start)) continue;
      const after = question.slice(end); const before = question.slice(0, start);
      const other = AFTER.test(after) || (test.id === 'hemoglobin' && HB_VARIANT.test(after)) || (BEFORE.test(before) && !BEFORE.test(via.slice(0, via.lastIndexOf(' ') + 1)));
      if (!labQuestion && EVERYDAY.has(via.toLowerCase())) continue;
      found.push({ test, via, start, end, other });
      if (other) excluded = true;
    }
  }
  return { tests: found.filter(f => !f.other), others: found.filter(f => f.other), excluded };
}

export function matchTest(question) {
  const { tests, others } = findTests(question);
  // Next to "creatine kinase MB and troponin" the second name is still a clear match; a lone excluded name is not.
  return others.length ? null : tests.reduce((best, t) => (!best || t.via.length > best.via.length ? t : best), null);
}

const unitKey = u => u.toLowerCase().replace(/\s+/g, '').replace(/[μµ]/g, 'u').replace(/^mcg/, 'ug');
// Units of the same dimension, relative to g/L or mol/L, so mg/dL can be turned into mg/L in code.
const MASS = { 'g/dl': 10, 'g/l': 1, 'mg/dl': 1e-2, 'mg/l': 1e-3, 'ug/ml': 1e-3, 'ug/dl': 1e-5, 'ug/l': 1e-6, 'ng/ml': 1e-6, 'ng/dl': 1e-8, 'pg/ml': 1e-9, 'ng/l': 1e-9 };
// Enzyme and hormone activity: U is IU, and µIU/mL is the same as mIU/L.
const ACTIVITY = { 'u/l': 1, 'iu/l': 1, 'miu/ml': 1, 'mu/ml': 1, 'u/ml': 1e3, 'iu/ml': 1e3, 'miu/l': 1e-3, 'mu/l': 1e-3, 'uiu/ml': 1e-3, 'uu/ml': 1e-3 };
const MOLES = { 'mol/l': 1, 'mmol/l': 1e-3, 'umol/l': 1e-6, 'nmol/l': 1e-9, 'pmol/l': 1e-12 };
const UNIT = '(?:mmol\\s*/\\s*mol|(?:[mµμunp]|mc)?mol\\s*/\\s*l|(?:[mµμunp]|mc)?g\\s*/\\s*[dm]?l|%|meq\\s*/\\s*l|[µμu]kat\\s*/\\s*l|(?:[µμu]|m)?i?u\\s*/\\s*m?l)(?![a-z])';
const shown = u => u.replace(/\s+/g, '').replace(/^(?:u|μ|mc)(?=mol|g|kat|iu|u)/i, 'µ').replace(/dl$/i, 'dL').replace(/ml$/i, 'mL').replace(/\/l$/i, '/L');

function sameDimension(a, b) { return [MASS, MOLES, ACTIVITY].find(t => a in t && b in t); }

// "1,200" is a thousands separator; "7,5" is a decimal comma.
function readNumber(s) {
  return Number(/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.'));
}

const NUMBER = '\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:[.,]\\d+)?';

// Every "number unit" in the question; a range ("100-126 mg/dL") gives both ends, the upper one first.
function findValues(question) {
  const out = [];
  for (const m of question.matchAll(new RegExp(`(?<![\\d.,^])(?:(${NUMBER})\\s*(?:-|–|to)\\s*)?(${NUMBER})\\s*(${UNIT})`, 'gi'))) {
    const pos = { unit: shown(m[3]), start: m.index, end: m.index + m[0].length };
    out.push({ value: readNumber(m[2]), ...pos });
    if (m[1]) out.push({ value: readNumber(m[1]), ...pos });
  }
  return out;
}

// The unit asked for has to be asked for: "to/in/into/as <unit>" or "how many <unit>". Any other unit in the
// question (a cutoff, a second result) is not a target.
function findTarget(question) {
  const lead = '(?:\\b(?:to|in|into|as)|=|→|->|\\b(?:how many|how much|what|which)(?:\\s+is)?)\\s+(?:(?:the|si|a|units?|of|terms|blood|serum)\\s+)*(?:(?:bun|urea(?: nitrogen)?|glucose)\\s+(?:in\\s+)?)?';
  const m = [...question.matchAll(new RegExp(`${lead}(${UNIT}|ifcc|ngsp|dcct|percent(?:age)?)`, 'gi'))].pop();
  if (!m) return null;
  const word = m[1].toLowerCase();
  const unit = word === 'ifcc' ? 'mmol/mol' : /^(ngsp|dcct|percent)/.test(word) ? '%' : shown(m[1]);
  return { unit, start: m.index };
}

// Rescales a value to the test's own conventional or SI unit; null when the unit does not fit the test.
export function readFor(test, v) {
  const from = unitKey(v.unit);
  const own = [['to_si', unitKey(test.conv.split(' ')[0])], ['to_conv', unitKey(test.si.split(' ')[0])]];
  const base = { ...v, asked: `${v.value} ${v.unit}` };
  for (const [direction, unit] of own) if (from === unit) return { ...base, direction };
  for (const [direction, unit] of own) {
    const dim = sameDimension(from, unit);
    if (dim) return { ...base, value: v.value * dim[from] / dim[unit], direction, rescaled: true };
  }
  return null;
}

/**
 * Works out which value belongs to which test and which one is asked about.
 * Returns { main: {test, v}, also: [{test, v}], unfit } - every value that fits its test is converted, so nothing is guessed away.
 */
function readQuestion(question, found) {
  const mentions = [...found.tests, ...found.others];
  const target = findTarget(question);
  const pairs = []; let unfit = null;
  for (const value of findValues(question)) {
    // Nearest test name, before or after the number.
    const near = mentions.map(m => ({ m, d: m.end <= value.start ? value.start - m.end : m.start - value.end })).sort((a, b) => a.d - b.d)[0];
    if (!near || near.m.other) continue;
    const v = readFor(near.m.test, value);
    if (!v) { unfit = unfit || { test: near.m.test, mention: near.m, unit: value.unit }; continue; }
    const differs = target && unitKey(target.unit) !== unitKey(value.unit);
    pairs.push({ test: near.m.test, mention: near.m, v: { ...v, target: differs ? target.unit : null } });
  }
  // The value right before the target ("8% in IFCC"), or named twice, is the one asked about.
  const before = target ? pairs.filter(p => target.start >= p.v.end && target.start - p.v.end <= 2) : [];
  const asked = before.find(p => p.v.end === Math.max(...before.map(x => x.v.end)));
  const twice = pairs.find((p, i) => pairs.some((x, k) => k > i && x.test === p.test && x.v.asked === p.v.asked));
  // "... convert ALT to µkat/L"
  const named = question.match(/\bconvert\s+(?:the\s+)?/i);
  const told = named && pairs.find(p => mentions.some(m => m.test === p.test && m.start === named.index + named[0].length));
  const main = asked || twice || told || pairs[0] || null;
  return { main, also: pairs.filter(p => p !== main), unfit, target };
}

// BUN counts only the nitrogen in urea: urea = BUN × 2.14 by mass, and the same mmol/L.
function bunUrea(question, found, main) {
  if (!main || !['bun', 'urea'].includes(main.test.id)) return null;
  const to = found.tests.find(t => ['bun', 'urea'].includes(t.test.id) && t.test.id !== main.test.id && t.start > main.v.start && /\b(?:to|in|into|as)\s+(?:the\s+|serum\s+)?$/i.test(question.slice(0, t.start)));
  if (!to) return null;
  const { v } = main;
  const mgdl = v.direction === 'to_si' ? v.value : v.value / main.test.factor;
  const mmol = mgdl * main.test.factor;
  const toMmol = v.target ? unitKey(v.target) === 'mmol/l' : v.direction === 'to_conv';
  const out = to.test.id === 'urea' ? mgdl * 2.14 : mgdl / 2.14;
  const name = to.test.id === 'urea' ? 'urea' : 'urea nitrogen';
  const value = round(toMmol ? mmol : out);
  return {
    from: `${v.asked} (${main.test.id === 'bun' ? 'urea nitrogen' : 'urea'})`, to: `${value} ${toMmol ? 'mmol/L' : 'mg/dL'} (${name})`, value,
    formula: 'urea mg/dL = BUN mg/dL × 2.14; BUN mg/dL × 0.357 = urea mmol/L',
  };
}

function convert(test, v) {
  if (!v.direction) return null;
  const toSi = v.direction === 'to_si';
  const own = { conv: test.conv, si: test.si };
  const other = toSi
    ? (test.convert ? test.convert(v.value) : v.value * test.factor)
    : (test.convert ? (v.value / 10.929) + 2.15 : v.value / test.factor);
  const amounts = { conv: toSi ? v.value : other, si: toSi ? other : v.value };
  const formulas = {
    conv: test.convertText ? 'NGSP % = IFCC mmol/mol ÷ 10.929 + 2.15' : `${test.conv} = ${test.si} ÷ ${test.factor}`,
    si: test.convertText || `${test.si} = ${test.conv} × ${test.factor}`,
  };
  const from = v.rescaled ? v.asked : `${v.value} ${toSi ? test.conv : test.si}`;
  const result = (x, unit, formula) => ({ from, to: `${round(x)} ${unit}`, value: round(x), formula });
  const want = v.target && unitKey(v.target);
  if (want) {
    // The unit asked for: one of the test's own units, or another unit of the same quantity.
    for (const k of toSi ? ['si', 'conv'] : ['conv', 'si']) {
      const ownKey = unitKey(own[k].split(' ')[0]);
      if (want === ownKey) return result(amounts[k], own[k], formulas[k]);
    }
    for (const k of ['conv', 'si']) {
      const ownKey = unitKey(own[k].split(' ')[0]);
      const dim = sameDimension(want, ownKey);
      if (dim) return result(amounts[k] * dim[ownKey] / dim[want], v.target, `${v.target} = ${own[k].split(' ')[0]} × ${Number((dim[ownKey] / dim[want]).toPrecision(6))}`);
    }
    return { ...result(amounts[toSi ? 'si' : 'conv'], toSi ? test.si : test.conv, formulas[toSi ? 'si' : 'conv']), unsupported_target: v.target };
  }
  const k = toSi ? 'si' : 'conv';
  return result(amounts[k], own[k], formulas[k]);
}

function round(x) {
  const a = Math.abs(x);
  if (a > 0 && a < 1) return Number(x.toPrecision(3));
  return Number(x.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : 2));
}

async function loincRecord(code) {
  const r = await tryJson(CT + '?' + qs({ terms: code, sf: 'LOINC_NUM', df: 'LOINC_NUM,LONG_COMMON_NAME,COMPONENT,PROPERTY,SCALE_TYP', maxList: 3 }));
  const rows = (r && r[3]) || [];
  const row = rows.find(x => x[0] === code);
  return row ? { loinc: row[0], long_name: row[1], component: row[2], property: row[3], scale: row[4] } : null;
}

const LOINC_NOISE = /^(loinc|serum|plasma|blood|urine|urinary|csf|convert|normal|fasting|collection|colour|color|mean|means|measure\w*|%|\d.*)$/i;
const OTHER_SPECIMENS = [
  { re: /\b(urine|urinary)\b/i, search: 'urine', loinc: /in (?:24 hour )?urine/i },
  { re: /\b(csf|cerebrospinal)\b/i, search: 'cerebral spinal fluid', loinc: /cerebral spinal fluid|cerebrospinal|csf/i },
  { re: /\b(saliva|stool|faecal|fecal|pleural|ascitic|synovial)\b/i, loinc: /saliva|stool|pleural|peritoneal|synovial|body fluid/i },
];

// The specimen counts only when it describes the analyte ("CSF glucose", "creatinine in a 24-hour urine"),
// not anywhere in the question ("low urine output", "urine-negative patient").
const FLUID = '(?:urine|urinary|csf|cerebrospinal(?: fluid)?|saliva|stool|faecal|fecal|pleural(?: fluid)?|ascitic(?: fluid)?|synovial(?: fluid)?)';
function specimenOf(question, mention) {
  const before = mention ? question.slice(0, mention.start) : ''; const after = mention ? question.slice(mention.end) : '';
  const near = mention && (before.match(new RegExp(`\\b(${FLUID})(?:\\s+(?:for|total))?[\\s:,-]+$`, 'i')) ||
    after.match(new RegExp(`^\\s*[(,]?\\s*(?:(?:level|concentration|loinc|code|test)\\s+)*(?:(?:in|from|of|on|for)\\s+)?(?:(?:an?|the|spot|random|timed)\\s+)*(?:24[\\s-]?h(?:ou)?rs?\\s+)?(${FLUID})\\b(?!-|\\s+(?:output|volume|flow))`, 'i')));
  let word = near && near[1];
  // No value and no blood word: "24-hour urine collection for creatinine" is still about urine.
  if (!word && !VALUE_THERE.test(question) && !/\b(serum|plasma|blood)\b/i.test(question)) {
    const any = question.match(new RegExp(`\\b(${FLUID})\\b(?!-|\\s+(?:output|volume|flow))`, 'i'));
    word = any && any[1];
  }
  return word ? OTHER_SPECIMENS.find(s => s.re.test(word)) : null;
}

async function loincSearch(question, specimen, analyte) {
  const terms = analyte || keyTerms(question, { max: 6 }).filter(w => !LOINC_NOISE.test(w) && !new RegExp(`^${UNIT}$`, 'i').test(w)).slice(0, 4).join(' ');
  if (!terms) return [];
  const r = await tryJson(CT + '?' + qs({ terms: specimen && specimen.search ? `${terms} ${specimen.search}` : terms, df: 'LOINC_NUM,LONG_COMMON_NAME,COMPONENT', maxList: 100 }));
  let rows = ((r && r[3]) || []).filter(x => !/deprecated/i.test(x[1] || ''));
  const exact = rows.filter(x => (x[2] || '').toLowerCase() === terms.toLowerCase());
  if (exact.length) rows = exact;
  // Best first: the analyte itself, in the wanted specimen, reported as a plain concentration.
  const wanted = specimen ? specimen.loinc : /(serum or plasma|in blood|platelet poor plasma)/i;
  const score = x => ((x[2] || '').toLowerCase() === terms.toLowerCase() ? 0 : 4000) + (wanted.test(x[1]) ? 0 : 2000) +
    (/\[(mass|moles|units|#|enzymatic activity|catalytic activity)\/volume\]/i.test(x[1]) ? 0 : 1000) + (x[1] || '').length;
  return rows.sort((a, b) => score(a) - score(b)).slice(0, 5).map(x => ({ loinc: x[0], long_name: x[1], component: x[2] }));
}

export async function answer(question) {
  // Order of draw is a frequent lab question with a fixed standard answer.
  if (/order of (draw|blood draw|collection)/i.test(question)) {
    const text = `The CLSI GP41 order of draw for venous blood collection is: ${ORDER_OF_DRAW.map((s, i) => `${i + 1}) ${s}`).join('; ')}. ` +
      'The sequence prevents additive carry-over between tubes (for example EDTA contamination falsely raising potassium and lowering calcium, or clot activator affecting coagulation tests).';
    return finish({
      question, miner: 'lablens-labtests', answer: text, brief: 'Order of draw: culture, citrate, serum, heparin, EDTA, fluoride',
      sources: [{ title: 'CLSI GP41: Collection of Diagnostic Venous Blood Specimens', url: 'https://clsi.org/standards/products/general-laboratory/documents/gp41/' }],
      data: { order_of_draw: ORDER_OF_DRAW, standard: 'CLSI GP41' },
    });
  }

  const found = findTests(question);
  const read = readQuestion(question, found);
  const m = read.main ? read.main.mention : (read.unfit ? read.unfit.mention : matchTest(question));
  // The curated table is for serum, plasma and whole blood: another specimen has different codes, but the
  // same arithmetic.
  let specimen = specimenOf(question, m);
  if (specimen && m && /urine/i.test(m.test.specimen)) specimen = null;
  const conv = read.main ? bunUrea(question, found, read.main) || convert(read.main.test, read.main.v) : null;
  const also = read.also.map(p => ({ test: p.test, c: convert(p.test, p.v) })).filter(x => x.c && !(conv && x.c.from === conv.from && x.test === m.test));
  const alsoText = also.length ? ` Also in the question: ${also.map(x => `${x.test.name}: ${x.c.from} = ${x.c.to}`).join('; ')}.` : '';
  if (!m || specimen) {
    const list = await loincSearch(question, specimen, m && m.via);
    if (!list.length && !conv) return generalAnswer(question, 'lablens-labtests', 'No laboratory test was recognised in this question.', { host: 'clinicaltables.nlm.nih.gov', name: 'The NLM LOINC service' });
    const text = (conv ? `Conversion: ${conv.from} = ${conv.to} (${m.test.name.replace(/\s*\(.*\)$/, '')}; the factor is the same in every body fluid).${alsoText} ` : '') +
      (list.length ? 'The NLM LOINC service returns these candidate codes: ' + list.map((f, i) => `[${i + 1}] LOINC ${f.loinc}, "${f.long_name}"`).join('; ') +
        '. Pick the code whose specimen and property (mass vs moles, serum vs blood) match the method your lab actually reports.' : 'No LOINC code was found for this specimen.');
    return finish({
      question, miner: 'lablens-labtests', answer: text, brief: conv ? `${m.test.name}: ${conv.from} = ${conv.to}` : `LOINC candidates: ${list.slice(0, 3).map(f => f.loinc).join(', ')}`,
      sources: list.length ? list.map(f => ({ title: `LOINC ${f.loinc}: ${f.long_name}`, url: `https://loinc.org/${f.loinc}` })) : [{ title: 'NLM Clinical Table Search Service: LOINC', url: CT }],
      data: { candidates: list, ...(conv ? { conversion: conv } : {}) }, coverage: 'specialist',
      limitations: ['Not in the curated core panel; candidates come from LOINC text search and need a human check.'],
    });
  }

  const t = m.test;
  const rec = await loincRecord(t.loinc);

  let text = ((t.typos || []).includes(m.via) ? `Read "${m.via}" as "${t.syn[0]}". ` : '') + (t.id === 'troponin_i' && !/\bi\b|ctni/i.test(m.via) ? 'The question does not say which troponin; this is troponin I (troponin T has other codes and cut-offs). ' : '') + `${t.name} is coded LOINC ${t.loinc}${rec ? ` ("${rec.long_name}", confirmed in the NLM LOINC service)` : ''}. ` +
    `Specimen: ${t.specimen}. Usual collection: ${t.tube}. ` +
    `Conventional unit ${t.conv}; SI unit ${t.si}` + (t.convertText ? ` (${t.convertText}).` : (t.factor !== 1 ? ` (SI = conventional × ${t.factor}).` : ' (numerically the same).'));
  if (conv) text += ` Conversion: ${conv.from} = ${conv.to}.` + (conv.unsupported_target ? ` This table has no conversion to ${conv.unsupported_target} for this test.` : '') + alsoText;
  else if (read.unfit) text += ` The unit "${read.unfit.unit}" given in the question is not the usual unit for this test, so no conversion was made.`;
  if (t.note) text += ` Lab note: ${t.note}`;
  text += ' Reference intervals are method- and population-specific; use the reporting laboratory\'s own range.';

  return finish({
    question, miner: 'lablens-labtests', answer: text,
    brief: conv ? `${t.name}: ${conv.from} = ${conv.to}` : `${t.name}: LOINC ${t.loinc}, ${t.conv} → ${t.si}`,
    sources: [
      { title: `LOINC ${t.loinc}: ${rec ? rec.long_name : t.name}`, url: `https://loinc.org/${t.loinc}` },
      { title: 'NLM Clinical Table Search Service: LOINC', url: `https://clinicaltables.nlm.nih.gov/api/loinc_items/v3/search?sf=LOINC_NUM&terms=${t.loinc}` },
    ],
    data: {
      test: t.id, matched_on: m.via.toLowerCase(), name: t.name, loinc: t.loinc, loinc_long_name: rec ? rec.long_name : null, loinc_confirmed: !!rec,
      specimen: t.specimen, tube: t.tube, conventional_unit: t.conv, si_unit: t.si, si_factor: t.factor ?? null, formula: t.convertText || null,
      conversion: conv, note: t.note || null,
    },
    limitations: rec ? [] : ['The live LOINC service did not respond, so the code is from the curated table only.'],
  });
}
