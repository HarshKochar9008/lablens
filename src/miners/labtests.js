// LabRef: laboratory test identity and unit intelligence for MLT/clinical-lab work.
// Maps a test name to its LOINC code (confirmed live against the NLM LOINC service), specimen,
// collection tube and conventional <-> SI conversion, and does the arithmetic in code.

import { tryJson, qs } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { LAB_TESTS, ORDER_OF_DRAW } from '../data/labtests.js';
import { keyTerms, words } from '../text.js';
import { editDistance } from '../drugs.js';

const CT = 'https://clinicaltables.nlm.nih.gov/api/loinc_items/v3/search';

function norm(s) { return ' ' + s.toLowerCase().replace(/[^a-z0-9%+\-/. ]/g, ' ').replace(/\s+/g, ' ') + ' '; }

export function matchTest(question) {
  const q = norm(question);
  let best = null;
  for (const t of LAB_TESTS) {
    for (const s of t.syn) {
      const needle = ' ' + s.toLowerCase() + ' ';
      if (q.includes(needle) || q.includes(' ' + s.toLowerCase() + '?') || q.includes(' ' + s.toLowerCase() + ',')) {
        if (!best || s.length > best.len) best = { test: t, len: s.length, via: s };
      }
    }
  }
  return best || misspelt(question);
}

// "creatinin", "hemoglobn": one or two letters off a long one-word test name.
function misspelt(question) {
  for (const w of words(question).map(x => x.toLowerCase())) {
    if (w.length < 7) continue;
    for (const t of LAB_TESTS) {
      for (const s of t.syn) {
        if (/\s/.test(s) || s.length < 7) continue;
        const d = editDistance(w, s);
        if (d <= (s.length >= 10 ? 2 : 1)) return { test: t, len: s.length, via: s, corrected_from: w };
      }
    }
  }
  return null;
}

const unitKey = u => u.toLowerCase().replace(/\s+/g, '').replace(/[μµ]/g, 'u').replace(/^mcg/, 'ug');
// Units of the same dimension, relative to g/L or mol/L, so mg/dL can be turned into mg/L in code.
const MASS = { 'g/dl': 10, 'g/l': 1, 'mg/dl': 1e-2, 'mg/l': 1e-3, 'ug/ml': 1e-3, 'ug/dl': 1e-5, 'ug/l': 1e-6, 'ng/ml': 1e-6, 'ng/dl': 1e-8, 'pg/ml': 1e-9, 'ng/l': 1e-9 };
const MOLES = { 'mol/l': 1, 'mmol/l': 1e-3, 'umol/l': 1e-6, 'nmol/l': 1e-9, 'pmol/l': 1e-12 };
const UNIT = '(?:mmol\\s*/\\s*mol|(?:[mµμunp]|mc)?mol\\s*/\\s*l|(?:[mµμunp]|mc)?g\\s*/\\s*[dm]?l|%|meq\\s*/\\s*l|[µμu]kat\\s*/\\s*l|(?:[µμu]|m)?iu\\s*/\\s*m?l|u\\s*/\\s*l)(?![a-z])';
const shown = u => u.replace(/\s+/g, '').replace(/^(?:u|μ|mc)(?=mol|g|kat)/i, 'µ').replace(/dl$/i, 'dL').replace(/ml$/i, 'mL').replace(/\/l$/i, '/L');

function sameDimension(a, b) { return [MASS, MOLES].find(t => a in t && b in t); }

// "1,200" is a thousands separator; "7,5" is a decimal comma.
function readNumber(s) {
  return Number(/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.'));
}

/**
 * Reads the value with its unit ("126 mg/dL", "7,5 %", "1,200 mg/dL") and the unit asked for, if any.
 * `value` is rescaled to the test's own unit; `asked` keeps the number and unit as written.
 */
export function parseValue(question, test) {
  const m = question.match(new RegExp(`(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:[.,]\\d+)?)\\s*(${UNIT})`, 'i'));
  if (!m) return null;
  const value = readNumber(m[1]);
  const unit = shown(m[2]);
  const from = unitKey(unit);
  const conv = unitKey(test.conv.split(' ')[0]);
  const si = unitKey(test.si.split(' ')[0]);
  const rest = question.slice(m.index + m[0].length);
  const t = rest.match(new RegExp(UNIT, 'i')) || question.slice(0, m.index).match(new RegExp(UNIT, 'i'));
  const target = t ? shown(t[0]) : null;
  const base = { value, unit, target, asked: `${value} ${unit}` };
  for (const [direction, own] of [['to_si', conv], ['to_conv', si]]) {
    if (from === own) return { ...base, direction };
  }
  // mEq/L equals mmol/L only for the single-charge ions whose table entry has both units.
  for (const [direction, own] of [['to_si', conv], ['to_conv', si]]) {
    const dim = sameDimension(from, own);
    if (dim) return { ...base, value: value * dim[from] / dim[own], direction, rescaled: true };
  }
  return { ...base, direction: null };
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
    (/\[(mass|moles|units|#)\/volume\]/i.test(x[1]) ? 0 : 1000) + (x[1] || '').length;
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

  let m = matchTest(question);
  // The curated table is for serum, plasma and whole blood: another specimen has a different code.
  const specimen = OTHER_SPECIMENS.find(s => s.re.test(question));
  const analyte = m && m.via;
  if (m && specimen && !/urine/i.test(m.test.specimen)) m = null;
  if (!m) {
    const found = await loincSearch(question, specimen, analyte);
    if (!found.length) return generalAnswer(question, 'lablens-labtests', 'No laboratory test was recognised in this question.', { host: 'clinicaltables.nlm.nih.gov', name: 'The NLM LOINC service' });
    const text = `The NLM LOINC service returns these candidate codes: ` +
      found.map((f, i) => `[${i + 1}] LOINC ${f.loinc}, "${f.long_name}"`).join('; ') +
      '. Pick the code whose specimen and property (mass vs moles, serum vs blood) match the method your lab actually reports.';
    return finish({
      question, miner: 'lablens-labtests', answer: text, brief: `LOINC candidates: ${found.slice(0, 3).map(f => f.loinc).join(', ')}`,
      sources: found.slice(0, 5).map(f => ({ title: `LOINC ${f.loinc}: ${f.long_name}`, url: `https://loinc.org/${f.loinc}` })),
      data: { candidates: found }, coverage: 'specialist',
      limitations: ['Not in the curated core panel; candidates come from LOINC text search and need a human check.'],
    });
  }

  const t = m.test;
  const rec = await loincRecord(t.loinc);
  const v = parseValue(question, t);
  const conv = v ? convert(t, v) : null;

  let text = (m.corrected_from ? `Read "${m.corrected_from}" as "${m.via}". ` : '') + `${t.name} is coded LOINC ${t.loinc}${rec ? ` ("${rec.long_name}", confirmed in the NLM LOINC service)` : ''}. ` +
    `Specimen: ${t.specimen}. Usual collection: ${t.tube}. ` +
    `Conventional unit ${t.conv}; SI unit ${t.si}` + (t.convertText ? ` (${t.convertText}).` : (t.factor !== 1 ? ` (SI = conventional × ${t.factor}).` : ' (numerically the same).'));
  if (conv) text += ` Conversion: ${conv.from} = ${conv.to}.` + (conv.unsupported_target ? ` This table has no conversion to ${conv.unsupported_target} for this test.` : '');
  else if (v && !v.direction) text += ` The unit "${v.unit}" given in the question is not the usual unit for this test, so no conversion was made.`;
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
      test: t.id, matched_on: m.via, name: t.name, loinc: t.loinc, loinc_long_name: rec ? rec.long_name : null, loinc_confirmed: !!rec,
      specimen: t.specimen, tube: t.tube, conventional_unit: t.conv, si_unit: t.si, si_factor: t.factor ?? null, formula: t.convertText || null,
      conversion: conv, note: t.note || null,
    },
    limitations: rec ? [] : ['The live LOINC service did not respond, so the code is from the curated table only.'],
  });
}
