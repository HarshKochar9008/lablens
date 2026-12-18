// LabRef: laboratory test identity and unit intelligence for MLT/clinical-lab work.
// Maps a test name to its LOINC code (confirmed live against the NLM LOINC service), specimen,
// collection tube and conventional <-> SI conversion, and does the arithmetic in code.

import { tryJson, qs } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { LAB_TESTS, ORDER_OF_DRAW } from '../data/labtests.js';
import { keyTerms } from '../text.js';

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
  return best;
}

// "126 mg/dL", "7.5 %", "1.2 mg/dl", "88 umol/L"
export function parseValue(question, test) {
  const m = question.match(/(-?\d+(?:[.,]\d+)?)\s*(mg\s*\/\s*d[lL]|g\s*\/\s*d[lL]|mmol\s*\/\s*mol|mmol\s*\/\s*[lL]|[µu]mol\s*\/\s*[lL]|%|u\s*\/\s*[lL]|iu\s*\/\s*[lL]|ng\s*\/\s*m[lL]|pg\s*\/\s*m[lL]|[µu]g\s*\/\s*d[lL]|g\s*\/\s*[lL]|mg\s*\/\s*[lL]|meq\s*\/\s*[lL]|pmol\s*\/\s*[lL]|nmol\s*\/\s*[lL])/i);
  if (!m) return null;
  const value = Number(m[1].replace(',', '.'));
  const unit = m[2].replace(/\s+/g, '').replace(/^u(?=mol|g)/i, 'µ').replace(/dl$/i, 'dL').replace(/ml$/i, 'mL').replace(/l$/, 'L');
  const convLower = test.conv.toLowerCase().split(' ')[0];
  const siLower = test.si.toLowerCase().split(' ')[0];
  const ul = unit.toLowerCase();
  let direction = null;
  if (ul === convLower || (convLower === '%' && ul === '%')) direction = 'to_si';
  else if (ul === siLower) direction = 'to_conv';
  return { value, unit, direction };
}

function convert(test, v) {
  if (v.direction === 'to_si') {
    const out = test.convert ? test.convert(v.value) : v.value * test.factor;
    return { from: `${v.value} ${test.conv}`, to: `${round(out)} ${test.si}`, value: round(out), formula: test.convertText || `${test.si} = ${test.conv} × ${test.factor}` };
  }
  if (v.direction === 'to_conv') {
    const out = test.convert ? (v.value / 10.929) + 2.15 : v.value / test.factor;
    return { from: `${v.value} ${test.si}`, to: `${round(out)} ${test.conv}`, value: round(out), formula: test.convertText ? 'NGSP % = IFCC mmol/mol ÷ 10.929 + 2.15' : `${test.conv} = ${test.si} ÷ ${test.factor}` };
  }
  return null;
}

function round(x) {
  const a = Math.abs(x);
  const d = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3;
  return Number(x.toFixed(d));
}

async function loincRecord(code) {
  const r = await tryJson(CT + '?' + qs({ terms: code, sf: 'LOINC_NUM', df: 'LOINC_NUM,LONG_COMMON_NAME,COMPONENT,PROPERTY,SCALE_TYP', maxList: 3 }));
  const rows = (r && r[3]) || [];
  const row = rows.find(x => x[0] === code);
  return row ? { loinc: row[0], long_name: row[1], component: row[2], property: row[3], scale: row[4] } : null;
}

async function loincSearch(question) {
  const terms = keyTerms(question, { max: 4 }).join(' ');
  if (!terms) return [];
  const r = await tryJson(CT + '?' + qs({ terms, df: 'LOINC_NUM,LONG_COMMON_NAME,COMPONENT', maxList: 15, type: 'question' }));
  const rows = ((r && r[3]) || []).filter(x => !/deprecated/i.test(x[1] || ''));
  // Prefer common serum/plasma/blood/urine quantitative names.
  const score = x => (/(serum or plasma|in blood|in urine)/i.test(x[1]) ? 0 : 1) * 1000 + (x[1] || '').length;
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

  const m = matchTest(question);
  if (!m) {
    const found = await loincSearch(question);
    if (!found.length) return generalAnswer(question, 'lablens-labtests', 'No laboratory test was recognised in this question.');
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

  let text = `${t.name} is coded LOINC ${t.loinc}${rec ? ` ("${rec.long_name}", confirmed in the NLM LOINC service)` : ''}. ` +
    `Specimen: ${t.specimen}. Usual collection: ${t.tube}. ` +
    `Conventional unit ${t.conv}; SI unit ${t.si}` + (t.convertText ? ` (${t.convertText}).` : (t.factor !== 1 ? ` (SI = conventional × ${t.factor}).` : ' (numerically the same).'));
  if (conv) text += ` Conversion: ${conv.from} = ${conv.to}.`;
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
