// LabelWatch: official US product labelling (FDA SPL via openFDA) quoted verbatim by section,
// with label version, effective date, manufacturer and a DailyMed link.

import { tryJson, qs, env } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { resolveDrug } from '../drugs.js';
import { clip } from '../text.js';

const API = 'https://api.fda.gov/drug/label.json';

const SECTIONS = [
  { key: 'boxed_warning', label: 'Boxed warning', re: /boxed|black box/i },
  { key: 'indications_and_usage', label: 'Indications and usage', re: /\bindicat|used for|approved for|use[sd]? (in|to)|what (is|does) .* (for|treat)/i },
  { key: 'contraindications', label: 'Contraindications', re: /contraindicat|should not|must not|avoid/i },
  { key: 'warnings_and_cautions', alt: 'warnings', label: 'Warnings and precautions', re: /warning|precaution|caution|risk/i },
  { key: 'adverse_reactions', label: 'Adverse reactions', re: /adverse|side effect|reaction/i },
  { key: 'drug_interactions', label: 'Drug interactions', re: /interact/i },
  { key: 'pregnancy', alt: 'use_in_specific_populations', label: 'Pregnancy / specific populations', re: /pregnan|lactat|breast|pediatric|paediatric|elderly|geriatric|renal|hepatic/i },
  { key: 'dosage_and_administration', label: 'Dosage and administration (label text)', re: /dos(e|age|ing)|administ|how (much|to take)/i },
  { key: 'mechanism_of_action', label: 'Mechanism of action', re: /mechanism|how does .* work/i },
];

function pickSections(question) {
  const asked = SECTIONS.filter(s => s.re.test(question));
  const base = asked.length ? asked : SECTIONS.filter(s => ['indications_and_usage', 'contraindications'].includes(s.key));
  // Always surface a boxed warning if the label has one.
  return [SECTIONS[0], ...base.filter(s => s.key !== 'boxed_warning')].slice(0, 4);
}

function sectionText(label, s) {
  const v = label[s.key] || (s.alt && label[s.alt]);
  if (!v || !v.length) return null;
  return v.join(' ').replace(/\s+/g, ' ').replace(/^\d+(\.\d+)*\s+[A-Z][A-Z &]+\s+/, '').trim();
}

function fmtDate(yyyymmdd) {
  return yyyymmdd && yyyymmdd.length === 8 ? `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6)}` : yyyymmdd;
}

export async function answer(question) {
  const drug = await resolveDrug(question);
  if (!drug) return generalAnswer(question, 'lablens-druglabel', 'No drug name in this question matched RxNorm, so no FDA label was looked up.');

  const names = [...new Set([drug.name, ...drug.ingredients.map(i => i.name)])].map(n => n.toLowerCase());
  const key = env('OPENFDA_API_KEY');
  let r = null;
  // A brand name in the question should find that brand's label; an ingredient should find generic labels.
  const fields = drug.tty === 'BN' || drug.tty === 'SBD'
    ? ['openfda.brand_name', 'openfda.generic_name', 'openfda.substance_name']
    : ['openfda.generic_name', 'openfda.substance_name', 'openfda.brand_name'];
  for (const field of fields) {
    const search = names.map(n => `${field}:"${n}"`).join('+');
    r = await tryJson(`${API}?search=${encodeURIComponent(search).replace(/%2B/g, '+')}&limit=5&sort=effective_time:desc` + (key ? '&api_key=' + key : ''));
    if (r && r.results && r.results.length) break;
  }
  if (!r || !r.results || !r.results.length) {
    return generalAnswer(question, 'lablens-druglabel', `openFDA has no US product label indexed for ${drug.name}.`);
  }

  // Prefer a prescription label with structured sections.
  const label = r.results.find(l => l.indications_and_usage && (l.openfda && (l.openfda.product_type || [])[0] === 'HUMAN PRESCRIPTION DRUG')) || r.results[0];
  const o = label.openfda || {};
  const brand = (o.brand_name || [])[0];
  const generic = (o.generic_name || [])[0] || drug.name;
  const mfr = (o.manufacturer_name || [])[0];
  const route = (o.route || []).join(', ');
  const eff = fmtDate(label.effective_time);
  const setId = label.set_id;
  const total = r.meta && r.meta.results ? r.meta.results.total : r.results.length;

  const wanted = pickSections(question);
  const quoted = [];
  for (const s of wanted) {
    const t = sectionText(label, s);
    if (t) quoted.push({ section: s.label, text: clip(t, s.key === 'boxed_warning' ? 320 : 420), full_length_chars: t.length });
  }
  const missing = wanted.filter(s => !sectionText(label, s) && s.key !== 'boxed_warning').map(s => s.label);

  const head = `The most recent indexed US label for ${generic}${brand ? ` (${brand})` : ''} from ${mfr || 'the listed labeler'}` +
    `${route ? `, route ${route.toLowerCase()}` : ''}, is SPL version ${label.version || '?'} effective ${eff} (set ID ${setId}); ` +
    `openFDA indexes ${total} label${total === 1 ? '' : 's'} for this product name. `;
  const body = quoted.length
    ? quoted.map(q => `${q.section} (verbatim excerpt): "${q.text}"`).join(' ')
    : 'This label has none of the requested sections.';
  const tail = (missing.length ? ` Not present in this label: ${missing.join(', ')}.` : '') +
    ' Excerpts are the official US wording; EU/UK and other labels can differ, and this is not prescribing advice.';

  const dailymed = `https://dailymed.nlm.nih.gov/dailymed/lookup.cfm?setid=${setId}`;
  return finish({
    question, miner: 'lablens-druglabel', answer: head + body + tail,
    brief: `${brand || generic} US label v${label.version || '?'} (${eff})${quoted.some(q => q.section === 'Boxed warning') ? ', boxed warning' : ''}`,
    sources: [
      { title: `DailyMed label: ${brand || generic} (${mfr || 'labeler'}), effective ${eff}`, url: dailymed },
      { title: `openFDA drug label record ${label.id}`, url: `${API}?search=id:"${label.id}"` },
      { title: `RxNorm: ${drug.name} (RxCUI ${drug.rxcui})`, url: `https://mor.nlm.nih.gov/RxNav/search?searchBy=RXCUI&searchTerm=${drug.rxcui}` },
    ],
    data: {
      drug: { query: drug.query, rxcui: drug.rxcui, name: drug.name, ingredients: drug.ingredients },
      label: { brand, generic, manufacturer: mfr, route, product_type: (o.product_type || [])[0], spl_version: label.version, effective_date: eff, set_id: setId, label_id: label.id, labels_indexed: total },
      sections: quoted, sections_missing: missing, jurisdiction: 'US (FDA)',
    },
  });
}
