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

// NLM's conditions table: consumer and clinical names, each with its ICD-10-CM code(s). Only the same name
// counts, with or without its trailing bracket: "Tuberculosis (TB) exposure" is not "tuberculosis".
async function layName(name) {
  const r = await tryJson(CONDITIONS + '?' + qs({ terms: name, df: 'primary_name,consumer_name,icd10cm_codes', maxList: 20 }));
  const n = name.toLowerCase();
  const names = v => { const m = (v || '').toLowerCase().match(/^(.*?)(?:\s*\(([^()]*(?:\([^()]*\))?)\))?$/); return m ? [m[1], m[2]] : []; };
  const row = ((r && r[3]) || []).find(x => x[2] && [x[0], x[1]].some(v => names(v).includes(n)));
  return row ? { name: row[0], codes: row[2].split(/,\s*/).slice(0, 5) } : null;
}

// ICD-10-CM titles say "malignant neoplasm of breast", never "breast cancer".
function officialWords(terms) {
  const t = terms.join(' ').toLowerCase().split(/\s+/);
  if (!t.includes('cancer') && !t.includes('cancers')) return null;
  const rest = t.filter(w => !/^cancers?$/.test(w));
  return rest.length ? ['malignant', 'neoplasm', ...rest].join(' ') : null;
}

async function titles(codes) {
  const found = await Promise.all(codes.map(async c => (await search(c, 12)).rows.find(x => x.code === c)));
  const rows = found.filter(Boolean);
  return { total: rows.length, rows };
}

// How many words a code title adds to what was asked; "unspecified"-type words add nothing.
// Ranks J45.909 "Unspecified asthma, uncomplicated" above J45.998 "Other asthma" for "asthma".
const NEUTRAL = new Set(['unspecified', 'uncomplicated', 'without', 'complication', 'complications', 'organism', 'mellitus', 'primary', 'disease', 'acute', 'and', 'of', 'the', 'or', 'site', 'type', 'female', 'male', 'right', 'left', 'as', 'by', 'initial', 'encounter', 'not', 'pure']);
function extraWords(title, asked) {
  const has = new Set(asked.split(/[^a-z0-9]+/));
  return title.toLowerCase().split(/[^a-z0-9]+/).filter(w => w && !NEUTRAL.has(w) && !has.has(w)).length;
}

// "Personal history of X" or "exposure to X" is not X, unless the question said so.
const OTHER_MEANING = /\b(history|exposure|screening|susceptibility|sequela|carrier|vaccination|secondary)\b/i;
function changedMeaning(title, asked) {
  const m = title.match(OTHER_MEANING);
  return m && !asked.toLowerCase().includes(m[1].toLowerCase()) ? 1 : 0;
}

// Closest title first; among equals, the "unspecified" code, then the service's own order.
function rank(rows, asked, question = '') {
  // "with aura" must not lead to "without aura", nor the other way round.
  const wants = [...question.toLowerCase().matchAll(/\b(with|without)\s+(\w{3,})/g)];
  const opposite = title => (wants.some(([, w, x]) => new RegExp(`\\b${w === 'with' ? 'without' : 'with'} ${x}`, 'i').test(title)) ? 5 : 0);
  return rows.map((x, i) => ({ x, i, s: extraWords(x.name, asked.toLowerCase()) + 3 * changedMeaning(x.name, asked) + opposite(x.name), u: (x.name.match(/unspecified/gi) || []).length }))
    .sort((p, q) => p.s - q.s || q.u - p.u || p.i - q.i).map(o => o.x);
}

// Fixed everyday names whose code title uses other words. "Diabetes" alone means diabetes mellitus, not insipidus.
const EVERYDAY_NAMES = {
  diabetes: 'diabetes mellitus', cold: 'common cold', 'kidney stone': 'calculus of kidney', 'kidney stones': 'calculus of kidney', 'dog bite': 'bitten by dog', 'cat bite': 'bitten by cat',
  'high cholesterol': 'pure hypercholesterolemia',
};

const NOISE = /^(billing|bill|billable|coding|coded|insurance|claims?|correct|right|appropriate|proper|assign|years?|year-old|old|boy|girl|man|men|woman|women|male|female|child|children|adults?|person|someone|medical|cm|10-cm|diagnosed|having|suffering|pain-free)$/i;
const CHANGES_MEANING = /^(history|family|personal|screening|exposure|exposed|vaccin\w*|immuni[sz]ation|suspected|prevention|pregnan\w*|newborn|neonatal|congenital|secondary|metastatic|sequela\w*|encounter|follow-?up|aftercare|resolved|remission|status|risk|without|drug-?induced|gestational)$/i;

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

  const terms = keyTerms(question, { max: 8 }).filter(w => !NOISE.test(w)).slice(0, 6);
  if (!terms.length) return generalAnswer(question, 'lablens-icd10', 'No condition or code was recognised in this question.');
  const full = terms.join(' ');
  let used = full;
  let via = null;
  const official0 = EVERYDAY_NAMES[full.toLowerCase()];
  if (official0) used = official0;
  let res = await searchTitles(used);
  const exactTitle = () => res.rows.length > 0 && Math.min(...res.rows.map(x => extraWords(x.name, used.toLowerCase()))) === 0;
  // No title is just this condition ("heart attack", "stroke"): use NLM's own mapping of the name.
  if (!exactTitle() || used !== full) {
    via = await layName(used);
    const listed = via ? await titles(via.codes) : { rows: [] };
    if (!listed.rows.length) via = null;
    else {
      const rest = res.rows.filter(y => !listed.rows.some(x => x.code === y.code));
      res = { total: listed.rows.length + Math.max(rest.length, res.total - (res.rows.length - rest.length)), rows: [...listed.rows, ...rank(rest, used, question)] };
    }
  }
  const official = officialWords(terms);
  let asked = used;
  if (!via && official) {
    const x = await searchTitles(official);
    if (x.rows.length) { res = x; asked = official; }
  }
  // Fewer words, but never one out of several, and not when a dropped word changes the meaning
  // ("heart attack history" is not "heart attack").
  for (let n = terms.length - 1; n >= 2 && !res.rows.length; n--) {
    if (terms.slice(n).some(w => CHANGES_MEANING.test(w))) break;
    used = asked = terms.slice(0, n).join(' ');
    res = await searchTitles(used);
    if (!res.rows.length) {
      via = await layName(used);
      if (via) res = await titles(via.codes);
      if (!res.rows.length) via = null;
    }
  }
  if (!res.rows.length) return generalAnswer(question, 'lablens-icd10', 'No ICD-10-CM code matched this question.', SOURCE);
  const narrowed = full.toLowerCase().startsWith(used.toLowerCase()) && used.length < full.length;
  res.rows = (via ? res.rows : rank(res.rows, asked, question)).slice(0, 8);
  const inexact = !via && extraWords(res.rows[0].name, asked.toLowerCase()) > 0;

  const text = (narrowed ? `No code matches all of "${full}"; these are for "${used}" only. ` : '') + (via ? `"${used}" is listed by NLM as ${via.name}. ` : '') +
    (asked !== used ? `ICD-10-CM calls this "malignant neoplasm". ` : '') + (inexact ? 'No title is exactly this condition, so the first code is a candidate, not the answer. ' : '') + `For "${used}", the ICD-10-CM index returns ${res.total} matching code${res.total === 1 ? '' : 's'}. ` +
    `Top matches: ${res.rows.slice(0, 5).map((x, i) => `[${i + 1}] ${x.code} ${x.name}`).join('; ')}. ` +
    'The correct code depends on documented specificity (type, cause, laterality, episode); "unspecified" codes are for when the record lacks that detail. ICD-10-CM is the US modification of WHO ICD-10.';
  return finish({
    question, miner: 'lablens-icd10', answer: text, brief: `${res.rows[0].code}: ${res.rows[0].name}`,
    sources: [
      { title: `NLM Clinical Tables ICD-10-CM search: ${used}`, url: `${API}?sf=code,name&df=code,name&terms=${encodeURIComponent(used)}` },
      { title: 'CDC NCHS: ICD-10-CM', url: 'https://www.cdc.gov/nchs/icd/icd-10-cm/index.html' },
    ],
    data: { mode: 'condition_to_codes', query: used, total_matches: res.total, listed_as: via ? via.name : null, codes: res.rows },
    limitations: narrowed ? [`Search narrowed from "${full}" to "${used}".`] : [],
  });
}
