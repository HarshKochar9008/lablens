// Offline fixtures shaped like the real upstream responses (shapes captured from live calls on
// 2026-12-18). A tiny router turns a request URL into a fixture so every miner can be tested
// without network access.

const study = (id, status = 'RECRUITING', phases = ['PHASE3'], country = 'India') => ({
  protocolSection: {
    identificationModule: { nctId: id, briefTitle: `A Study of Drug A in Adults With Type 2 Diabetes (${id})` },
    statusModule: { overallStatus: status, startDateStruct: { date: '2024-03' }, primaryCompletionDateStruct: { date: '2027-06' }, lastUpdatePostDateStruct: { date: '2026-11-02' } },
    designModule: { studyType: 'INTERVENTIONAL', phases, enrollmentInfo: { count: 1500 } },
    conditionsModule: { conditions: ['Type 2 Diabetes'] },
    sponsorCollaboratorsModule: { leadSponsor: { name: 'Example Pharma' } },
    contactsLocationsModule: { locations: [{ country }, { country }, { country: 'Germany' }] },
    armsInterventionsModule: { interventions: [{ name: 'Drug A' }, { name: 'Placebo' }] },
    outcomesModule: { primaryOutcomes: [{ measure: 'Change from baseline in HbA1c at week 52' }] },
  },
});

const label = {
  version: '21', effective_time: '20261210', set_id: 'set-123', id: 'label-abc',
  openfda: { product_type: ['HUMAN PRESCRIPTION DRUG'], generic_name: ['METFORMIN HYDROCHLORIDE'], brand_name: ['Metformin'], manufacturer_name: ['Acme Labs'], route: ['ORAL'] },
  boxed_warning: ['WARNING: LACTIC ACIDOSIS Postmarketing cases of metformin-associated lactic acidosis have resulted in death.'],
  indications_and_usage: ['1 INDICATIONS AND USAGE Metformin hydrochloride tablets are indicated as an adjunct to diet and exercise to improve glycemic control in adults and pediatric patients 10 years of age and older with type 2 diabetes mellitus.'],
  contraindications: ['4 CONTRAINDICATIONS Metformin hydrochloride tablets are contraindicated in patients with: • Severe renal impairment (eGFR below 30 mL/min/1.73 m2) • Hypersensitivity to metformin • Acute or chronic metabolic acidosis'],
};

export function route(url) {
  const u = new URL(url);
  const p = u.searchParams;
  const h = u.host;

  if (h === 'clinicaltrials.gov') {
    if (/\/studies\/NCT\d{8}$/.test(u.pathname)) return study(u.pathname.split('/').pop(), 'COMPLETED', ['PHASE2', 'PHASE3']);
    const term = (p.get('query.term') || '').toLowerCase();
    if (term.includes('diabetes')) return { totalCount: 24, studies: [study('NCT05000001'), study('NCT05000002'), study('NCT05000003', 'RECRUITING', ['PHASE2', 'PHASE3'])] };
    return { totalCount: 0, studies: [] };
  }

  if (h === 'rxnav.nlm.nih.gov') {
    const path = u.pathname;
    if (path.endsWith('/rxcui.json')) {
      const n = (p.get('name') || '').toLowerCase();
      const map = { metformin: '6809', glucophage: '151827', atorvastatin: '83367' };
      return { idGroup: map[n] ? { name: n, rxnormId: [map[n]] } : { name: n } };
    }
    if (path.endsWith('/spellingsuggestions.json')) {
      const n = (p.get('name') || '').toLowerCase();
      return { suggestionGroup: { name: n, suggestionList: n === 'metfromin' ? { suggestion: ['merbromin', 'metformin'] } : {} } };
    }
    const m = path.match(/\/rxcui\/(\d+)\/(properties|related)\.json$/);
    if (m && m[2] === 'properties') {
      const props = { '6809': { rxcui: '6809', name: 'metformin', tty: 'IN' }, '151827': { rxcui: '151827', name: 'Glucophage', tty: 'BN' }, '83367': { rxcui: '83367', name: 'atorvastatin', tty: 'IN' } };
      return { properties: props[m[1]] };
    }
    if (m && m[2] === 'related') {
      const tty = p.get('tty') || '';
      if (tty.includes('BN')) {
        return { relatedGroup: { conceptGroup: [
          { tty: 'BN', conceptProperties: [{ rxcui: '151827', name: 'Glucophage', tty: 'BN' }, { rxcui: '1', name: 'Fortamet', tty: 'BN' }] },
          { tty: 'SCD', conceptProperties: [{ rxcui: '861007', name: 'metformin hydrochloride 500 MG Oral Tablet', tty: 'SCD' }, { rxcui: '861004', name: 'metformin hydrochloride 1000 MG Oral Tablet', tty: 'SCD' }] },
          { tty: 'SBD', conceptProperties: [{ rxcui: '861008', name: 'Glucophage 500 MG Oral Tablet', tty: 'SBD' }] },
          { tty: 'DF', conceptProperties: [{ rxcui: '317541', name: 'Oral Tablet', tty: 'DF' }] },
        ] } };
      }
      return { relatedGroup: { conceptGroup: [{ tty: 'IN', conceptProperties: [{ rxcui: '6809', name: 'metformin', tty: 'IN' }] }, { tty: 'MIN' }] } };
    }
  }

  if (h === 'api.fda.gov') {
    const s = decodeURIComponent(u.search);
    if (u.pathname.includes('/label.json')) return /metformin/i.test(s) ? { meta: { results: { total: 410 } }, results: [label] } : null;
    if (u.pathname.includes('/enforcement.json')) {
      return /metformin/i.test(s) ? { meta: { results: { total: 91 } }, results: [{
        recall_number: 'D-0657-2026', classification: 'Class II', status: 'Ongoing', product_description: 'Metformin HCl Extended-Release Tablets, 500 mg',
        reason_for_recall: 'CGMP Deviations: incorrect detergent used during equipment cleaning.', recalling_firm: 'Acme Labs',
        recall_initiation_date: '20260601', report_date: '20260708', voluntary_mandated: 'Voluntary: Firm initiated', distribution_pattern: 'Nationwide', country: 'United States',
      }] } : null;
    }
  }

  if (h === 'eutils.ncbi.nlm.nih.gov') {
    if (u.pathname.includes('esearch')) return { esearchresult: { idlist: /CFTR/.test(p.get('term')) ? ['1080'] : [] } };
    if (u.pathname.includes('esummary')) return { result: { 1080: { name: 'CFTR', description: 'CF transmembrane conductance regulator', chromosome: '7', maplocation: '7q31.2', organism: { scientificname: 'Homo sapiens' }, genomicinfo: [{ chraccver: 'NC_000007.14', chrstart: 117480024, chrstop: 117668664 }], summary: 'This gene encodes a member of the ATP-binding cassette transporter superfamily.' } } };
  }
  if (h === 'rest.ensembl.org') {
    return /CFTR$/i.test(u.pathname) ? { id: 'ENSG00000001626', assembly_name: 'GRCh38', seq_region_name: '7', start: 117287120, end: 117715971, strand: 1, biotype: 'protein_coding' } : null;
  }
  if (h === 'rest.uniprot.org') {
    return /CFTR/.test(p.get('query') || '') ? { results: [{
      primaryAccession: 'P13569', uniProtkbId: 'CFTR_HUMAN', sequence: { length: 1480 },
      proteinDescription: { recommendedName: { fullName: { value: 'Cystic fibrosis transmembrane conductance regulator' } } },
      comments: [{ commentType: 'FUNCTION', texts: [{ value: 'Epithelial ion channel that plays an important role in the regulation of epithelial ion and water transport.' }] },
        { commentType: 'DISEASE', disease: { diseaseId: 'Cystic fibrosis' } }, { commentType: 'DISEASE', disease: { diseaseId: 'Congenital bilateral absence of the vas deferens' } }],
    }] } : { results: [] };
  }

  if (h === 'clinicaltables.nlm.nih.gov') {
    if (u.pathname.includes('loinc_items')) {
      const t = p.get('terms');
      const names = { '1558-6': 'Fasting glucose [Mass/volume] in Serum or Plasma', '4548-4': 'Hemoglobin A1c/Hemoglobin.total in Blood', '2345-7': 'Glucose [Mass/volume] in Serum or Plasma' };
      if (names[t]) return [1, [t], null, [[t, names[t], 'x', 'MCnc', 'Qn']]];
      return [0, [], null, []];
    }
    if (u.pathname.includes('icd10cm')) {
      const t = (p.get('terms') || '').toUpperCase();
      if (t === 'E11.9') return [1, ['E11.9'], null, [['E11.9', 'Type 2 diabetes mellitus without complications']]];
      if (t === 'E11') return [87, ['E11.00', 'E11.01'], null, [['E11.00', 'Type 2 diabetes mellitus with hyperosmolarity without NKHHC'], ['E11.01', 'Type 2 diabetes mellitus with hyperosmolarity with coma']]];
      if (/IRON DEFICIENCY ANEMIA/.test(t)) return [3, ['D50.9', 'D50.0', 'D50.8'], null, [['D50.9', 'Iron deficiency anemia, unspecified'], ['D50.0', 'Iron deficiency anemia secondary to blood loss (chronic)'], ['D50.8', 'Other iron deficiency anemias']]];
      return [0, [], null, []];
    }
  }

  if (h === 'www.ebi.ac.uk') {
    const q = p.get('query') || '';
    if (/SGLT2|diabetes|metformin|vitamin/i.test(q)) {
      return { hitCount: 650, resultList: { result: [
        { id: '1', source: 'MED', pmid: '38000001', doi: '10.1000/example.1', title: 'SGLT2 inhibitors versus GLP-1 receptor agonists in type 2 diabetes: a randomised trial.', pubYear: '2024', journalInfo: { journal: { title: 'Example Journal of Medicine' } }, authorString: 'Rao A, Singh B.', pubTypeList: { pubType: ['Randomized Controlled Trial', 'Journal Article'] }, isOpenAccess: 'Y', citedByCount: 12 },
        { id: '2', source: 'MED', pmid: '38000002', title: 'A retracted trial of drug X.', pubYear: '2021', journalInfo: { journal: { title: 'J Test' } }, pubTypeList: { pubType: ['Retracted Publication', 'Clinical Trial'] }, citedByCount: 3 },
      ] } };
    }
    return { hitCount: 0, resultList: { result: [] } };
  }

  if (h === 'en.wikipedia.org') {
    if (u.pathname.includes('/search/page')) return { pages: [{ key: 'Economy_of_India', title: 'Economy of India' }] };
    if (u.pathname.includes('/page/summary/')) return { title: 'Economy of India', extract: 'The economy of India is a developing mixed economy with a notable public sector.', content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Economy_of_India' } } };
  }
  if (h === 'api.crossref.org') {
    return { message: { 'total-results': 1050328, items: [{ DOI: '10.48550/arXiv.1706.03762', title: ['Attention Is All You Need'], published: { 'date-parts': [[2017]] }, 'container-title': ['arXiv'] }] } };
  }
  return null;
}

export function installMockFetch() {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const body = route(String(url));
    if (body === null || body === undefined) return new Response('{"error":"not found"}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return calls;
}
