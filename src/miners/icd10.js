// ICDx: ICD-10-CM code lookup in both directions (code -> title, condition -> candidate codes)
// from the NLM Clinical Table Search Service.

import { tryJson, qs, sourceDown } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { keyTerms } from '../text.js';

const SOURCE = { host: 'clinicaltables.nlm.nih.gov', name: 'The NLM ICD-10-CM service' };
const API = 'https://clinicaltables.nlm.nih.gov/api/icd10cm/v3/search';
const CONDITIONS = 'https://clinicaltables.nlm.nih.gov/api/conditions/v3/search';

export function detectIcdCode(text) {
  const m = (text || '').match(/\b([A-Z][0-9][0-9AB](?:\.[0-9A-Z]{1,4})?)\b/) || (text || '').match(/\b([a-z][0-9][0-9ab]\.[0-9a-z]{1,4})\b/i);
  return m ? m[1].toUpperCase() : null;
}

async function search(terms, maxList = 8) {
  const r = await tryJson(API + '?' + qs({ sf: 'code,name', df: 'code,name', terms, maxList }));
  return { total: (r && r[0]) || 0, rows: ((r && r[3]) || []).map(([code, name]) => ({ code, name })) };
}

// The service matches word beginnings and code letters ("flu" finds "Fluke", "hepatitis B" finds B00.81):
// keep the titles that contain every word asked, allowing a plural.
async function searchTitles(text) {
  const r = await search(text, 100);
  const need = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const same = (h, n) => h === n || h === n + 's' || n === h + 's' || (n.length >= 6 && h.startsWith(n));
  const rows = r.rows.filter(x => {
    const have = x.name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return need.every(n => have.some(h => same(h, n)));
  });
  return { total: r.total > r.rows.length && rows.length ? r.total : rows.length, rows };
}

// NLM's conditions table: consumer and clinical names, each with its ICD-10-CM code(s).
async function layName(name, exactOnly) {
  const r = await tryJson(CONDITIONS + '?' + qs({ terms: name, df: 'primary_name,consumer_name,icd10cm_codes', maxList: 5 }));
  const n = name.toLowerCase();
  const rows = ((r && r[3]) || []).filter(x => x[2]);
  const row = rows.find(x => [x[0], x[1]].some(v => exactOnly ? (v || '').toLowerCase() === n || (v || '').toLowerCase().startsWith(n + ' (') : (v || '').toLowerCase().startsWith(n))) || (exactOnly ? null : rows[0]);
  return row ? { name: row[0], codes: row[2].split(/,\s*/).slice(0, 5) } : null;
}

async function titles(codes) {
  const found = await Promise.all(codes.map(async c => (await search(c, 12)).rows.find(x => x.code === c)));
  const rows = found.filter(Boolean);
  return { total: rows.length, rows };
}

// How many words a code title adds to what was asked; "unspecified"-type words add nothing.
// Ranks J45.909 "Unspecified asthma, uncomplicated" above J45.998 "Other asthma" for "asthma".
const NEUTRAL = new Set(['unspecified', 'uncomplicated', 'without', 'complication', 'complications', 'organism', 'mellitus', 'primary', 'disease', 'acute', 'and', 'of', 'the', 'or', 'site', 'type']);
function extraWords(title, asked) {
  const has = new Set(asked.split(/[^a-z0-9]+/));
  return title.toLowerCase().split(/[^a-z0-9]+/).filter(w => w && !NEUTRAL.has(w) && !has.has(w)).length;
}

export async function answer(question) {
  const code = detectIcdCode(question);
  if (code) {
    const r = await search(code, 12);
    const exact = r.rows.find(x => x.code === code);
    if (exact) {
      const children = r.rows.filter(x => x.code !== code && x.code.startsWith(code));
      const text = `ICD-10-CM ${exact.code} is "${exact.name}". ` +
        (children.length ? `More specific codes under it include ${children.slice(0, 5).map(c => `${c.code} (${c.name})`).join('; ')}. ` : '') +
        'ICD-10-CM is the US clinical modification; the WHO ICD-10 and national versions (and ICD-11) can differ in codes and wording. Code assignment for a real record must follow the official coding guidelines.';
      return finish({
        question, miner: 'lablens-icd10', answer: text, brief: `${exact.code}: ${exact.name}`,
        sources: [
          { title: `ICD-10-CM ${exact.code} (NLM Clinical Tables)`, url: `${API}?sf=code&df=code,name&terms=${encodeURIComponent(code)}` },
          { title: 'CDC NCHS: ICD-10-CM', url: 'https://www.cdc.gov/nchs/icd/icd-10-cm/index.html' },
        ],
        data: { mode: 'code_to_title', code: exact.code, title: exact.name, children: children.slice(0, 10) },
      });
    }
    const children = r.rows.filter(x => x.code.startsWith(code));
    if (children.length) {
      const text = `${code} is an ICD-10-CM category rather than a billable code; the index lists ${r.total} code${r.total === 1 ? '' : 's'} under it, for example ` +
        children.slice(0, 5).map(c => `${c.code} (${c.name})`).join('; ') + '. ' +
        'A record is coded to the most specific code its documentation supports. ICD-10-CM is the US modification of WHO ICD-10.';
      return finish({
        question, miner: 'lablens-icd10', answer: text, brief: `${code}: category with ${r.total} codes, e.g. ${children[0].code}`,
        sources: [
          { title: `ICD-10-CM codes under ${code} (NLM Clinical Tables)`, url: `${API}?sf=code&df=code,name&terms=${encodeURIComponent(code)}` },
          { title: 'CDC NCHS: ICD-10-CM', url: 'https://www.cdc.gov/nchs/icd/icd-10-cm/index.html' },
        ],
        data: { mode: 'category', code, total_codes: r.total, children: children.slice(0, 12) },
      });
    }
  }

  if (code && code.includes('.') && !sourceDown(SOURCE.host)) {
    const cat = code.split('.')[0];
    const near = (await search(cat, 12)).rows.filter(x => x.code.startsWith(cat));
    return finish({
      question, miner: 'lablens-icd10', brief: `${code}: not a valid ICD-10-CM code`,
      answer: `${code} is not a code in the current ICD-10-CM table served by the US National Library of Medicine. ` +
        (near.length ? `Codes that do exist under ${cat} include ${near.slice(0, 6).map(c => `${c.code} (${c.name})`).join('; ')}. ` : `No codes exist under ${cat} either. `) +
        'Check for a typing error, a retired code, or a code from another version (WHO ICD-10, ICD-9-CM or ICD-11).',
      sources: [
        { title: `ICD-10-CM codes under ${cat} (NLM Clinical Tables)`, url: `${API}?sf=code&df=code,name&terms=${encodeURIComponent(cat)}` },
        { title: 'CDC NCHS: ICD-10-CM', url: 'https://www.cdc.gov/nchs/icd/icd-10-cm/index.html' },
      ],
      data: { mode: 'not_found', code, children: near },
    });
  }

  const terms = keyTerms(question, { max: 6 });
  if (!terms.length) return generalAnswer(question, 'lablens-icd10', 'No condition or code was recognised in this question.');
  let used = terms;
  let res = await searchTitles(terms.join(' '));
  let via = null;
  if (!res.rows.length) {
    // Lay names ("heart attack") are not in the code titles; NLM's conditions table maps them.
    for (let n = terms.length; n >= 1 && !via; n--) {
      used = terms.slice(0, n);
      via = await layName(used.join(' '), true) || (n > 1 ? await layName(used.join(' '), false) : null);
    }
    if (via) res = await titles(via.codes);
  }
  // Last resort: fewer words, but never a single word out of several ("heart" is not "heart attack").
  for (let n = terms.length - 1; n >= 2 && !res.rows.length; n--) {
    used = terms.slice(0, n);
    res = await searchTitles(used.join(' '));
  }
  if (!res.rows.length) return generalAnswer(question, 'lablens-icd10', 'No ICD-10-CM code matched this question.', SOURCE);
  const asked = (used.join(' ') + ' ' + (via ? via.name : '')).toLowerCase();
  res.rows = res.rows.map((x, i) => ({ x, i, s: extraWords(x.name, asked) })).sort((p, q) => p.s - q.s || p.i - q.i).map(o => o.x).slice(0, 8);

  // No title is just the condition asked about ("stroke" only finds rare syndromes): lead with NLM's own mapping.
  if (!via && extraWords(res.rows[0].name, asked) > 0) {
    via = await layName(used.join(' '), true);
    const listed = via ? await titles(via.codes) : { rows: [] };
    if (!listed.rows.length) via = null;
    const added = listed.rows.filter(x => !res.rows.some(y => y.code === x.code));
    res = { total: res.total + added.length, rows: [...listed.rows, ...res.rows.filter(y => !listed.rows.some(x => x.code === y.code))].slice(0, 8) };
  }

  const text = (via ? `"${used.join(' ')}" is listed by NLM as ${via.name}. ` : '') + `For "${used.join(' ')}", the ICD-10-CM index returns ${res.total} matching code${res.total === 1 ? '' : 's'}. ` +
    `Top matches: ${res.rows.slice(0, 5).map((x, i) => `[${i + 1}] ${x.code} ${x.name}`).join('; ')}. ` +
    'The correct code depends on documented specificity (type, cause, laterality, episode); "unspecified" codes are for when the record lacks that detail. ICD-10-CM is the US modification of WHO ICD-10.';
  return finish({
    question, miner: 'lablens-icd10', answer: text, brief: `${res.rows[0].code}: ${res.rows[0].name}`,
    sources: [
      { title: `NLM Clinical Tables ICD-10-CM search: ${used.join(' ')}`, url: `${API}?sf=code,name&df=code,name&terms=${encodeURIComponent(used.join(' '))}` },
      { title: 'CDC NCHS: ICD-10-CM', url: 'https://www.cdc.gov/nchs/icd/icd-10-cm/index.html' },
    ],
    data: { mode: 'condition_to_codes', query: used.join(' '), total_matches: res.total, listed_as: via ? via.name : null, codes: res.rows },
  });
}
