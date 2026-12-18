// RecallRadar: FDA enforcement reports (recalls) for drugs, devices and food, with class,
// status, reason, firm and dates.

import { tryJson, env } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { resolveDrug } from '../drugs.js';
import { keyTerms, clip } from '../text.js';

const BASE = 'https://api.fda.gov';

function category(question) {
  if (/\b(device|devices|implant|pump|catheter|monitor|analy[sz]er|glucometer|stent|ventilator|syringe)\b/i.test(question)) return 'device';
  if (/\b(food|foods|snack|cheese|milk|infant formula|peanut|salmonella|listeria|e\.? ?coli|allergen)\b/i.test(question)) return 'food';
  return 'drug';
}

function fmt(d) { return d && d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : d; }

async function query(cat, search) {
  const key = env('OPENFDA_API_KEY');
  const url = `${BASE}/${cat}/enforcement.json?search=${encodeURIComponent(search).replace(/%2B/g, '+')}&limit=6&sort=report_date:desc` + (key ? '&api_key=' + key : '');
  return { r: await tryJson(url), url };
}

export async function answer(question) {
  const cat = category(question);
  let subject = null; let res = null;

  if (cat === 'drug') {
    const drug = await resolveDrug(question);
    if (drug) {
      subject = (drug.ingredients[0] && drug.ingredients[0].name) || drug.name;
      res = await query('drug', `product_description:"${subject}"`);
    }
  }
  if (!res || !res.r || !res.r.results) {
    const terms = keyTerms(question, { max: 4 });
    for (let n = terms.length; n >= 1 && !(res && res.r && res.r.results); n--) {
      const t = terms.slice(0, n);
      subject = t.join(' ');
      res = await query(cat, t.map(w => `product_description:"${w}"`).join('+AND+'));
      if (!(res.r && res.r.results)) res = await query(cat, t.map(w => `reason_for_recall:"${w}"`).join('+AND+'));
    }
  }
  if (!res || !res.r || !res.r.results || !res.r.results.length) {
    return generalAnswer(question, 'lablens-recalls', `The FDA enforcement (recall) database has no ${cat} recalls matching this question.`);
  }

  const total = res.r.meta && res.r.meta.results ? res.r.meta.results.total : res.r.results.length;
  const rec = res.r.results.map(x => ({
    recall_number: x.recall_number, classification: x.classification, status: x.status,
    product: clip(x.product_description, 160), reason: clip(x.reason_for_recall, 200), firm: x.recalling_firm,
    initiated: fmt(x.recall_initiation_date), reported: fmt(x.report_date), voluntary_mandated: x.voluntary_mandated,
    distribution: clip(x.distribution_pattern, 120), country: x.country,
  }));
  const classes = rec.reduce((a, x) => (a[x.classification] = (a[x.classification] || 0) + 1, a), {});
  const text = `FDA enforcement reports list ${total} ${cat} recall record${total === 1 ? '' : 's'} matching "${subject}". ` +
    `Most recent: ` + rec.slice(0, 3).map((x, i) => `[${i + 1}] ${x.recall_number} (${x.classification}, ${x.status.toLowerCase()}), reported ${x.reported}: ${x.firm} recalled "${clip(x.product, 90)}" because ${clip(x.reason, 120).replace(/\.$/, '')}`).join('; ') +
    `. Among the ${rec.length} newest records: ${Object.entries(classes).map(([k, v]) => `${v} × ${k}`).join(', ')} (Class I is the most serious). ` +
    'Enforcement reports cover recalls the FDA has classified; very new recalls may not be listed yet.';

  return finish({
    question, miner: 'lablens-recalls', answer: text,
    brief: `${total} FDA ${cat} recalls for ${subject}; latest ${rec[0].recall_number} (${rec[0].classification})`,
    sources: [
      { title: `openFDA ${cat} enforcement reports: ${subject}`, url: res.url.replace(/&api_key=[^&]+/, '') },
      { title: 'FDA Recalls, Market Withdrawals & Safety Alerts', url: 'https://www.fda.gov/safety/recalls-market-withdrawals-safety-alerts' },
    ],
    data: { category: cat, subject, total_matches: total, recalls: rec },
  });
}
