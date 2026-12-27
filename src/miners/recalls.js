// RecallRadar: FDA enforcement reports (recalls) for drugs, devices and food, with class,
// status, reason, firm and dates.

import { tryJson, env, sourceDown } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { resolveDrug } from '../drugs.js';
import { keyTerms, clip } from '../text.js';

const BASE = 'https://api.fda.gov';

const SOURCE = { host: 'api.fda.gov', name: 'openFDA' };

function category(question) {
  if (/\b(devices?|implants?|pumps?|catheters?|monitors?|analy[sz]ers?|glucometers?|stents?|ventilators?|syringes?|pacemakers?|defibrillators?|test strips?|test kits?)\b/i.test(question)) return 'device';
  if (/\b(foods?|snacks?|cheeses?|milk|infant formula|peanuts?|salmonella|listeria|e\.? ?coli|allergens?)\b/i.test(question)) return 'food';
  return 'drug';
}

// "class I", "class 2" -> openFDA's exact classification value.
function detectClass(question) {
  const m = question.match(/\bclass[\s-]*(iii|ii|i|[123])\b/i);
  if (!m) return null;
  return 'Class ' + ({ 1: 'I', 2: 'II', 3: 'III' }[m[1]] || m[1].toUpperCase());
}

function detectReportDates(question) {
  const m = question.match(/\b(in|during|from|since|after)\s+(20\d{2})\b/i);
  if (!m) return null;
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

function fmt(d) { return d && d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : d; }

async function query(cat, search) {
  const key = env('OPENFDA_API_KEY');
  const url = `${BASE}/${cat}/enforcement.json?search=${encodeURIComponent(search).replace(/%2B/g, '+')}&limit=6&sort=report_date:desc` + (key ? '&api_key=' + key : '');
  return { r: await tryJson(url), url };
}

export async function answer(question) {
  const cat = category(question);
  const cls = detectClass(question);
  const dates = detectReportDates(question);
  const filters = [cls ? `classification.exact:"${cls}"` : null, dates ? `report_date:[${dates.from}0101+TO+${dates.to}1231]` : null].filter(Boolean);
  const filterLabel = [cls, dates && dates.label].filter(Boolean).join(', ');
  const asksForRecalls = /\b(recall\w*|withdraw\w*|enforcement|contaminat\w*|safety|unsafe|fda|class)\b/i.test(question);
  const found = x => !!(x && x.r && x.r.results && x.r.results.length);
  const run = clauses => query(cat, [...clauses, ...filters].join('+AND+'));
  let subject = null; let res = null; let knownDrug = false;

  if (cat === 'drug') {
    const drug = await resolveDrug(question);
    if (drug) {
      // "insulin, regular, human" is an RxNorm name, not label wording: search its first part.
      const names = (drug.ingredients.length ? drug.ingredients.map(i => i.name) : [drug.name]).map(n => n.split(',')[0]);
      knownDrug = true;
      subject = names.join(' + ');
      res = await run(names.map(n => `product_description:"${n}"`));
    }
  }
  if (!found(res) && !knownDrug && (cat !== 'drug' || asksForRecalls)) {
    const terms = keyTerms(question, { max: 5 }).filter(w => !/^(class|foods?|devices?|medical|20\d\d)\b/i.test(w)).slice(0, 4);
    // A product name ("infusion pump") is matched as a phrase before its words are matched separately.
    if (cat === 'device' && terms.length > 1) {
      const head = terms.slice(0, -1).join(' ');
      subject = terms.join(' ');
      res = await run([anyField(forms(terms[terms.length - 1]).map(f => `${head} ${f}`), ['product_description'])]);
    }
    for (let n = terms.length; n >= 1 && !found(res); n--) {
      const t = terms.slice(0, n);
      subject = t.join(' ');
      res = await run(t.map(w => anyField(forms(w), ['product_description', 'reason_for_recall'])));
    }
  }
  if (!found(res)) {
    if (!subject || !asksForRecalls || sourceDown(SOURCE.host)) {
      return generalAnswer(question, 'lablens-recalls', `The FDA enforcement (recall) database has no ${cat} recalls matching this question.`, SOURCE);
    }
    if (!knownDrug) return generalAnswer(question, 'lablens-recalls', `The FDA enforcement (recall) database has no ${cat} recalls matching "${subject}"${filterLabel ? ` (${filterLabel})` : ''}.`);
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
  const text = `FDA enforcement reports list ${total.toLocaleString('en-US')} ${cls ? cls + ' ' : ''}${cat} recall record${total === 1 ? '' : 's'} matching "${subject}"${dates ? ` ${dates.label}` : ''}. ` +
    `Most recent: ` + rec.slice(0, 3).map((x, i) => `[${i + 1}] ${x.recall_number} (${x.classification}, ${(x.status || 'status n/a').toLowerCase()}), reported ${x.reported}: ${x.firm} recalled "${clip(x.product, 90)}" because ${clip(x.reason, 120).replace(/\.$/, '')}`).join('; ') +
    `. Among the ${rec.length} newest records: ${Object.entries(classes).map(([k, v]) => `${v} × ${k}`).join(', ')} (Class I is the most serious). ` +
    'Enforcement reports cover recalls the FDA has classified; very new recalls may not be listed yet.';

  return finish({
    question, miner: 'lablens-recalls', answer: text,
    brief: `${total} FDA ${cat} recalls for ${subject}; latest ${rec[0].recall_number} (${rec[0].classification})`,
    sources: [
      { title: `openFDA ${cat} enforcement reports: ${subject}`, url: res.url.replace(/&api_key=[^&]+/, '') },
      { title: 'FDA Recalls, Market Withdrawals & Safety Alerts', url: 'https://www.fda.gov/safety/recalls-market-withdrawals-safety-alerts' },
    ],
    data: { category: cat, subject, classification: cls, total_matches: total, recalls: rec },
  });
}
