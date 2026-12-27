// GeneID: binds a gene symbol to stable identifiers across NCBI Gene, Ensembl and UniProt,
// with organism, genome assembly, location and the reviewed protein record.

import { tryJson, qs, sourceDown } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { words, keyTerms, clipSentence } from '../text.js';

const ORGS = [
  { re: /\b(mouse|mice|mus musculus)\b/i, taxid: 10090, ensembl: 'mus_musculus', name: 'Mus musculus' },
  { re: /\b(rat|rattus)\b/i, taxid: 10116, ensembl: 'rattus_norvegicus', name: 'Rattus norvegicus' },
  { re: /\b(zebrafish|danio)\b/i, taxid: 7955, ensembl: 'danio_rerio', name: 'Danio rerio' },
  { re: /\b(yeast|cerevisiae)\b/i, taxid: 559292, ensembl: 'saccharomyces_cerevisiae', name: 'Saccharomyces cerevisiae' },
  { re: /\b(fruit fly|drosophila)\b/i, taxid: 7227, ensembl: 'drosophila_melanogaster', name: 'Drosophila melanogaster' },
];
const HUMAN = { taxid: 9606, ensembl: 'homo_sapiens', name: 'Homo sapiens' };

const NOT_GENES = new Set(['DNA', 'RNA', 'MRNA', 'USA', 'FDA', 'WHO', 'NIH', 'NCBI', 'EMA', 'HIV', 'AIDS', 'COVID', 'COVID-19', 'SARS', 'GWAS', 'SNP',
  'ICD', 'LOINC', 'PCR', 'RT-PCR', 'CBC', 'ID', 'IDS', 'UK', 'EU', 'US', 'II', 'III', 'IV', 'AND', 'OR', 'THE', 'WHAT', 'GENE', 'HUMAN', 'MOUSE',
  'PROTEIN', 'UNIPROT', 'ENSEMBL', 'HGNC', 'OMIM', 'NCT', 'RCT', 'BMI', 'HBA1C', 'B12', 'B6', 'H1N1', 'H5N1', 'CO2', 'COVID19', 'OMEGA3', 'MP3', 'MRI', 'ECG', 'EKG', 'ICU', 'CEO', 'NASA', 'NATO', 'GDP', 'MCQ', 'MLT', 'API']);

// Ordinary words that sit next to "gene" ("the gene located", "cancer genes").
const NEAR_GENE = new Set(['point', 'missense', 'germline', 'somatic', 'common', 'rare', 'random', 'mouse', 'human', 'disease', 'cancer', 'tumor', 'tumour', 'rat', 'mice', 'yeast', 'fly', 'family', 'therapy', 'encode', 'encodes', 'found', 'called', 'linked', 'causes',
  'cause', 'mutate', 'map', 'maps', 'panel', 'pool', 'set', 'sets', 'editing', 'silent', 'target', 'single', 'blood', 'heart', 'brain', 'lies', 'sits', 'make', 'makes', 'work', 'works',
  'cell', 'cells', 'null', 'stop', 'gain', 'loss', 'driver', 'lethal', 'faulty', 'broken', 'bad', 'fused', 'fusion', 'viral', 'virus', 'plant', 'host', 'jump', 'drive', 'bank', 'flow', 'gun', 'dose', 'copy', 'marker']);
// Before "mutation" almost any adjective can stand, so an ordinary-looking word must be a known, often mutated gene.
const MUTATED = /^(kras|nras|hras|braf|egfr|pten|kit|met|ret|alk|apc|atm|cftr|hfe|hbb|mthfr|jak|flt|npm|gba|lep|vhl|rb|nf|dmd|fmr|htt|mlh|msh|palb|chek|tert|abl)$/i;

export function detectGeneSymbols(text) {
  const out = [];
  const ws = words(text);
  const nearGene = (w, i) => [ws[i - 1], ws[i + 1]].some(x => /^genes?$/i.test(x || '') || (MUTATED.test(w) && /^mutations?$/i.test(x || '')));
  for (const [i, w] of ws.entries()) {
    const u = w.toUpperCase();
    if (NOT_GENES.has(u)) continue;
    // Gene-symbol shaped: starts with a letter, 2-10 chars, and has a digit or is all caps.
    if (!/^[A-Za-z][A-Za-z0-9-]{1,9}$/.test(w)) continue;
    const looksSymbol = /\d/.test(w) || (w === u && w.length >= 3) || (/^[A-Za-z][a-z]{2,5}$/.test(w) && nearGene(w, i) && keyTerms(w).length > 0 && !NEAR_GENE.has(w.toLowerCase()));
    if (looksSymbol && !out.some(o => o.toUpperCase() === u)) out.push(w);
  }
  return out;
}

async function ncbi(symbol, taxid) {
  const s = await tryJson('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?' + qs({ db: 'gene', term: `${symbol}[sym] AND ${taxid}[taxid]`, retmode: 'json', tool: 'lablens' }));
  const ids = ((s && s.esearchresult && s.esearchresult.idlist) || []).slice(0, 8);
  if (!ids.length) return null;
  const r = await tryJson('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?' + qs({ db: 'gene', id: ids.join(','), retmode: 'json', tool: 'lablens' }));
  // [sym] also matches aliases, so an exact official symbol wins over NCBI's order.
  const hits = ids.map(i => r && r.result && r.result[i]).filter(Boolean);
  const g = hits.find(h => (h.name || '').toUpperCase() === symbol.toUpperCase()) || hits[0];
  if (!g) return null;
  const id = ids.find(i => r.result[i] === g);
  const gi = (g.genomicinfo || [])[0] || {};
  return {
    gene_id: id, symbol: g.name, description: g.description, aliases: g.otheraliases || '', chromosome: g.chromosome,
    map_location: g.maplocation, summary: clipSentence(g.summary || '', 420), organism: g.organism && g.organism.scientificname,
    accession: gi.chraccver, start: gi.chrstart, stop: gi.chrstop, url: `https://www.ncbi.nlm.nih.gov/gene/${id}`,
  };
}

async function ensembl(symbol, species) {
  const r = await tryJson(`https://rest.ensembl.org/lookup/symbol/${species}/${encodeURIComponent(symbol)}?` + qs({ 'content-type': 'application/json' }));
  if (!r || !r.id) return null;
  return {
    id: r.id, assembly: r.assembly_name, region: r.seq_region_name, start: r.start, end: r.end, strand: r.strand,
    biotype: r.biotype, url: `https://www.ensembl.org/id/${r.id}`,
  };
}

async function uniprot(symbol, taxid) {
  const r = await tryJson('https://rest.uniprot.org/uniprotkb/search?' + qs({
    query: `gene_exact:${symbol} AND organism_id:${taxid} AND reviewed:true`, size: 1,
    fields: 'accession,id,protein_name,length,cc_function,cc_disease',
  }));
  const e = r && r.results && r.results[0];
  if (!e) return null;
  const fn = (e.comments || []).find(c => c.commentType === 'FUNCTION');
  const diseases = (e.comments || []).filter(c => c.commentType === 'DISEASE' && c.disease).map(c => c.disease.diseaseId).slice(0, 4);
  return {
    accession: e.primaryAccession, entry_name: e.uniProtkbId,
    protein: e.proteinDescription && e.proteinDescription.recommendedName?.fullName?.value,
    length_aa: e.sequence && e.sequence.length,
    function: fn && fn.texts && fn.texts[0] ? clipSentence(fn.texts[0].value.replace(/\s*\((?:PubMed:\d+(?:,\s*)?)+\)/g, ''), 320) : null,
    diseases, url: `https://www.uniprot.org/uniprotkb/${e.primaryAccession}/entry`,
  };
}

const GENE_CUE = /\b(genes?|proteins?|chromosom\w*|ensembl|uniprot|ncbi|locus|encod\w*|mutat\w*|variants?|alleles?|express\w*|identifiers?|symbol|genom\w*|transcripts?|orthologs?|homologs?)\b/i;
const ALSO_WORDS = new Set(['CAT', 'REST', 'SET', 'WAS', 'IMPACT', 'MICE', 'CAMP', 'ICE', 'MAX', 'BAD', 'LARGE', 'TANK', 'AIR', 'PIGS', 'FAT', 'MASS', 'SHE', 'HOT', 'CAN', 'STAR', 'PAGE', 'COPE', 'POLE', 'SPRING']);

export async function answer(question) {
  const org = ORGS.find(o => o.re.test(question)) || HUMAN;
  const symbols = detectGeneSymbols(question);
  let hit = null;
  const geneQuestion = GENE_CUE.test(question);
  for (const sym of symbols.slice(0, 4)) {
    if (!geneQuestion && ALSO_WORDS.has(sym.toUpperCase())) continue;
    // NCBI first: it resolves aliases (HER2 -> ERBB2) that Ensembl does not accept.
    const n = await ncbi(sym, org.taxid);
    // Outside a gene question, a lowercase token that only matches an alias is probably not a gene.
    if (!geneQuestion && sym === sym.toLowerCase() && !/^p\d\d$/.test(sym) && !(n && n.symbol.toLowerCase() === sym)) continue;
    const official = n ? n.symbol : sym;
    const [e, u] = await Promise.all([ensembl(official, org.ensembl), uniprot(official, org.taxid)]);
    if (n || e || u) { hit = { sym, n, e, u }; break; }
  }
  if (!hit) return generalAnswer(question, 'lablens-genes', `No gene symbol in this question matched NCBI Gene, Ensembl or UniProt for ${org.name}.`, { host: 'eutils.ncbi.nlm.nih.gov', name: 'NCBI Gene' });

  const { sym, n, e, u } = hit;
  const unreachable = [[n, 'eutils.ncbi.nlm.nih.gov', 'NCBI Gene'], [e, 'rest.ensembl.org', 'Ensembl'], [u, 'rest.uniprot.org', 'UniProt']]
    .filter(([rec, host]) => !rec && sourceDown(host)).map(x => x[2]);
  const none = (name, short) => (unreachable.includes(name) ? `${short} unavailable` : `no ${short}`);
  const parts = [];
  parts.push(`${n ? n.symbol : sym.toUpperCase()} (${org.name}${n && n.description ? ', ' + n.description : ''})`);
  const ids = [];
  if (n) ids.push(`NCBI Gene ID ${n.gene_id}`);
  if (e) ids.push(`Ensembl ${e.id}`);
  if (u) ids.push(`UniProtKB ${u.accession} (${u.entry_name}, reviewed)`);
  let text = `${parts[0]} has the stable identifiers ${ids.join(', ')}. `;
  if (e) text += `On assembly ${e.assembly} it sits on chromosome ${e.region}:${e.start}-${e.end} (${e.strand === 1 ? '+' : '−'} strand, ${e.biotype}). `;
  else if (n && n.map_location) text += `Cytogenetic location ${n.map_location}. `;
  if (u && u.protein) text += `Protein: ${u.protein}${u.length_aa ? ` (${u.length_aa} aa)` : ''}. `;
  if (u && u.function) text += `UniProt function (curated): ${u.function}${/[.…]$/.test(u.function) ? '' : '.'} `;
  if (u && u.diseases.length) text += `UniProt-annotated disease associations: ${u.diseases.join('; ')}. `;
  if (unreachable.length) text += `${unreachable.join(' and ')} could not be reached just now, so ${unreachable.length > 1 ? 'their identifiers are' : 'its identifier is'} missing here. `;
  text += 'Coordinates depend on the genome build; disease annotations record reported associations, not proof of causation in an individual.';

  const sources = [];
  if (n) sources.push({ title: `NCBI Gene ${n.gene_id}: ${n.symbol}`, url: n.url });
  if (e) sources.push({ title: `Ensembl ${e.id} (${e.assembly})`, url: e.url });
  if (u) sources.push({ title: `UniProtKB ${u.accession}: ${u.protein || u.entry_name}`, url: u.url });

  return finish({
    question, miner: 'lablens-genes', answer: text,
    brief: `${n ? n.symbol : sym.toUpperCase()}: ${n ? 'NCBI ' + n.gene_id : none('NCBI Gene', 'NCBI')}, ${e ? e.id : none('Ensembl', 'Ensembl')}, ${u ? u.accession : none('UniProt', 'UniProt')}`,
    sources,
    data: { query_symbol: sym, organism: org.name, taxid: org.taxid, ncbi_gene: n, ensembl: e, uniprot: u },
    limitations: unreachable.length ? [`Not reachable at answer time: ${unreachable.join(', ')}.`] : [],
  });
}
