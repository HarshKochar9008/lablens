// Turning a natural-language question into search terms, without a model.

const STOP = new Set(`a an the and or but if then than of for to in on at by with without from into onto over under about above below
between among across after before during since until per via vs versus as is are was were be been being am do does did done
doing have has had having can could should would will shall may might must not no nor only own same so too very just also
what which who whom whose when where why how this that these those there here it its it's they them their we our you your
i me my he him his she her please tell me give show find list get explain describe summarise summarize compare comparing
check verify lookup look up search any all some each every most more less many much few several latest recent current currently
now today new yet data info information details detail answer question question: one two three use used using known based report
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

const LETTER_HEADS = new Set(['vitamin', 'hepatitis', 'influenza', 'haemophilia', 'hemophilia', 'complement', 'group', 'streptococcus', 'protein']);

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
    // Single letters carry meaning after these words ("vitamin D", "hepatitis B").
    if (/^[A-Z]$/.test(w) || /^[b-hj-z]$/.test(w)) {
      const prev = out[out.length - 1];
      if (prev && LETTER_HEADS.has(prev.toLowerCase()) && ws[i - 1] === prev) out[out.length - 1] = prev + ' ' + w;
      continue;
    }
    if (/^(\d+|i{1,3}|iv)[-/](\d+|i{1,3}|iv)$/.test(lw)) continue; // "phase 2/3", "II/III"
    if (STOP.has(lw)) continue;
    const inPhrase = /^(primary|secondary)$/.test(lw) && /^(prevention|care|hypertension|progressive|biliary|immunodeficiency)$/i.test(ws[i + 1] || '');
    if (!keepDomain && DOMAIN_GENERIC.has(lw) && !inPhrase) continue;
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
  [/\bnot yet recruiting\b/gi, 'NOT_YET_RECRUITING'],
  [/\bactive,?\s*(?:but\s*)?not recruiting\b/gi, 'ACTIVE_NOT_RECRUITING'],
  [/\b(?:recruiting|enrolling|open for enrol?ment)\b/gi, 'RECRUITING'],
  [/\bcompleted\b/gi, 'COMPLETED'],
  [/\bterminated\b/gi, 'TERMINATED'],
  [/\bwithdrawn\b/gi, 'WITHDRAWN'],
  [/\bsuspended\b/gi, 'SUSPENDED'],
];
export function detectStatuses(text) {
  const out = [];
  let rest = text || '';
  // Longer phrases come first and are removed, so "not yet recruiting" is not also read as "recruiting".
  for (const [re, s] of STATUS_WORDS) {
    const next = rest.replace(re, ' ');
    if (next !== rest) out.push(s);
    rest = next;
  }
  return out;
}

const COUNTRIES = ['India', 'United States', 'United Kingdom', 'Germany', 'France', 'Italy', 'Spain', 'Canada', 'Australia', 'China',
  'Japan', 'Brazil', 'Mexico', 'South Africa', 'Netherlands', 'Belgium', 'Sweden', 'Switzerland', 'Denmark', 'Norway', 'Poland',
  'Korea', 'Egypt', 'Pakistan', 'Bangladesh', 'Nigeria', 'Kenya', 'Turkey', 'Israel', 'Singapore', 'Thailand', 'Vietnam', 'Indonesia',
  'Malaysia', 'Philippines', 'Argentina', 'Chile', 'Colombia', 'Peru', 'Ireland', 'Austria', 'Finland', 'Portugal', 'Greece', 'Russia',
  'Ukraine', 'Iran', 'Saudi Arabia', 'United Arab Emirates', 'New Zealand', 'Taiwan', 'Hong Kong', 'Uganda', 'Tanzania', 'Ghana', 'Ethiopia',
  'Nepal', 'Sri Lanka', 'Lebanon', 'Qatar', 'Kuwait', 'Tunisia', 'Morocco', 'Puerto Rico', 'Czechia', 'Hungary', 'Romania', 'Bulgaria',
  'Croatia', 'Serbia', 'Slovakia', 'Slovenia', 'Zambia', 'Malawi', 'Mozambique', 'Rwanda', 'Zimbabwe', 'Lithuania', 'Latvia', 'Estonia', 'Iraq'];
const COUNTRY_ALIASES = { 'usa': 'United States', 'united states of america': 'United States', 'america': 'United States',
  'uk': 'United Kingdom', 'great britain': 'United Kingdom', 'britain': 'United Kingdom', 'england': 'United Kingdom', 'scotland': 'United Kingdom',
  'wales': 'United Kingdom', 'uae': 'United Arab Emirates', 'south korea': 'Korea', 'republic of korea': 'Korea', 'czech republic': 'Czechia', 'turkiye': 'Turkey' };

// Names that contain a country's name but are not that country.
const NOT_THE_COUNTRY = [
  [/\bnew south wales\b/gi, 'Australia'], [/\bnew mexico\b/gi, 'United States'], [/\bnorthern ireland\b/gi, 'United Kingdom'],
  [/\b(latin|south|north|central) america\b/gi, ' '], [/\bnew england\b/gi, ' '], [/\bbrazil nuts?\b/gi, ' '],
  [/\bturkey (?=allerg|meat|egg|breast|sandwich|products?|recall|burger|sausage)/gi, ' '],
];

export function detectCountries(text) {
  let plain = (text || '').normalize('NFD').replace(/\p{M}/gu, '');
  for (const [re, to] of NOT_THE_COUNTRY) plain = plain.replace(re, to);
  plain = plain
    .replace(/\bu\.\s?s\.\s?a\b/gi, 'USA').replace(/\bu\.\s?s\b/gi, 'US').replace(/\bu\.\s?k\b/gi, 'UK').replace(/\bu\.\s?a\.\s?e\b/gi, 'UAE');
  const t = ' ' + plain.toLowerCase().replace(/[^a-z]+/g, ' ') + ' ';
  const out = new Set();
  for (const c of COUNTRIES) if (t.includes(' ' + c.toLowerCase() + ' ')) out.add(c);
  for (const [a, c] of Object.entries(COUNTRY_ALIASES)) if (t.includes(' ' + a + ' ')) out.add(c);
  // "us" is also a pronoun: accept it in capitals or in "the us" / "in us".
  if (/\bUS\b/.test(plain) || /\b(the|in) us\b/i.test(plain)) out.add('United States');
  return [...out];
}

// Words that name one of the detected countries, so they are not searched for as terms too.
const EXTRA_WORDS = { 'United States': ['us', 'u.s', 'u.s.a', 'new', 'mexico'], 'United Kingdom': ['u.k', 'northern', 'ireland'], 'United Arab Emirates': ['u.a.e'], Australia: ['new', 'south', 'wales'] };
export function isCountryWord(w, countries) {
  const lw = w.toLowerCase();
  return countries.some(c => c.toLowerCase().split(' ').includes(lw) || (EXTRA_WORDS[c] || []).includes(lw) ||
    Object.entries(COUNTRY_ALIASES).some(([a, to]) => to === c && a.split(' ').includes(lw)));
}

export function clip(s, n) {
  s = (s || '').replace(/\s+/g, ' ').trim();
  return s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…';
}

// Like clip, but ends after the last complete sentence that fits. Text with no usable sentence
// end is clipped with an ellipsis, so an excerpt never looks complete when it is not.
export function clipSentence(s, n) {
  s = (s || '').replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  const ends = [...s.slice(0, n + 1).matchAll(/(?<!\b(?:e\.g|i\.e|vs|etc|Dr|No|St|al|approx|Fig|U\.S))[.!?]["”')\]]*(?=\s+["“(\[]?[A-Z0-9•])/g)];
  const last = ends[ends.length - 1];
  const end = last ? last.index + last[0].length : 0;
  return end >= n * 0.3 ? s.slice(0, end) : clip(s, n);
}

export function brief(s) {
  return clip(s, 80);
}
