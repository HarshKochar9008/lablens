// RxCanon: normalises a drug name (brand, generic, misspelling) to RxNorm concepts:
// RxCUI, ingredients, brand names and the marketed strengths and dose forms.

import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { resolveDrug, related, TTY_LABEL } from '../drugs.js';

const RX = 'https://rxnav.nlm.nih.gov/REST';

export async function answer(question) {
  const drug = await resolveDrug(question);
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

  const text = `RxNorm (US National Library of Medicine) maps "${drug.query}"${fuzzy ? ` (spelling corrected to "${drug.corrected_to}")` : ''} to ${drug.name} ` +
    `(RxCUI ${drug.rxcui}, ${TTY_LABEL[drug.tty] || drug.tty || 'concept'}). ` +
    (drug.ingredients.length ? `Active ingredient${drug.ingredients.length > 1 ? 's' : ''}: ${drug.ingredients.map(i => `${i.name} (RxCUI ${i.rxcui})`).join(', ')}. ` : '') +
    `RxNorm lists ${scd.length} generic clinical drug${scd.length === 1 ? '' : 's'} and ${sbd} branded product${sbd === 1 ? '' : 's'} for ${about.name}${about === ingr ? ' (including combinations)' : ''}` +
    (scd.length ? `, for example ${scd.slice(0, 3).join('; ')}` : '') + '. ' +
    (brands.length ? `Brand names include ${brands.slice(0, 6).join(', ')}${brands.length > 6 ? ` and ${brands.length - 6} more` : ''}. ` : 'No brand names are linked in RxNorm. ') +
    (forms.length ? `Dose forms: ${forms.slice(0, 6).join(', ')}. ` : '') +
    'RxNorm covers drugs on the US market; names and strengths elsewhere may differ.';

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
    limitations: fuzzy ? [`"${drug.query}" was spelling-corrected to "${drug.corrected_to}"; confirm the intended drug.`] : [],
  });
}
