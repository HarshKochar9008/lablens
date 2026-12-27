// General research fallback. Every miner calls this when its specialist source has nothing,
// so an out-of-domain question still gets a sourced, honest answer instead of an error
// (validation counts errors as unanswered).

import { tryJson, qs, sourceDown } from './http.js';
import { keyTerms, clip, clipSentence } from './text.js';
import { finish } from './compose.js';

export async function wikipedia(question, limit = 2) {
  const terms = keyTerms(question, { keepDomain: true, max: 7 }).join(' ');
  if (!terms) return [];
  const s = await tryJson('https://en.wikipedia.org/w/rest.php/v1/search/page?' + qs({ q: terms, limit }));
  const pages = (s && s.pages) || [];
  const out = [];
  const top = pages.slice(0, limit);
  const summaries = await Promise.all(top.map(p => tryJson('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(p.key))));
  for (const [i, p] of top.entries()) {
    const sum = summaries[i];
    if (sum && sum.extract) {
      out.push({
        title: sum.title,
        extract: clipSentence(sum.extract, 600),
        url: (sum.content_urls && sum.content_urls.desktop && sum.content_urls.desktop.page) || ('https://en.wikipedia.org/wiki/' + encodeURIComponent(p.key)),
      });
    }
  }
  return out;
}

export async function europePmc(query, { pageSize = 5, filter = '' } = {}) {
  const q = (query + (filter ? ' AND ' + filter : '')).trim();
  const r = await tryJson('https://www.ebi.ac.uk/europepmc/webservices/rest/search?' + qs({
    query: q, format: 'json', pageSize, resultType: 'lite',
  }));
  const list = (r && r.resultList && r.resultList.result) || [];
  return {
    total: (r && r.hitCount) || 0,
    papers: list.map(x => ({
      title: (x.title || '').replace(/\.$/, ''),
      year: x.pubYear,
      journal: x.journalTitle,
      authors: x.authorString,
      pmid: x.pmid || null,
      pmcid: x.pmcid || null,
      doi: x.doi || null,
      pub_types: x.pubType || '',
      cited_by: x.citedByCount || 0,
      url: x.doi ? 'https://doi.org/' + x.doi : (x.pmid ? 'https://pubmed.ncbi.nlm.nih.gov/' + x.pmid + '/' : 'https://europepmc.org/article/' + x.source + '/' + x.id),
    })),
  };
}

export async function crossref(query, rows = 5) {
  const r = await tryJson('https://api.crossref.org/works?' + qs({ query, rows, select: 'DOI,title,container-title,published,type,is-referenced-by-count' }));
  const items = (r && r.message && r.message.items) || [];
  return {
    total: (r && r.message && r.message['total-results']) || 0,
    papers: items.map(i => ({
      title: (i.title && i.title[0]) || '(untitled)',
      year: i.published && i.published['date-parts'] && i.published['date-parts'][0] && i.published['date-parts'][0][0],
      journal: (i['container-title'] && i['container-title'][0]) || '',
      doi: i.DOI,
      cited_by: i['is-referenced-by-count'] || 0,
      url: 'https://doi.org/' + i.DOI,
    })),
  };
}

/**
 * @param {string} question
 * @param {string} miner
 * @param {string} [note]  why the specialist source was not used
 * @param {{host:string,name:string}} [source]  the specialist source; if its last call failed, the note says so instead
 */
export async function generalAnswer(question, miner, note, source) {
  if (source && sourceDown(source.host)) note = `${source.name} could not be reached just now, so this is not a statement about what it holds`;
  const [wiki, pmc] = await Promise.all([
    wikipedia(question, 2),
    europePmc(keyTerms(question, { keepDomain: true, max: 6 }).join(' '), { pageSize: 3 }),
  ]);
  const sources = [
    ...wiki.map(w => ({ title: 'Wikipedia: ' + w.title, url: w.url })),
    ...pmc.papers.slice(0, 3).map(p => ({ title: `${p.title} (${p.journal || 'journal'} ${p.year || ''})`.trim(), url: p.url })),
  ];
  let answer;
  if (wiki.length) {
    answer = `${wiki[0].extract}`;
    if (wiki[1]) answer += ` Related: ${clipSentence(wiki[1].extract, 260)}`;
    if (pmc.papers.length) answer += ` Europe PMC lists ${pmc.total.toLocaleString('en-US')} indexed publications on this topic; the most relevant is "${clip(pmc.papers[0].title, 140)}" (${pmc.papers[0].year || 'n.d.'}).`;
  } else if (pmc.papers.length) {
    answer = `Europe PMC lists ${pmc.total.toLocaleString('en-US')} publications matching this question. The most relevant include: ` +
      pmc.papers.slice(0, 3).map((p, i) => `[${i + 1}] "${clip(p.title, 130)}" (${p.journal || 'journal'}, ${p.year || 'n.d.'})`).join('; ') + '.';
  } else {
    answer = 'No public source consulted by this miner returned material for this question, so no factual answer is given. Rephrase with a specific named entity (a drug, gene, test, condition or trial ID).';
  }
  if (note) answer = answer + ` (Note: ${note.replace(/\.$/, '')}; this answer comes from general reference sources.)`;
  return finish({
    question, miner, answer, sources, coverage: sources.length ? 'fallback' : 'none',
    data: { general_sources: { wikipedia: wiki.map(w => ({ title: w.title, extract: w.extract })), europe_pmc_top: pmc.papers.slice(0, 3).map(p => ({ title: p.title, year: p.year, journal: p.journal })) } },
    brief: wiki.length ? wiki[0].extract : (pmc.papers[0] ? pmc.papers[0].title : 'No matching public source found'),
    limitations: ['Answered by the general fallback (Wikipedia, Europe PMC), not this miner\'s specialist source.'],
  });
}
