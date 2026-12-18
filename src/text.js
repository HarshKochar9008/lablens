// Turning a natural-language question into search terms, without a model.

const STOP = new Set(`a an the and or but if then than of for to in on at by with without from into onto over under about above below
between among across after before during since until per via vs versus as is are was were be been being am do does did done
doing have has had having can could should would will shall may might must not no nor only own same so too very just also
what which who whom whose when where why how this that these those there here it its it's they them their we our you your
i me my he him his she her please tell me give show find list get explain describe summarise summarize compare comparing
check verify lookup look up search any all some each every most more less many much few several latest recent current currently
now today new data info information details detail answer question question: one two three use used using known based report
reported reports according official public number numbers count total name names code codes id ids identifier identifiers
does exist existing available there's what's whats let's need want like versus etc e.g. i.e. us eu uk`.split(/\s+/));

// Words that describe the *task* in our domains rather than the entity being asked about.
const DOMAIN_GENERIC = new Set(`trial trials clinical study studies registered registry recruiting recruitment enrolling enrolment enrollment
completed terminated withdrawn suspended active ongoing status phase phases ii iii iv randomised randomized controlled rct rcts
drug drugs medicine medicines medication medications label labels labelling labeling prescribing indication indications
contraindication contraindications warning warnings boxed precautions adverse reaction reactions effect effects side dose doses
dosage dosing tablet tablets capsule capsules injection oral formulation strength strengths product products brand generic fda
recall recalls recalled enforcement safety communication gene genes protein proteins human mouse organism variant variants
identifier symbol sequence lab laboratory test tests testing level levels value values unit units convert conversion range
ranges reference specimen sample tube icd icd-10 icd10 icd-10-cm diagnosis diagnoses diagnostic condition conditions disease
diseases disorder disorders patients patient adults adult children paediatric pediatric evidence literature review reviews
systematic meta-analysis meta analysis paper papers article articles publication publications journal pubmed europe pmc
research endpoint endpoints outcome outcomes primary secondary inclusion exclusion criteria sponsor sponsors country countries
united states kingdom germany india france worldwide global`.split(/\s+/));

export function words(text) {
  return (text || '')
    .replace(/[“”"'`’]/g, ' ')
    .replace(/[^\p{L}\p{N}\-+./ ]/gu, ' ')
    .split(/\s+/)
    .map(w => w.replace(/^[-./]+|[-./]+$/g, ''))
    .filter(Boolean);
}

// Content words in their original order, generic task words removed.
// Small numbers carry meaning after these words ("type 2 diabetes", "stage 3 CKD", "grade 2").
const NUMBER_HEADS = new Set(['type', 'stage', 'grade', 'class', 'covid', 'hpv', 'factor', 'trisomy', 'cyp2d', 'cyp3a', 'il', 'apoe']);

export function keyTerms(text, { keepDomain = false, max = 8 } = {}) {
  const out = [];
  const ws = words(text);
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    const lw = w.toLowerCase();
    if (/^\d{1,3}$/.test(lw)) {
      const prev = out[out.length - 1];
      if (prev && NUMBER_HEADS.has(prev.toLowerCase()) && ws[i - 1] && ws[i - 1].toLowerCase() === prev.toLowerCase()) out[out.length - 1] = prev + ' ' + w;
      continue;
    }
    if (STOP.has(lw)) continue;
    if (!keepDomain && DOMAIN_GENERIC.has(lw)) continue;
    if (lw.length < 2) continue;
    if (!out.some(o => o.toLowerCase() === lw)) out.push(w);
  }
  return out.slice(0, max);
}

// Candidate entity phrases: bigrams first (e.g. "insulin glargine"), then single words, longest first.
export function candidatePhrases(text, { max = 10 } = {}) {
  const t = keyTerms(text, { max: 12 });
  const bi = [];
  for (let i = 0; i < t.length - 1; i++) bi.push(t[i] + ' ' + t[i + 1]);
  const uni = [...t].sort((a, b) => b.length - a.length);
  return [...bi, ...uni].slice(0, max);
}

export function detectNctId(text) {
  const m = (text || '').match(/\bNCT\d{8}\b/i);
  return m ? m[0].toUpperCase() : null;
}

export function detectPhases(text) {
  const t = (text || '').toLowerCase();
  const phases = new Set();
  const roman = { i: 1, ii: 2, iii: 3, iv: 4 };
  const re = /phase\s*(\d|iv|iii|ii|i)(?:\s*(?:\/|and|or|-|,)\s*(\d|iv|iii|ii|i))?/g;
  let m;
  while ((m = re.exec(t))) {
    for (const p of [m[1], m[2]]) {
      if (!p) continue;
      const n = roman[p] || Number(p);
      if (n >= 1 && n <= 4) phases.add('PHASE' + n);
    }
  }
  if (/\bearly phase ?1\b/.test(t)) phases.add('EARLY_PHASE1');
  return [...phases];
}

const STATUS_WORDS = [
  [/\b(recruiting|enrolling|open for enrol?ment)\b/i, 'RECRUITING'],
  [/\bnot yet recruiting\b/i, 'NOT_YET_RECRUITING'],
  [/\bactive,? not recruiting\b/i, 'ACTIVE_NOT_RECRUITING'],
  [/\bcompleted\b/i, 'COMPLETED'],
  [/\bterminated\b/i, 'TERMINATED'],
  [/\bwithdrawn\b/i, 'WITHDRAWN'],
  [/\bsuspended\b/i, 'SUSPENDED'],
];
export function detectStatuses(text) {
  const out = [];
  for (const [re, s] of STATUS_WORDS) if (re.test(text || '')) out.push(s);
  if (out.includes('NOT_YET_RECRUITING') && out.includes('RECRUITING') && !/\brecruiting\b.*\brecruiting\b/i.test(text)) {
    return out.filter(s => s !== 'RECRUITING');
  }
  return out;
}

const COUNTRIES = ['India', 'United States', 'United Kingdom', 'Germany', 'France', 'Italy', 'Spain', 'Canada', 'Australia', 'China',
  'Japan', 'Brazil', 'Mexico', 'South Africa', 'Netherlands', 'Belgium', 'Sweden', 'Switzerland', 'Denmark', 'Norway', 'Poland',
  'Korea', 'Egypt', 'Pakistan', 'Bangladesh', 'Nigeria', 'Kenya', 'Turkey', 'Israel', 'Singapore', 'Thailand', 'Vietnam', 'Indonesia',
  'Malaysia', 'Philippines', 'Argentina', 'Chile', 'Colombia', 'Peru', 'Ireland', 'Austria', 'Finland', 'Portugal', 'Greece', 'Russia',
  'Ukraine', 'Iran', 'Saudi Arabia', 'United Arab Emirates', 'New Zealand', 'Taiwan', 'Hong Kong'];
const COUNTRY_ALIASES = { 'usa': 'United States', 'u.s.': 'United States', 'us': 'United States', 'america': 'United States',
  'uk': 'United Kingdom', 'u.k.': 'United Kingdom', 'britain': 'United Kingdom', 'england': 'United Kingdom', 'uae': 'United Arab Emirates',
  'south korea': 'Korea' };

export function detectCountries(text) {
  const t = ' ' + (text || '').toLowerCase().replace(/[^a-z.\s]/g, ' ') + ' ';
  const out = new Set();
  for (const c of COUNTRIES) if (t.includes(' ' + c.toLowerCase() + ' ')) out.add(c);
  for (const [a, c] of Object.entries(COUNTRY_ALIASES)) {
    if (a === 'us') { if (/\bthe us\b|\bin us\b|\bus-based\b|\bus trials\b/i.test(text || '')) out.add(c); continue; }
    if (t.includes(' ' + a + ' ')) out.add(c);
  }
  return [...out];
}

export function clip(s, n) {
  s = (s || '').replace(/\s+/g, ' ').trim();
  return s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…';
}

export function brief(s) {
  return clip(s, 80);
}
