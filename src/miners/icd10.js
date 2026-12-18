// ICDx: ICD-10-CM code lookup in both directions (code -> title, condition -> candidate codes)
// from the NLM Clinical Table Search Service.

import { tryJson, qs } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { keyTerms } from '../text.js';

const API = 'https://clinicaltables.nlm.nih.gov/api/icd10cm/v3/search';

export function detectIcdCode(text) {
  const m = (text || '').match(/\b([A-TV-Z][0-9][0-9AB](?:\.[0-9A-TV-Z]{1,4})?)\b/);
  return m ? m[1].toUpperCase() : null;
}

async function search(terms, maxList = 8) {
  const r = await tryJson(API + '?' + qs({ sf: 'code,name', df: 'code,name', terms, maxList }));
  return { total: (r && r[0]) || 0, rows: ((r && r[3]) || []).map(([code, name]) => ({ code, name })) };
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

  const terms = keyTerms(question, { max: 6 });
  let res = { total: 0, rows: [] }; let used = [];
  for (let n = terms.length; n >= 1; n--) {
    used = terms.slice(0, n);
    res = await search(used.join(' '));
    if (res.rows.length) break;
  }
  if (!res.rows.length) return generalAnswer(question, 'lablens-icd10', 'No ICD-10-CM code matched this question.');

  const text = `For "${used.join(' ')}", the ICD-10-CM index returns ${res.total} matching code${res.total === 1 ? '' : 's'}. ` +
    `Top matches: ${res.rows.slice(0, 5).map((x, i) => `[${i + 1}] ${x.code} ${x.name}`).join('; ')}. ` +
    'The correct code depends on documented specificity (type, cause, laterality, episode); "unspecified" codes are for when the record lacks that detail. ICD-10-CM is the US modification of WHO ICD-10.';
  return finish({
    question, miner: 'lablens-icd10', answer: text, brief: `${res.rows[0].code}: ${res.rows[0].name}`,
    sources: [
      { title: `NLM Clinical Tables ICD-10-CM search: ${used.join(' ')}`, url: `${API}?sf=code,name&df=code,name&terms=${encodeURIComponent(used.join(' '))}` },
      { title: 'CDC NCHS: ICD-10-CM', url: 'https://www.cdc.gov/nchs/icd/icd-10-cm/index.html' },
    ],
    data: { mode: 'condition_to_codes', query: used.join(' '), total_matches: res.total, codes: res.rows },
  });
}
