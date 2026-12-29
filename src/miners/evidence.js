// EvidenceHound: literature search over Europe PMC (PubMed + PMC + preprints). Ranks by title match
// and citations, quotes each paper's own result from its abstract, flags retractions, and falls back
// to Crossref when Europe PMC has nothing. Serves ACADEMIC_SEARCH.

import { tryJson, qs, sourceDown } from '../http.js';
import { finish } from '../compose.js';
import { crossref } from '../fallback.js';
import { keyTerms, clip } from '../text.js';

const EPMC = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const MAX_ANSWER = 1800; // finish() cuts longer answers, which would drop the closing caution

const DESIGNS = [
  ['trials', /\brcts?\b|randomi[sz]ed|controlled trial|clinical trial/i, '(PUB_TYPE:"Randomized Controlled Trial" OR PUB_TYPE:"Clinical Trial")'],
  ['systematic reviews/meta-analyses', /systematic review|meta-?analys/i, '(PUB_TYPE:"Systematic Review" OR PUB_TYPE:"Meta-Analysis" OR TITLE:"systematic review" OR TITLE:"meta-analysis")'],
  ['guidelines', /guideline|recommendation|consensus/i, '(PUB_TYPE:"Guideline" OR PUB_TYPE:"Practice Guideline" OR TITLE:guideline)'],
];
function designFilter(question) {
  // "a meta-analysis of randomised trials" asks for the reviews, not for the trials too.
  const q = question.replace(/((?:reviews?|analys[ei]s) of )[^,;.]*?\b(?:trials?|rcts?)\b/gi, '$1');
  const hits = DESIGNS.filter(([, re]) => re.test(q));
  return { label: hits.map(h => h[0]).join(' and '), filter: hits.length > 1 ? `(${hits.map(h => h[2]).join(' OR ')})` : hits.map(h => h[2]).join('') };
}

const NUMBER_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
function yearFilter(question) {
  const now = new Date().getUTCFullYear();
  const range = question.match(/\b((?:19|20)\d{2})\s*(?:to|and|until|-|–)\s*((?:19|20)\d{2})\b/i);
  if (range) return `PUB_YEAR:[${range.slice(1).sort().join(' TO ')}]`;
  const since = question.match(/\b(?:since|after|from)\s+((?:19|20)\d{2})\b/i);
  if (since) return `PUB_YEAR:[${since[1]} TO 3000]`;
  const only = question.match(/\b(?:published|papers?|studies|articles?|trials?)\s+in\s+((?:19|20)\d{2})\b/i);
  if (only) return `PUB_YEAR:[${only[1]} TO ${only[1]}]`;
  const last = question.match(/\b(?:last|past)\s+(?:(\d{1,2}|few|[a-z]+)\s+)?(years?|decade)\b/i);
  if (last) {
    const n = /decade/i.test(last[2]) ? 10 : Number(last[1]) || NUMBER_WORDS.indexOf((last[1] || 'one').toLowerCase());
    return `PUB_YEAR:[${now - (n > 0 ? n : 5)} TO ${now}]`;
  }
  return /\b(recent|latest|new)\b/i.test(question) ? `PUB_YEAR:[${now - 5} TO ${now}]` : '';
}

// Words about the request or the direction of an effect, not about the topic.
const FILLER = /^(say|says|said|shows?|shown|works?|worked|links?|linked|published|peer-reviewed|academic|scholarly|cited|last|past|years?|decade|known|role|limitations?|findings?|results?|prevent(s|ing)?|treat(s|ing)?|reduc(e|es|ing)|improv(e|es|ing)|affect(s|ing)?|causes?|helps?)$/i;
const DESIGN_WORD = /^(guidelines?|recommendations?|consensus|meta-?analys\w+|rcts?)$/i;

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', amp: '&' };
function plain(s) {
  return (s || '')
    .replace(/&(lt|gt|quot|apos|nbsp);/g, (_, e) => ENTITIES[e]).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).replace(/&amp;/g, '&')
    // "10<sup>9</sup>" must not turn into "109"; numbers raised after a word are reference marks.
    .replace(/(?<=[a-z]{4})<sup>[\d, –-]{1,20}<\/sup>/gi, '').replace(/<sup>/gi, '^')
    .replace(/<\/?[a-z][\w:-]*(?:\s+[\w:-]+="[^"]*")*\s*\/?>/gi, '').replace(/\s+/g, ' ').trim();
}

const sentences = s => s.split(/(?<=(?<!\b(?:vs|e\.g|i\.e|al|approx|Fig|No|St))[.!?]["”)\]]?)\s+(?=["“([]?[A-Z])/).map(x => x.trim()).filter(Boolean);
const HEADING = /<h4>([^<]{1,80})<\/h4>|(?:^|(?<=[.\s]))(Background|Objectives?|Aims?|Methods?|Results?|Findings|Conclusions?|Interpretation) ?: /gi;
const EFFECT = /\bCI\b|confidence interval|\bP\s*[<=≤]|(?:hazard|odds|risk|rate) ratio|relative risk|mean difference/i;
const CUE = /\b(?:in conclusion|we conclude|(?:our|these|the) (?:findings|results|experiments|data)|we (?:found|show|demonstrate)|this (?:study|review|meta-analysis|work|trial) (?:shows?|suggests?|found|demonstrates?|provides?))\b/i;
const BOILERPLATE = /funded|regist(?:ered|ration|ry)|clinicaltrials\.gov|prospero|copyright|©|\bavailable (?:online|at|from|on)\b|website|www\.|https?:|download|we (?:will )?discuss/i;
const LIMIT = /\b(?:a|the|main|key|major|important|several|some|study|our) limitations?\b|limitations? (?:include|is|are|was|were)\b|(?:evidence|findings|results|studies) (?:is|are|was|were) limited|(?:substantial|considerable|high|significant|moderate) heterogeneity|low[- ]certainty|certainty (?:of (?:the )?evidence )?(?:was|is) (?:very )?low|low[- ]quality|small sample|(?:further|more|larger) (?:[\w-]+ )?(?:research|trials|studies)|inconclusive|insufficient evidence/i;
const PEOPLE = '(?:(?!(?:in|of|with|and|or|for|to|from|among|were|was|by|at)\\b)[a-z-]+ ){0,3}?(?:adults|patients|participants|people|individuals|women|men|children|adolescents|infants|subjects)';
// "4719 and 4645 participants" gives one arm of two, so a number after "N and" is not a total.
const NUMBER = '(?<!\\d (?:and|or|vs\\.?) )(?<![\\d,])(\\d[\\d,]{0,11})';
const COUNTS = [
  `(?:randomi[sz]ed|randomly (?:assigned|allocated)) (?:a total of )?${NUMBER} (${PEOPLE})\\b`,
  `${NUMBER} (${PEOPLE})\\b(?:(?!\\d ${PEOPLE}).){0,160}? (?:(?:were|was) (?:then |subsequently )?(?:randomi[sz]ed|randomly)|underwent randomi[sz]ation)`,
  `(?:enrolled|included|recruited|involving|comprising|total of) (?:a total of )?${NUMBER} (${PEOPLE})\\b`,
  `${NUMBER} (${PEOPLE}) (?:were|was) (?:enrolled|included|recruited)`,
].map(x => new RegExp(x, 'i'));
const STUDY_COUNT = /(?:included|includes|including|identified|pooled|comprising|involving|total of) (?:a total of )?(\d[\d,]{0,11}) ((?:[\w-]+ ){0,3}?(?:trials|RCTs|studies))\b|(?<![\d,])(\d[\d,]{0,11}) ((?:[\w-]+ ){0,3}?(?:trials|RCTs|studies)) (?:were|was|met) (?:included|eligible|the inclusion|inclusion)/i;

// Everything here is copied from the abstract, never worded by us.
function readAbstract(html) {
  // Collapsed and capped first: a long run of spaces makes the patterns below very slow.
  const parts = (html || '').slice(0, 12000).replace(/\s+/g, ' ').replace(HEADING, (_, a, b) => `\n#${a || b}\n`).split('\n#');
  const section = re => parts.slice(1).filter(x => re.test(x.split('\n')[0])).flatMap(x => sentences(plain(x.slice(x.indexOf('\n')))));
  const text = plain(parts.map((x, i) => (i ? x.slice(x.indexOf('\n')) : x)).join(' '));
  if (!text) return { finding: null, limitation: null, sample_size: null };
  const all = sentences(text).filter(x => !BOILERPLATE.test(x));
  const results = section(/result|finding/i).filter(x => !BOILERPLATE.test(x));
  const conclusions = section(/conclusion|interpretation/i).filter(x => !BOILERPLATE.test(x));
  const candidates = [results.find(x => EFFECT.test(x)), conclusions[0], all.find(x => CUE.test(x)), all[all.length - 1]].filter(Boolean);
  // A shorter complete sentence is better than a long one cut in the middle.
  const finding = candidates.find(x => x.length <= 320) || (candidates[0] ? clip(candidates[0], 320) : null);
  const limitation = (results.length || conclusions.length ? [...conclusions, ...results] : all).find(x => LIMIT.test(x) && x !== finding && x.length <= 240) || null;
  const count = re => { const m = text.match(re); return m && `${m[1] || m[3]} ${m[2] || m[4]}`; };
  const people = COUNTS.reduce((hit, re) => hit || count(re), null);
  return { finding, limitation, sample_size: [count(STUDY_COUNT), people].filter(Boolean).join(', ') || null };
}

const STUDY_TYPES = [[/meta-?analysis/i, 'meta-analysis'], [/systematic.review/i, 'systematic review'], [/randomi[sz]ed.controlled.trial/i, 'randomised trial'],
  [/clinical.trial/i, 'clinical trial'], [/guideline/i, 'guideline'], [/observational/i, 'observational study'], [/\breview/i, 'review']];
function studyType(types, title) {
  const found = STUDY_TYPES.find(([re]) => types.some(t => re.test(t))) || STUDY_TYPES.slice(0, 2).find(([re]) => re.test(title));
  return [found && found[1], types.some(t => /preprint/i.test(t)) && 'preprint, not peer reviewed'].filter(Boolean).join(', ') || null;
}

const NOTICE = /^(?:(?:author|publisher)(?:'s)? )?(?:correction|erratum|corrigendum|retraction(?: note)?)\b\s*(?::|to\b|$)/i;
async function epmc(query, sort) {
  const r = await tryJson(EPMC + '?' + qs({ query, format: 'json', pageSize: 15, resultType: 'core', sort }), { timeoutMs: 15000 });
  const list = (r && r.resultList && r.resultList.result) || [];
  return {
    total: (r && r.hitCount) || 0,
    papers: list.map(x => {
      const types = ((x.pubTypeList && x.pubTypeList.pubType) || []).map(String);
      const title = plain(x.title).replace(/\.$/, '');
      return {
        title, year: x.pubYear, journal: plain((x.journalInfo && x.journalInfo.journal && x.journalInfo.journal.title) || x.journalTitle),
        authors: clip(x.authorString || '', 80), pmid: x.pmid || null, pmcid: x.pmcid || null, doi: x.doi || null,
        pub_types: types, study_type: studyType(types, title), retracted: types.some(t => /retracted/i.test(t)) || /^retracted/i.test(title),
        open_access: x.isOpenAccess === 'Y', cited_by: x.citedByCount || 0, abstract: x.abstractText,
        url: x.doi ? 'https://doi.org/' + x.doi : (x.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${x.pmid}/` : `https://europepmc.org/article/${x.source}/${x.id}`),
      };
    }).filter(p => !NOTICE.test(p.title) && !p.pub_types.some(t => /erratum|retraction (?:of publication|notice)/i.test(t))),
  };
}

// Europe PMC's own order favours new papers, so the best-known study can be missing from it.
async function search(query, terms) {
  const [recent, cited] = await Promise.all([epmc(query), epmc(query, 'CITED desc')]);
  // Keyed by title: joint guidelines appear in several journals under different DOIs. A retracted paper
  // keeps its own key, so a letter with the same title cannot hide the warning.
  const unique = [...new Map([...recent.papers, ...cited.papers].map(p => [p.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + (p.retracted ? '|retracted' : ''), p])).values()];
  const now = new Date().getUTCFullYear();
  const score = p => {
    const title = p.title.toLowerCase();
    // Matching on the start of the word lets "supplementation" find "supplemental".
    const inTitle = terms.filter(t => title.includes(t.toLowerCase().slice(0, Math.max(4, Math.min(7, t.length - 2))))).length / terms.length;
    return 3 * inTitle + Math.log10(1 + p.cited_by / Math.max(1, now - p.year + 1));
  };
  return { total: Math.max(recent.total, cited.total), papers: unique.map(p => [score(p), p]).sort((a, b) => b[0] - a[0]).map(x => x[1]) };
}

export async function answer(question) {
  const { label: designName, filter: design } = designFilter(question);
  const years = yearFilter(question);
  const terms = keyTerms(question, { max: 20 }).filter(w => !FILLER.test(w) && !(years && /^(19|20)\d\d$/.test(w)) && !(design && DESIGN_WORD.test(w))).slice(0, 7);
  let res = { total: 0, papers: [] }; let used = [];
  for (let n = terms.length; n >= 1; n--) {
    used = terms.slice(0, n);
    // Titles and abstracts first: a full-text match often only mentions the words in passing.
    const inAbstract = '(' + used.map(t => `TITLE_ABS:"${t}"`).join(' AND ') + ')';
    res = await search([inAbstract, design, years].filter(Boolean).join(' AND '), used);
    if (!res.papers.length) res = await search(['(' + used.map(t => (t.includes(' ') ? `"${t}"` : t)).join(' ') + ')', design, years].filter(Boolean).join(' AND '), used);
    if (res.papers.length || sourceDown('www.ebi.ac.uk')) break;
  }
  let source = 'Europe PMC';
  let relaxed = false;
  if (!res.papers.length && (design || years)) {
    relaxed = true;
    used = terms.slice(0, 3);
    if (used.length) res = await search(used.join(' '), used);
  }
  if (!res.papers.length) {
    const cr = await crossref(terms.join(' ') || question, 6);
    res = { total: cr.total, papers: cr.papers.map(p => ({ ...p, title: plain(p.title), pub_types: [], retracted: /^retract/i.test(p.title) })) };
    source = 'Crossref';
  }
  if (!res.papers.length) {
    return finish({
      question, miner: 'lablens-evidence', coverage: 'none',
      answer: sourceDown('www.ebi.ac.uk') ? 'Europe PMC could not be reached just now and Crossref returned nothing, so this is not a statement that no publications exist. Try again shortly.' : 'Neither Europe PMC nor Crossref returned publications for this query. Try naming the intervention, population or outcome explicitly.',
      brief: 'No indexed publications found', sources: [],
      extra: { paper_titles: [], dois: [], total_matches: 0 },
    });
  }

  const top = res.papers.slice(0, 6).map(({ abstract, ...p }) => ({ ...p, ...readAbstract(abstract) }));
  const papers = [...top.filter(p => !p.retracted), ...top.filter(p => p.retracted)];
  const retracted = papers.filter(p => p.retracted);
  const filtered = !relaxed && source === 'Europe PMC';
  const designLabel = (filtered && designName) || 'publications';
  const ref = p => [p.journal && clip(p.journal, 40), p.year || 'n.d.', p.study_type, p.sample_size, p.pmid && 'PMID ' + p.pmid, p.doi && 'doi:' + p.doi].filter(Boolean).join(', ');
  const detailed = (p, n) => `[${n}] "${clip(p.title, 150)}" (${ref(p)}): ${p.finding ? `“${p.finding}”` : 'no abstract is available.'}${p.limitation ? ` Caveat in the abstract: “${p.limitation}”` : ''}`;
  const short = (p, n) => `[${n}] "${clip(p.title, 110)}" (${p.year || 'n.d.'}${p.doi ? ', doi:' + p.doi : ''})`;

  const intro = `${source} lists ${res.total.toLocaleString('en-US')} ${designLabel} matching "${used.join(' ') || clip(question, 80)}"${years && filtered ? ' in the requested period' : ''}. The most relevant${papers.some(p => p.finding) ? ', with key sentences quoted from their abstracts' : ''}: `;
  const end = (retracted.length ? `Warning: ${retracted.map(p => `"${clip(p.title, 90)}" (${p.year || 'n.d.'})`).join(' and ')} ${retracted.length > 1 ? 'are' : 'is'} flagged as retracted. ` : 'None of the listed records is flagged as retracted. ') +
    'Papers are ranked by title match and citations, not by study quality; check the full papers before relying on them.';
  let text = intro; let also = '';
  for (const [i, p] of papers.entries()) {
    if (p.retracted) continue;
    const full = detailed(p, i + 1) + ' ';
    const brief = (also ? '; ' : 'Also: ') + short(p, i + 1);
    const left = MAX_ANSWER - text.length - also.length - end.length - 2;
    if (!also && i < 4 && full.length <= left) text += full;
    else if (brief.length <= left) also += brief;
  }
  text += (also && also + '. ') + end;

  return finish({
    question, miner: 'lablens-evidence', answer: text,
    brief: `${res.total} ${designLabel} found; top: ${clip(papers[0].title, 50)}`,
    sources: papers.map(p => ({ title: `${p.title} (${p.year || 'n.d.'})`, url: p.url })),
    data: { source, query: used.join(' '), design_filter: design || null, year_filter: years || null, total_matches: res.total, papers },
    extra: { paper_titles: papers.map(p => p.title), dois: papers.map(p => p.doi).filter(Boolean), total_matches: res.total },
  });
}
