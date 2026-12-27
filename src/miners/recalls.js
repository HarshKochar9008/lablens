// RecallRadar: FDA enforcement reports (recalls) for drugs, devices and food, with class,
// status, reason, firm and dates.

import { tryJson, env, sourceDown } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { resolveDrug, editDistance } from '../drugs.js';
import { keyTerms, clip } from '../text.js';

const BASE = 'https://api.fda.gov';

const SOURCE = { host: 'api.fda.gov', name: 'openFDA' };

const DEVICE = /\b(devices?|implants?|pumps?|catheters?|monitors?|analy[sz]ers?|glucometers?|stents?|ventilators?|syringes?|pacemakers?|defibrillators?|cpaps?|bipaps?|masks?|gloves?|hearing aids?|contact lens(?:es)?|wheelchairs?|test strips?|test kits?)\b/i;
const FOOD = /\b(foods?|snacks?|chees\w+|milk|infant formula|baby formula|salmonella|listeria|e\.? ?coli|allergens?|lettuce|romaine|spinach|salads?|vegetables?|onions?|cucumbers?|carrots?|tomato(?:es)?|potato(?:es)?|sprouts|mushrooms?|broccoli|fruits?|apples?|berries|strawberr\w+|blueberr\w+|peach(?:es)?|cantaloupes?|melons?|mango(?:es)?|avocado(?:e?s)?|beef|pork|chicken|turkey|meat|meats|poultry|sausages?|ham|bacon|deli|eggs?|fish|salmon|tuna|shrimp|oysters?|seafood|peanuts?|nuts?|almonds?|pistachios?|walnuts?|cashews?|tahini|hummus|butter|ice cream|yogh?urt|chocolates?|candy|cookies?|crackers|cereals?|granola|flour|bread|pasta|noodles|rice|sauces?|soups?|juices?|sodas?|bottled water|coffee|tea|spices?|cinnamon|honey|applesauce|pizza)\b/i;
const MEAT = /\b(beef|pork|chicken|turkey|meats?|poultry|sausages?|ham|bacon)\b/i;

// Where to look, in order. Without a clear cue the question may be about a drug or a food; a device needs a cue,
// because device records also match cars and gadgets ("Tesla Model" finds MRI scanners).
function categories(question) {
  if (DEVICE.test(question)) return ['device'];
  if (FOOD.test(question)) return ['food'];
  if (/\b(drugs?|medicines?|medications?|tablets?|capsules?|injections?|prescription)\b/i.test(question)) return ['drug'];
  return ['drug', 'food'];
}

// "class I", "class 2" -> openFDA's exact classification value.
function detectClass(question) {
  const m = question.match(/\bclass[\s-]*(iii|ii|i|[123])\b/i);
  if (!m) return null;
  return 'Class ' + ({ 1: 'I', 2: 'II', 3: 'III' }[m[1]] || m[1].toUpperCase());
}

// "2000 mg" and "2000 IU" are doses, not years; the enforcement data starts in 2004.
const NOT_A_DOSE = String.raw`\b(?![\s-]*(?:mg|mcg|[µμ]g|ug|g|gm|grams?|ml|l|iu|i\.u\.|units?|meq|ct|count|tablets?|capsules?|pills?)\b)`;
const DATED = new RegExp(String.raw`\b(in|during|from|since|after)\s+(20\d{2})${NOT_A_DOSE}`, 'i');
const BARE_YEAR = new RegExp(String.raw`\b(200[4-9]|20[1-3]\d)${NOT_A_DOSE}`, 'i');

function detectReportDates(question) {
  const m = question.match(DATED);
  if (!m) {
    const year = question.match(BARE_YEAR);
    return year ? { from: year[1], to: year[1], label: `reported in ${year[1]}` } : null;
  }
  if (/^(in|during)$/i.test(m[1])) return { from: m[2], to: m[2], label: `reported in ${m[2]}` };
  const from = /^after$/i.test(m[1]) ? String(Number(m[2]) + 1) : m[2];
  return { from, to: '2099', label: `reported since ${from}` };
}

const anyField = (values, fields) => '(' + fields.flatMap(f => values.map(v => `${f}:"${v}"`)).join('+') + ')';
// openFDA does not stem, so ask for the singular and the plural.
function forms(term) {
  const w = term.toLowerCase();
  if (/[^s]s$/.test(w) && w.length > 4) return [w, w.slice(0, -1)];
  return /[a-rt-z]$/.test(w) && w.length > 3 ? [w, w + 's'] : [w];
}

// Two-word foods are one search term: "ground" and "beef" apart also match pepper steak.
const COMPOUND = /^(ice cream|baby powder|whole foods|dog food|cat food|pet food|ground beef|peanut butter|infant formula|baby formula|bottled water|hot dogs?|(?:baby|dog|cat|pet) food|sour cream|cream cheese)$/i;
function joinCompounds(terms) {
  return terms.reduce((out, w) => {
    if (out.length && COMPOUND.test(`${out[out.length - 1]} ${w}`)) out[out.length - 1] += ' ' + w;
    else out.push(w);
    return out;
  }, []);
}

function fmt(d) { return d && d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : d; }

async function query(cat, search) {
  const key = env('OPENFDA_API_KEY');
  const url = `${BASE}/${cat}/enforcement.json?search=${encodeURIComponent(search).replace(/%2B/g, '+')}&limit=6&sort=report_date:desc` + (key ? '&api_key=' + key : '');
  return { r: await tryJson(url), url };
}

export async function answer(question) {
  const cats = categories(question);
  let cat = cats[0];
  const cls = detectClass(question);
  const dates = detectReportDates(question);
  const filters = [cls ? `classification.exact:"${cls}"` : null, dates ? `report_date:[${dates.from}0101+TO+${dates.to}1231]` : null].filter(Boolean);
  const filterLabel = [cls, dates && dates.label].filter(Boolean).join(', ');
  const asksForRecalls = /\b(recall\w*|withdraw\w*|enforcement|contaminat\w*|safety|unsafe|fda|class)\b/i.test(question);
  const notes = MEAT.test(question) ? ['Most meat, poultry and processed-egg recalls are run by the USDA (FSIS), not the FDA, and are not in this database.'] : [];
  const found = x => !!(x && x.r && x.r.results && x.r.results.length);
  const run = (c, clauses) => query(c, [...clauses, ...filters].join('+AND+'));
  let subject = null; let res = null; let knownDrug = null;

  const byDrug = async drug => {
    // "insulin, regular, human" is an RxNorm name, not label wording: search its first part.
    const names = (drug.ingredients.length ? drug.ingredients.map(i => i.name) : [drug.name]).map(n => n.split(',')[0]);
    return { subject: names.join(' + '), res: await run('drug', names.map(n => `product_description:"${n}"`)) };
  };
  if (cat === 'drug') {
    // Exact names only: a spelling guess ("drops" -> a droxidopa synonym) must not decide the subject.
    const drug = await resolveDrug(question, { allowSpelling: false, medicinesOnly: true });
    if (drug) ({ subject: knownDrug, res } = await byDrug(drug));
    if (found(res)) subject = knownDrug;
  }
  if (!found(res) && (cats.length === 1 && cat !== 'drug' || asksForRecalls)) {
    const terms = joinCompounds(keyTerms(question, { max: 5 })).filter(w => !/^(class|foods?|devices?|medical|because|due|happened|issued|announced|safe|eat|contaminat\w*|problems?|issues?|quality|risks?|medications?|linked|associated|related|tied|connected|involving|possible|potential|suspected|illness(?:es)?|20\d\d)$/i.test(w)).slice(0, 4);
    const tryIn = async (c, clauses, label) => {
      if (found(res) || sourceDown(SOURCE.host)) return;
      const x = await run(c, clauses);
      if (found(x)) { res = x; cat = c; subject = label; }
    };
    // A product name ("infusion pump") is matched as a phrase before its words are matched separately.
    if (terms.length > 1 && cat !== 'food') {
      const head = terms.slice(0, -1).join(' ');
      for (const c of cats) await tryIn(c, [anyField(forms(terms[terms.length - 1]).map(f => `${head} ${f}`), ['product_description'])], terms.join(' '));
    }
    // Every word first, then fewer, but never one word out of several: "baby" is not "baby stroller".
    for (let n = terms.length; n >= Math.min(2, terms.length) && n >= 1; n--) {
      const t = terms.slice(0, n);
      for (const c of cats) await tryIn(c, t.map(w => anyField(forms(w), ['product_description', 'reason_for_recall'])), t.join(' '));
    }
    if (found(res) && subject.split(' ').length < terms.join(' ').split(' ').length) notes.push(`No record matches all of "${terms.join(' ')}"; these match "${subject}" only.`);
  }
  // Last resort, and only to find records, never to deny them: a one-letter slip in a long drug name.
  if (!found(res) && !knownDrug && cats.includes('drug') && asksForRecalls && !sourceDown(SOURCE.host)) {
    const drug = await resolveDrug(question, { medicinesOnly: true });
    if (drug && drug.match === 'spelling' && drug.query.length >= 7 && editDistance(drug.query, drug.corrected_to) === 1) {
      const x = await byDrug(drug);
      if (found(x.res)) { ({ subject, res } = x); cat = 'drug'; notes.push(`Read "${drug.query}" as "${drug.corrected_to}".`); }
    }
  }
  if (!found(res)) {
    if (!knownDrug || !asksForRecalls || sourceDown(SOURCE.host)) {
      return generalAnswer(question, 'lablens-recalls', 'No FDA enforcement (recall) record was matched to this question, which does not mean the product was never recalled', SOURCE);
    }
    cat = 'drug'; subject = knownDrug;
    return finish({
      question, miner: 'lablens-recalls',
      answer: `As of ${new Date().toISOString().slice(0, 10)}, FDA enforcement reports list no ${cat} recall records matching "${subject}"${filterLabel ? ` (${filterLabel})` : ''}. ` +
        'The openFDA enforcement data starts in 2004 and covers recalls the FDA has classified, so a very new recall may not be listed yet; check the FDA recalls page for current alerts.',
      brief: `No FDA ${cat} recalls listed for ${subject}`,
      sources: [
        { title: `openFDA ${cat} enforcement reports: ${subject}`, url: res.url.replace(/&api_key=[^&]+/, '') },
        { title: 'FDA Recalls, Market Withdrawals & Safety Alerts', url: 'https://www.fda.gov/safety/recalls-market-withdrawals-safety-alerts' },
      ],
      data: { category: cat, subject, classification: cls, total_matches: 0, recalls: [] },
    });
  }

  const total = res.r.meta && res.r.meta.results ? res.r.meta.results.total : res.r.results.length;
  const rec = res.r.results.map(x => ({
    recall_number: x.recall_number, classification: x.classification, status: x.status,
    product: clip(x.product_description, 160), reason: clip(x.reason_for_recall, 200), firm: x.recalling_firm,
    initiated: fmt(x.recall_initiation_date), reported: fmt(x.report_date), voluntary_mandated: x.voluntary_mandated,
    distribution: clip(x.distribution_pattern, 120), country: x.country,
  }));
  const classes = rec.reduce((a, x) => (a[x.classification] = (a[x.classification] || 0) + 1, a), {});
  const text = notes.filter(n => /^(Read|No record)/.test(n)).map(n => n + ' ').join('') + `FDA enforcement reports list ${total.toLocaleString('en-US')} ${cls ? cls + ' ' : ''}${cat} recall record${total === 1 ? '' : 's'} matching "${subject}"${dates ? ` ${dates.label}` : ''}. ` +
    `Most recent: ` + rec.slice(0, 3).map((x, i) => `[${i + 1}] ${x.recall_number} (${x.classification}, ${(x.status || 'status n/a').toLowerCase()}), reported ${x.reported}: ${x.firm} recalled "${clip(x.product, 90)}" because ${clip(x.reason, 120).replace(/\.$/, '')}`).join('; ') +
    `. Among the ${rec.length} newest records: ${Object.entries(classes).map(([k, v]) => `${v} × ${k}`).join(', ')} (Class I is the most serious). ` +
    notes.filter(n => /^Most meat/.test(n)).map(n => n + ' ').join('') +
    'Enforcement reports cover recalls the FDA has classified; very new recalls may not be listed yet.';

  return finish({
    question, miner: 'lablens-recalls', answer: text,
    brief: `${total} FDA ${cat} recalls for ${subject}; latest ${rec[0].recall_number} (${rec[0].classification})`,
    sources: [
      { title: `openFDA ${cat} enforcement reports: ${subject}`, url: res.url.replace(/&api_key=[^&]+/, '') },
      { title: 'FDA Recalls, Market Withdrawals & Safety Alerts', url: 'https://www.fda.gov/safety/recalls-market-withdrawals-safety-alerts' },
    ],
    data: { category: cat, subject, classification: cls, total_matches: total, recalls: rec },
    limitations: notes,
  });
}
