// LabelWatch: official US product labelling (FDA SPL via openFDA) quoted verbatim by section,
// with label version, effective date, manufacturer and a DailyMed link.

import { tryJson, env, sourceDown } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { resolveDrug } from '../drugs.js';
import { clipSentence } from '../text.js';

const API = 'https://api.fda.gov/drug/label.json';
const SOURCE = { host: 'api.fda.gov', name: 'openFDA' };

const SECTIONS = [
  { key: 'boxed_warning', label: 'Boxed warning', re: /boxed|black box/i },
  { key: 'indications_and_usage', label: 'Indications and usage', re: /\bindicat|used for|approved for|use[sd]? (in|to)|what (is|does) .* (for|treat)/i },
  { key: 'contraindications', alt: 'do_not_use', label: 'Contraindications', re: /contraindicat|should not|must not|avoid/i },
  { key: 'warnings_and_cautions', alt: 'warnings', label: 'Warnings and precautions', re: /warning|precaution|caution|risk/i },
  { key: 'adverse_reactions', label: 'Adverse reactions', re: /adverse|side effect|reaction/i },
  { key: 'drug_interactions', label: 'Drug interactions', re: /interact/i },
  { key: 'pregnancy', alt: ['pregnancy_or_breast_feeding', 'use_in_specific_populations'], label: 'Pregnancy / specific populations', re: /pregnan|lactat|breast|pediatric|paediatric|elderly|geriatric|renal|hepatic/i },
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
  const v = label[s.key] || label[[].concat(s.alt || []).find(k => label[k])];
  if (!v || !v.length) return null;
  return v.join(' ').replace(/\s+/g, ' ').replace(/^\d+(\.\d+)*\s+[A-Z][A-Z &]+\s+/, '').trim();
}

function fmtDate(yyyymmdd) {
  return yyyymmdd && yyyymmdd.length === 8 ? `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6)}` : yyyymmdd;
}

export async function answer(question) {
  const drug = await resolveDrug(question);
  if (!drug) return generalAnswer(question, 'lablens-druglabel', 'No drug name in this question matched RxNorm, so no FDA label was looked up.');

  const key = env('OPENFDA_API_KEY');
  const isBrand = ['BN', 'SBD'].includes(drug.tty);
  const ingredients = (drug.ingredients.length ? drug.ingredients.map(i => i.name) : [drug.name]).map(n => n.toLowerCase());
  const brandName = drug.name.replace(/^.*\[(.+)\]$/, '$1').toLowerCase();
  const all = field => ingredients.map(n => `openfda.${field}:"${n}"`).join('+AND+');
  // Sorting by date alone would pick a combination product for a single-ingredient question.
  const single = ingredients.length === 1 ? '+AND+NOT+openfda.generic_name:"and"' : '';
  const RX = '+AND+openfda.product_type:"HUMAN PRESCRIPTION DRUG"';
  const inBrand = `openfda.brand_name:"${brandName}"`;
  const attempts = [
    ...(isBrand ? [`${inBrand}+AND+${all('generic_name')}`, `${inBrand}+AND+${all('substance_name')}`, inBrand] : []),
    all('generic_name') + single, all('substance_name') + single, all('generic_name'),
    ...(isBrand ? [] : [inBrand]),
  ].flatMap(q => [q + RX, q]);
  // A brand can cover products with other ingredients (Tylenol PM, Tylenol lidocaine cream), and openFDA
  // sorts by date: keep only labels with this drug's ingredients, and exactly those where possible.
  const mainWord = n => n.replace(/\(.*?\)/g, ' ').split(/[^a-z0-9]+/).sort((a, b) => b.length - a.length)[0].slice(0, 9);
  const contents = l => [...((l.openfda || {}).generic_name || []), ...((l.openfda || {}).substance_name || [])].join(' ').toLowerCase();
  const sameDrug = l => ingredients.every(n => contents(l).includes(mainWord(n)));
  const onlyThese = l => {
    const o = l.openfda || {};
    if (o.substance_name) return o.substance_name.length === ingredients.length;
    return ((o.generic_name || [''])[0].split(/,|\band\b/i).length) === ingredients.length; // biologics often have no substance list
  };
  const isRx = l => ((l.openfda || {}).product_type || [])[0] === 'HUMAN PRESCRIPTION DRUG';
  const fetchLabels = async search => {
    const x = await tryJson(`${API}?search=${encodeURIComponent(search).replace(/%2B/g, '+')}&limit=10&sort=effective_time:desc` + (key ? '&api_key=' + key : ''));
    return { x, labels: ((x && x.results) || []).filter(sameDrug) };
  };
  const pick = list => list.find(l => l.indications_and_usage && isRx(l)) || list[0];
  let label = null; let r = null; let usedAttempt = -1;
  let combination = null;
  for (const [i, search] of attempts.entries()) {
    const { x, labels } = await fetchLabels(search);
    label = pick(labels.filter(onlyThese));
    if (label) { r = x; usedAttempt = i; break; }
    if (labels.length && !combination) combination = { label: pick(labels), r: x, i };
    if (sourceDown(SOURCE.host)) break;
  }
  if (!label && combination) ({ label, r, i: usedAttempt } = combination);
  if (!label) return generalAnswer(question, 'lablens-druglabel', `openFDA has no US product label indexed for ${drug.name}.`, SOURCE);
  const brandMissing = isBrand && usedAttempt > 5;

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
    if (t) quoted.push({ section: s.label, text: clipSentence(t, s.key === 'boxed_warning' ? 320 : 420), full_length_chars: t.length });
  }
  const missing = wanted.filter(s => !sectionText(label, s) && s.key !== 'boxed_warning').map(s => s.label);

  // A question about a boxed warning always gets a direct answer. Over-the-counter labels have none, but the
  // prescription form of the same ingredient may.
  let boxedNote = '';
  let rxLabel = null;
  if (SECTIONS[0].re.test(question) && !sectionText(label, SECTIONS[0])) {
    boxedNote = `The ${brand || generic} label${isRx(label) ? (route ? ` (${route.toLowerCase()})` : '') : ' (over the counter)'} has no boxed warning. `;
    // Labels differ by route and form: eye drops can lack the warning that the tablets carry.
    const { labels } = await fetchLabels(all('generic_name') + single + RX + '+AND+_exists_:boxed_warning');
    rxLabel = labels.filter(onlyThese).find(l => sectionText(l, SECTIONS[0])) || null;
    const t = rxLabel && clipSentence(sectionText(rxLabel, SECTIONS[0]), 320);
    const rxRoute = rxLabel && ((rxLabel.openfda || {}).route || []).join(', ').toLowerCase();
    if (rxLabel) boxedNote += `${isRx(label) ? 'Another' : 'The'} prescription label for ${ingredients.join(' and ')} (${rxRoute ? rxRoute + ', ' : ''}${((rxLabel.openfda || {}).manufacturer_name || ['labeler'])[0].replace(/\.$/, '')}, effective ${fmtDate(rxLabel.effective_time)}) does: "${t}" `;
  }

  const head = (brandMissing ? `No label is indexed under the brand name ${drug.name}, so this is a label for its active ingredient. ` : '') + boxedNote +
    `The most recent indexed US label for ${generic}${brand ? ` (${brand})` : ''} from ${mfr || 'the listed labeler'}` +
    `${route ? `, route ${route.toLowerCase()}` : ''}, is SPL version ${label.version || '?'} effective ${eff} (set ID ${setId}); ` +
    `${total.toLocaleString('en-US')} label${total === 1 ? ' matches' : 's match'} this openFDA search. `;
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
      ...(rxLabel ? [{ title: `DailyMed prescription label: ${ingredients.join(' + ')}`, url: `https://dailymed.nlm.nih.gov/dailymed/lookup.cfm?setid=${rxLabel.set_id}` }] : []),
    ],
    data: {
      drug: { query: drug.query, rxcui: drug.rxcui, name: drug.name, ingredients: drug.ingredients },
      label: { brand, generic, manufacturer: mfr, route, product_type: (o.product_type || [])[0], spl_version: label.version, effective_date: eff, set_id: setId, label_id: label.id, labels_indexed: total },
      sections: quoted, sections_missing: missing, jurisdiction: 'US (FDA)',
    },
  });
}
