// EvidenceHound: clinical literature search over Europe PMC (PubMed + PMC + preprints) that
// ranks trials, systematic reviews and guidelines first, flags retractions, and falls back to
// Crossref for non-biomedical academic queries. Serves ACADEMIC_SEARCH.

import { tryJson, qs, sourceDown } from '../http.js';
import { finish } from '../compose.js';
import { crossref } from '../fallback.js';
import { keyTerms, clip } from '../text.js';

const EPMC = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';

function designFilter(question) {
  const q = question.toLowerCase();
  if (/systematic review|meta-?analys/.test(q)) return '(PUB_TYPE:"Systematic Review" OR PUB_TYPE:"Meta-Analysis" OR TITLE:"systematic review" OR TITLE:"meta-analysis")';
  if (/\brct|randomi[sz]ed|controlled trial|clinical trial/.test(q)) return '(PUB_TYPE:"Randomized Controlled Trial" OR PUB_TYPE:"Clinical Trial")';
  if (/guideline|recommendation|consensus/.test(q)) return '(PUB_TYPE:"Guideline" OR PUB_TYPE:"Practice Guideline" OR TITLE:guideline)';
  return '';
}

function yearFilter(question) {
  const since = question.match(/\b(?:since|after|from)\s+(19|20)(\d{2})\b/i);
  if (since) return `PUB_YEAR:[${since[1]}${since[2]} TO 3000]`;
  if (/\b(recent|latest|last (few|five|5) years|new)\b/i.test(question)) {
    const y = new Date().getUTCFullYear();
    return `PUB_YEAR:[${y - 5} TO ${y}]`;
  }
  return '';
}

async function epmc(query, pageSize = 8) {
  const url = EPMC + '?' + qs({ query, format: 'json', pageSize, resultType: 'core' });
  const r = await tryJson(url, { timeoutMs: 15000 });
  const list = (r && r.resultList && r.resultList.result) || [];
  return {
    total: (r && r.hitCount) || 0,
    papers: list.map(x => {
      const types = ((x.pubTypeList && x.pubTypeList.pubType) || []).map(String);
      return {
        title: (x.title || '').replace(/\.$/, ''), year: x.pubYear, journal: (x.journalInfo && x.journalInfo.journal && x.journalInfo.journal.title) || x.journalTitle || '',
        authors: clip(x.authorString || '', 80), pmid: x.pmid || null, pmcid: x.pmcid || null, doi: x.doi || null,
        pub_types: types, retracted: types.some(t => /retract/i.test(t)) || /^retracted/i.test(x.title || ''),
        open_access: x.isOpenAccess === 'Y', cited_by: x.citedByCount || 0,
        url: x.doi ? 'https://doi.org/' + x.doi : (x.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${x.pmid}/` : `https://europepmc.org/article/${x.source}/${x.id}`),
      };
    }),
  };
}

export async function answer(question) {
  const design = designFilter(question);
  const years = yearFilter(question);
  const terms = keyTerms(question, { max: 7 }).filter(w => !(years && /^(19|20)\d\d$/.test(w)) && !(design && /^(guidelines?|recommendations?|consensus|meta-?analys\w+|rcts?)$/i.test(w)));
  let res = { total: 0, papers: [] }; let used = [];
  for (let n = terms.length; n >= 1; n--) {
    used = terms.slice(0, n);
    // Titles and abstracts first: a full-text match often only mentions the words in passing.
    const inAbstract = '(' + used.map(t => `TITLE_ABS:"${t}"`).join(' AND ') + ')';
    res = await epmc([inAbstract, design, years].filter(Boolean).join(' AND '));
    if (!res.papers.length) res = await epmc(['(' + used.map(t => (t.includes(' ') ? `"${t}"` : t)).join(' ') + ')', design, years].filter(Boolean).join(' AND '));
    if (res.papers.length || sourceDown('www.ebi.ac.uk')) break;
  }
  let source = 'Europe PMC';
  let relaxed = false;
  if (!res.papers.length && (design || years)) {
    relaxed = true;
    res = await epmc(terms.slice(0, 3).join(' '));
    used = terms.slice(0, 3);
  }
  if (!res.papers.length) {
    const cr = await crossref(terms.join(' ') || question, 6);
    res = { total: cr.total, papers: cr.papers.map(p => ({ ...p, pub_types: [], retracted: /^retract/i.test(p.title) })) };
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

  const papers = res.papers.slice(0, 6);
  const retracted = papers.filter(p => p.retracted);
  const designLabel = design && !relaxed && source === 'Europe PMC' ? (design.includes('Systematic') ? 'systematic reviews/meta-analyses' : design.includes('Guideline') ? 'guidelines' : 'trials') : 'publications';
  const text = `${source} indexes ${res.total.toLocaleString('en-US')} ${designLabel} matching "${used.join(' ')}"${years && !relaxed && source === 'Europe PMC' ? ' in the requested period' : ''}. ` +
    `Most relevant: ` + papers.slice(0, 4).map((p, i) => `[${i + 1}] "${clip(p.title, 110)}" (${p.journal ? clip(p.journal, 40) + ', ' : ''}${p.year || 'n.d.'}${p.pmid ? ', PMID ' + p.pmid : ''}${p.doi ? ', doi:' + p.doi : ''})`).join('; ') + '. ' +
    (retracted.length ? `Warning: ${retracted.length} of these is flagged as retracted. ` : 'None of the listed records is flagged as retracted. ') +
    'Relevance ranking is not a quality appraisal; check design, population and risk of bias before relying on a result.';

  return finish({
    question, miner: 'lablens-evidence', answer: text,
    brief: `${res.total} ${designLabel} found; top: ${clip(papers[0].title, 50)}`,
    sources: papers.map(p => ({ title: `${p.title} (${p.year || 'n.d.'})`, url: p.url })),
    data: { source, query: used.join(' '), design_filter: design || null, year_filter: years || null, total_matches: res.total, papers },
    extra: { paper_titles: papers.map(p => p.title), dois: papers.map(p => p.doi).filter(Boolean), total_matches: res.total },
  });
}
