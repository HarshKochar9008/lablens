// GeneID: binds a gene symbol to stable identifiers across NCBI Gene, Ensembl and UniProt,
// with organism, genome assembly, location and the reviewed protein record.

import { tryJson, qs } from '../http.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';
import { words, clip } from '../text.js';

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
  'PROTEIN', 'UNIPROT', 'ENSEMBL', 'HGNC', 'OMIM', 'NCT', 'RCT', 'BMI', 'HBA1C', 'MCQ', 'MLT', 'API']);

export function detectGeneSymbols(text) {
  const out = [];
  for (const w of words(text)) {
    const u = w.toUpperCase();
    if (NOT_GENES.has(u)) continue;
    // Gene-symbol shaped: starts with a letter, 2-10 chars, has a capital letter in the original and a digit or is all caps.
    if (!/^[A-Za-z][A-Za-z0-9-]{1,9}$/.test(w)) continue;
    const looksSymbol = (/[A-Z]/.test(w) && /\d/.test(w)) || (w === u && w.length >= 3) || /^[A-Z][a-z]{1,3}\d+[a-z]?$/.test(w);
    if (looksSymbol && !out.includes(u)) out.push(w);
  }
  return out;
}

async function ncbi(symbol, taxid) {
  const s = await tryJson('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?' + qs({ db: 'gene', term: `${symbol}[sym] AND ${taxid}[taxid]`, retmode: 'json', tool: 'lablens' }));
  const id = s && s.esearchresult && s.esearchresult.idlist && s.esearchresult.idlist[0];
  if (!id) return null;
  const r = await tryJson('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?' + qs({ db: 'gene', id, retmode: 'json', tool: 'lablens' }));
  const g = r && r.result && r.result[id];
  if (!g) return null;
  const gi = (g.genomicinfo || [])[0] || {};
  return {
    gene_id: id, symbol: g.name, description: g.description, aliases: g.otheraliases || '', chromosome: g.chromosome,
    map_location: g.maplocation, summary: clip(g.summary || '', 420), organism: g.organism && g.organism.scientificname,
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
    protein: e.proteinDescription && e.proteinDescription.recommendedName && e.proteinDescription.recommendedName.fullName.value,
    length_aa: e.sequence && e.sequence.length,
    function: fn && fn.texts && fn.texts[0] ? clip(fn.texts[0].value, 320) : null,
    diseases, url: `https://www.uniprot.org/uniprotkb/${e.primaryAccession}/entry`,
  };
}

export async function answer(question) {
  const org = ORGS.find(o => o.re.test(question)) || HUMAN;
  const symbols = detectGeneSymbols(question);
  let hit = null;
  for (const sym of symbols.slice(0, 4)) {
    const [n, e, u] = await Promise.all([ncbi(sym, org.taxid), ensembl(sym, org.ensembl), uniprot(sym, org.taxid)]);
    if (n || e || u) { hit = { sym, n, e, u }; break; }
  }
  if (!hit) return generalAnswer(question, 'lablens-genes', `No gene symbol in this question matched NCBI Gene, Ensembl or UniProt for ${org.name}.`);

  const { sym, n, e, u } = hit;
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
  if (u && u.function) text += `UniProt function (curated): ${u.function} `;
  if (u && u.diseases.length) text += `UniProt-annotated disease associations: ${u.diseases.join('; ')}. `;
  text += 'Coordinates depend on the genome build; disease annotations record reported associations, not proof of causation in an individual.';

  const sources = [];
  if (n) sources.push({ title: `NCBI Gene ${n.gene_id}: ${n.symbol}`, url: n.url });
  if (e) sources.push({ title: `Ensembl ${e.id} (${e.assembly})`, url: e.url });
  if (u) sources.push({ title: `UniProtKB ${u.accession}: ${u.protein || u.entry_name}`, url: u.url });

  return finish({
    question, miner: 'lablens-genes', answer: text,
    brief: `${n ? n.symbol : sym.toUpperCase()}: NCBI ${n ? n.gene_id : '—'}, ${e ? e.id : 'no Ensembl'}, ${u ? u.accession : 'no UniProt'}`,
    sources,
    data: { query_symbol: sym, organism: org.name, taxid: org.taxid, ncbi_gene: n, ensembl: e, uniprot: u },
  });
}
