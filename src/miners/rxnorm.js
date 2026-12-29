// RxCanon: normalises a drug name (brand, generic, misspelling) to RxNorm concepts:
// RxCUI, ingredients, brand names and the marketed strengths and dose forms. When a question sets
// two or more names side by side, it compares their active ingredients.

import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { resolveDrug, related, TTY_LABEL } from '../drugs.js';
import { keyTerms } from '../text.js';

const RX = 'https://rxnav.nlm.nih.gov/REST';

const COMPARES = /\b(?:vs|versus|same|identical|equivalent|interchangeable|compar\w+|differ(?:s|ent|ences?)?|confused?)\b/i;
const OPPOSITE = /\b(?:vs|versus|as|from|than|to|with(?! (?:respect|regard)))\b/i;
const PURPOSE = /\b(?:for|in|during|when|if|because|regarding|with (?:respect|regard))\b/i;
const LISTED = /,|&|\b(?:and|or|vs|versus)\b/i;
const MAX_NAMES = 4;

const nameIn = part => keyTerms(part).join(' ');
const and = list => (list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list.at(-1) : list[0]);

// The drugs a comparison names: { drugs, missing: names that did not resolve, cut: whether the list was too long }.
async function namedDrugs(question) {
  const cue = question.search(COMPARES);
  if (cue < 0) return { drugs: [], missing: [] };
  const link = question.slice(cue).match(OPPOSITE);
  const at = link && cue + link.index;
  const sides = (link ? [question.slice(0, at), question.slice(at + link[0].length)] : [question]).map(s => s.replace(new RegExp(COMPARES, 'gi'), ' '));
  const parts = [];
  for (const side of sides) {
    // "Tylenol for arthritis": keep the part that names the drug.
    const pieces = side.split(LISTED).map(p => p.split(PURPOSE).find(nameIn)).filter(Boolean);
    // "Augmentin" against "amoxicillin and clavulanate": the second side is one combination, not two drugs.
    const whole = link && pieces.length === 2 && await resolveDrug(side, { allowSpelling: false });
    parts.push(...(whole && whole.query === nameIn(side) ? [side.replace(LISTED, ' ')] : pieces));
  }
  const names = parts.slice(0, MAX_NAMES);
  let found = await Promise.all(names.map(n => resolveDrug(n)));
  // Beside a real drug, an everyday word is one too ("iron vs ferrous sulfate").
  if (found.some(Boolean)) found = await Promise.all(names.map((n, i) => found[i] || resolveDrug(n + ' drug')));
  const drugs = [...new Map(found.filter(Boolean).map(d => [d.query.toLowerCase(), d])).values()];
  return { drugs, missing: names.filter((n, i) => !found[i]).map(nameIn), cut: parts.length > MAX_NAMES };
}

const spellingNote = d => `"${d.query}" was spelling-corrected to "${d.corrected_to}"; confirm the intended drug.`;
const missingNote = missing => `This miner could not match ${and(missing.map(m => `"${m}"`))} to a drug in RxNorm.`;

async function compare(question, { drugs, missing, cut }) {
  const rows = await Promise.all(drugs.map(async d => {
    // Salts and combinations are traced to their base ingredients, so two salts of one drug match.
    const rel = await related(d.rxcui, ['IN', 'DF']);
    return { query: d.query, match: d.match, corrected_to: d.corrected_to || null, rxcui: d.rxcui, name: d.name, tty: d.tty,
      ingredients: d.tty === 'IN' ? d.ingredients : (rel.IN || []).map(i => ({ rxcui: i.rxcui, name: i.name })), dose_forms: (rel.DF || []).map(f => f.name) };
  }));
  const label = r => (r.query.toLowerCase() === r.name.toLowerCase() ? r.name : `${r.query} (${r.name})`);
  const labels = and(rows.map(label));
  const ids = r => r.ingredients.map(i => i.rxcui).sort().join();
  const every = [...new Map(rows.flatMap(r => r.ingredients).map(i => [i.rxcui, i])).values()];
  const holders = i => rows.filter(r => r.ingredients.some(x => x.rxcui === i.rxcui));
  const shared = every.filter(i => holders(i).length > 1);
  const unknown = rows.filter(r => !r.ingredients.length);

  let comparison, verdict, short;
  if (unknown.length) {
    [comparison, short] = ['unknown', 'ingredients not available'];
    verdict = `RxNorm did not return the active ingredients of ${and(unknown.map(label))}, so this cannot say whether ${labels} match.`;
  } else if (rows.every(r => ids(r) === ids(rows[0]))) {
    [comparison, short] = ['same', `same active ingredient${every.length > 1 ? 's' : ''}`];
    verdict = `In RxNorm (US National Library of Medicine), ${labels} have the same active ingredient${every.length > 1 ? 's' : ''}, ${and(every.map(i => i.name))}. ` +
      'Products with the same ingredient can still differ in salt, strength, dose form or release.';
  } else if (shared.length) {
    [comparison, short] = ['overlap', 'some ingredients in common'];
    verdict = `In RxNorm (US National Library of Medicine), ${labels} are not the same, but they overlap: ` +
      shared.map(i => `${i.name} is in ${holders(i).length === rows.length ? (rows.length === 2 ? 'both' : 'all of them') : and(holders(i).map(label))}`).join('; ') + '. ' +
      `Not shared: ${every.filter(i => !shared.includes(i)).map(i => `${i.name} (only in ${label(holders(i)[0])})`).join(', ') || 'none'}.`;
  } else {
    [comparison, short] = ['different', 'different active ingredients'];
    verdict = `In RxNorm (US National Library of Medicine), ${labels} are listed as different drugs, with no active ingredient in common. RxNorm also lists closely related ingredients separately, such as two forms of a vitamin or a drug and its mirror-image form.`;
  }
  const lines = rows.map(r => `${label(r)}: RxCUI ${r.rxcui}, ${TTY_LABEL[r.tty] || r.tty || 'concept'}` +
    (r.tty !== 'IN' && r.ingredients.length ? `, containing ${and(r.ingredients.slice(0, 6).map(i => `${i.name} (RxCUI ${i.rxcui})`))}${r.ingredients.length > 6 ? ` and ${r.ingredients.length - 6} more` : ''}` : '') +
    (r.dose_forms.length ? `; dose forms include ${r.dose_forms.slice(0, 4).join(', ')}` : '') + '.');
  const notes = [...rows.filter(r => r.corrected_to).map(spellingNote), ...(missing.length ? [missingNote(missing)] : []),
    ...(cut ? [`Only the first ${MAX_NAMES} names were compared.`] : [])];

  return finish({
    question, miner: 'lablens-rxnorm',
    answer: [verdict, 'RxNorm covers the US market; a brand sold elsewhere under the same name can contain something else.', ...lines, ...notes,
      'This compares names and ingredients only, not doses, effects or whether one can replace the other.'].join(' '),
    verbatim: true,
    brief: `${rows.map(r => r.name).join(' vs ')}: ${short}`,
    sources: [...new Map(rows.map(r => [r.rxcui, r])).values()].map(r => ({ title: `RxNav: ${r.name} (RxCUI ${r.rxcui})`, url: `https://mor.nlm.nih.gov/RxNav/search?searchBy=RXCUI&searchTerm=${r.rxcui}` })),
    data: { comparison, shared_ingredients: shared, drugs: rows, not_recognised: missing },
    limitations: notes,
  });
}

export async function answer(question) {
  const named = await namedDrugs(question);
  if (named.drugs.length > 1) return compare(question, named);
  // Only one side was recognised: describe that drug, and say which name was not found.
  const notes = named.drugs.length && named.missing.length ? [missingNote(named.missing)] : [];
  const drug = named.drugs[0] || await resolveDrug(question);
  if (!drug) return generalAnswer(question, 'lablens-rxnorm', 'RxNorm did not recognise a drug name in this question.', { host: 'rxnav.nlm.nih.gov', name: 'RxNorm (RxNav)' });
  const fuzzy = drug.match === 'spelling';

  const ingr = drug.ingredients[0] || { rxcui: drug.rxcui, name: drug.name };
  // A combination product is described by its own concept: one ingredient alone would list other brands.
  const about = drug.ingredients.length > 1 ? { rxcui: drug.rxcui, name: drug.name } : ingr;
  const rel = await related(about.rxcui, ['BN', 'SCD', 'SBD', 'DF']);
  const brands = (rel.BN || []).map(b => b.name);
  // Single-ingredient products first: "a / b" names are combinations.
  const combo = n => (n.includes(' / ') ? 1 : 0);
  const scd = (rel.SCD || []).map(c => c.name).sort((a, b) => combo(a) - combo(b));
  const sbd = (rel.SBD || []).length;
  const forms = [...new Set((rel.DF || []).map(c => c.name))];

  const text = [...notes, `RxNorm (US National Library of Medicine) maps "${drug.query}"${fuzzy ? ` (spelling corrected to "${drug.corrected_to}")` : ''} to ${drug.name} ` +
    `(RxCUI ${drug.rxcui}, ${TTY_LABEL[drug.tty] || drug.tty || 'concept'}). ` +
    (drug.ingredients.length ? `Active ingredient${drug.ingredients.length > 1 ? 's' : ''}: ${drug.ingredients.map(i => `${i.name} (RxCUI ${i.rxcui})`).join(', ')}. ` : '') +
    `RxNorm lists ${scd.length} generic clinical drug${scd.length === 1 ? '' : 's'} and ${sbd} branded product${sbd === 1 ? '' : 's'} for ${about.name}${about === ingr ? ' (including combinations)' : ''}` +
    (scd.length ? `, for example ${scd.slice(0, 3).join('; ')}` : '') + '. ' +
    (brands.length ? `Brand names include ${brands.slice(0, 6).join(', ')}${brands.length > 6 ? ` and ${brands.length - 6} more` : ''}. ` : 'No brand names are linked in RxNorm. ') +
    (forms.length ? `Dose forms: ${forms.slice(0, 6).join(', ')}. ` : '') +
    'RxNorm covers drugs on the US market; names and strengths elsewhere may differ.'].join(' ');

  return finish({
    question, miner: 'lablens-rxnorm', answer: text,
    brief: `${drug.name}: RxCUI ${drug.rxcui}${ingr.name !== drug.name ? `, ingredient${drug.ingredients.length > 1 ? 's' : ''} ` + drug.ingredients.map(i => i.name).join(' + ') : ''}`,
    sources: [
      { title: `RxNav: ${drug.name} (RxCUI ${drug.rxcui})`, url: `https://mor.nlm.nih.gov/RxNav/search?searchBy=RXCUI&searchTerm=${drug.rxcui}` },
      { title: `RxNorm REST: related concepts for ${about.name}`, url: `${RX}/rxcui/${about.rxcui}/related.json?tty=BN+SCD+SBD+DF` },
    ],
    data: {
      query: drug.query, match: drug.match, corrected_to: drug.corrected_to || null, rxcui: drug.rxcui, name: drug.name, tty: drug.tty,
      ingredients: drug.ingredients, brand_names: brands, clinical_drugs: scd.slice(0, 20), branded_product_count: sbd, dose_forms: forms,
    },
    limitations: [...(fuzzy ? [spellingNote(drug)] : []), ...notes],
  });
}
