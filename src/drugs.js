// Shared drug-name resolver backed by NLM RxNorm (RxNav). Used by the RxNorm, label and recall miners.

import { tryJson, qs } from './http.js';
import { candidatePhrases } from './text.js';

const RX = 'https://rxnav.nlm.nih.gov/REST';

async function rxcuiFor(name) {
  const r = await tryJson(`${RX}/rxcui.json?` + qs({ name, search: 2 }));
  const ids = r && r.idGroup && r.idGroup.rxnormId;
  return ids && ids.length ? ids[0] : null;
}

export async function properties(rxcui) {
  const r = await tryJson(`${RX}/rxcui/${rxcui}/properties.json`);
  return (r && r.properties) || null;
}

export async function related(rxcui, ttys) {
  const r = await tryJson(`${RX}/rxcui/${rxcui}/related.json?` + qs({ tty: ttys.join(' ') }));
  const groups = (r && r.relatedGroup && r.relatedGroup.conceptGroup) || [];
  const out = {};
  for (const g of groups) out[g.tty] = (g.conceptProperties || []).map(c => ({ rxcui: c.rxcui, name: c.name, tty: c.tty }));
  return out;
}

// Optimal-string-alignment distance (Levenshtein + adjacent transposition), case-insensitive.
export function editDistance(a, b) {
  a = a.toLowerCase(); b = b.toLowerCase();
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

async function concept(rxcui, query, match, props) {
  props = props || await properties(rxcui);
  let ingredients = [];
  if (props && (props.tty === 'IN' || props.tty === 'PIN' || props.tty === 'MIN')) {
    ingredients = [{ rxcui, name: props.name }];
  } else {
    const rel = await related(rxcui, ['IN', 'MIN']);
    ingredients = (rel.IN || rel.MIN || []).slice(0, 4);
  }
  return { query, rxcui, name: props ? props.name : query, tty: props ? props.tty : null, ingredients, match };
}

// RxNav spelling suggestions, keeping the closest suggestion (so "metfromin" -> metformin, not merbromin).
async function spelled(word) {
  if (word.length < 6 || /\s/.test(word)) return null;
  const r = await tryJson(`${RX}/spellingsuggestions.json?` + qs({ name: word }));
  const list = (r && r.suggestionGroup && r.suggestionGroup.suggestionList && r.suggestionGroup.suggestionList.suggestion) || [];
  if (!list.length) return null;
  const best = list.map(s => ({ s, d: editDistance(word, s) })).sort((x, y) => x.d - y.d)[0];
  return best.d <= Math.max(1, Math.floor(word.length / 4)) ? best.s : null;
}

/**
 * Find the drug a question is about.
 * Returns { query, rxcui, name, tty, ingredients:[{rxcui,name}], match: 'normalized'|'spelling' } or null.
 */
// Everyday words that RxNorm also lists. They count as a drug only when the question is about drugs.
const EVERYDAY = new Set(['water', 'ice', 'salt', 'sugar', 'alcohol', 'oxygen', 'air', 'gold', 'silver', 'iron', 'copper', 'honey', 'milk', 'egg', 'eggs', 'beef', 'pork',
  'chicken', 'fish', 'coffee', 'tea', 'tobacco', 'garlic', 'ginger', 'cinnamon', 'lemon', 'orange', 'apple', 'banana', 'corn', 'wheat', 'rice', 'oat', 'oats', 'soy', 'peanut',
  'almond', 'lettuce', 'tomato', 'potato', 'carrot', 'onion', 'mustard', 'pepper', 'vinegar', 'cotton', 'wool', 'silk', 'grass', 'dust', 'smoke', 'charcoal', 'carbon', 'helium',
  'hydrogen', 'nitrogen', 'lead', 'mercury', 'zinc', 'dog', 'cat', 'horse', 'cattle', 'mouse', 'earth', 'sun', 'today', 'balance', 'relief', 'focus', 'pure', 'complete', 'react', 'today']);
const DRUG_CUE = /\b(rx\s?cui|rxnorm|drugs?|medicines?|medications?|labels?|ingredients?|brand|generic|dos(e|es|age|ing)|tablets?|capsules?|prescri\w*|contraindicat\w*|indicat\w*|interact\w*|side effects?|boxed|supplements?)\b/i;
// Allergen extracts and food "preparations" share names with ordinary foods.
const NOT_A_MEDICINE = /\b(allergenic|extract|preparation|pollen|dander)\b/i;

export async function resolveDrug(question, { allowSpelling = true, medicinesOnly = false } = {}) {
  // "What drug is RxCUI 6809?"
  const id = question.match(/\brx\s?cui\s*(?:code|number|id|is|:|#|=)?\s*(\d{2,8})\b/i);
  if (id) {
    const props = await properties(id[1]);
    if (props) return concept(id[1], `RxCUI ${id[1]}`, 'rxcui', props);
  }
  // "Claritin D" is Claritin-D, a different product from Claritin.
  question = question.replace(/\b(?!vitamin\b)([a-z]{4,}) D\b/gi, (all, name) => (/ D$/.test(all) ? `${name}-D` : all));
  const cands = candidatePhrases(question, { max: 10 }).filter(c => c.length >= 3)
    .filter(c => (!medicinesOnly && DRUG_CUE.test(question)) || !EVERYDAY.has(c.toLowerCase()));
  // Check candidates in parallel batches of 5, keep the first in priority order that resolves.
  for (let i = 0; i < cands.length; i += 5) {
    const batch = cands.slice(i, i + 5);
    const ids = await Promise.all(batch.map(rxcuiFor));
    for (const [k, rxcui] of ids.entries()) {
      if (!rxcui) continue;
      const c = await concept(rxcui, batch[k], 'normalized');
      if (!(medicinesOnly && [c.name, ...c.ingredients.map(x => x.name)].some(n => NOT_A_MEDICINE.test(n)))) return c;
    }
  }
  if (!allowSpelling) return null;
  const singles = cands.filter(c => !/\s/.test(c)).slice(0, 5);
  const fixes = await Promise.all(singles.map(spelled));
  for (let i = 0; i < singles.length; i++) {
    if (!fixes[i]) continue;
    const id = await rxcuiFor(fixes[i]);
    if (id) {
      const c = await concept(id, singles[i], 'spelling');
      c.corrected_to = fixes[i];
      return c;
    }
  }
  return null;
}

export const TTY_LABEL = {
  IN: 'ingredient', PIN: 'precise ingredient', MIN: 'multiple ingredients', BN: 'brand name', SCD: 'clinical drug',
  SBD: 'branded drug', SCDF: 'clinical dose form', SBDF: 'branded dose form', DF: 'dose form', GPCK: 'generic pack', BPCK: 'branded pack',
  SCDC: 'clinical drug component', SBDC: 'branded drug component', SCDG: 'clinical dose form group', SBDG: 'branded dose form group',
};
