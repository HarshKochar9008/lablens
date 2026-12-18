import * as trials from './trials.js';
import * as druglabel from './druglabel.js';
import * as recalls from './recalls.js';
import * as rxnorm from './rxnorm.js';
import * as genes from './genes.js';
import * as labtests from './labtests.js';
import * as icd10 from './icd10.js';
import * as evidence from './evidence.js';

// One entry per Telegraph miner. Each gets its own slug, YAML and registration.
export const MINERS = [
  {
    key: 'trials', slug: 'lablens-trials', hint: 'The clinical-trial question in plain language: condition and/or intervention, or an NCT ID, plus any phase, recruitment status and country filters.', name: 'LabLens TrialScope (ClinicalTrials.gov)', module: trials,
    intent: 'RESEARCH_QUERY_GENERAL', param: 'question',
    description: 'Clinical trial registry intelligence from ClinicalTrials.gov API v2: finds registered studies for a condition, drug or NCT ID and reports NCT IDs, phase, overall status as of today, enrolment, countries, sponsor and primary outcomes, with registry links.',
    sources: ['ClinicalTrials.gov API v2 (US NLM, public domain)'],
    samples: ['Find recruiting phase 3 trials for type 2 diabetes in India', 'What is the status of NCT04368728?', 'Registered trials of semaglutide for obesity in the United Kingdom or Germany'],
  },
  {
    key: 'druglabel', slug: 'lablens-druglabel', hint: 'The drug-label question in plain language: the drug (brand or generic name) and which label section is wanted (indications, contraindications, boxed warning, warnings, interactions, pregnancy, dosage).', name: 'LabLens LabelWatch (FDA drug labels)', module: druglabel,
    intent: 'RESEARCH_QUERY_GENERAL', param: 'question',
    description: 'Official US prescription drug labelling (FDA SPL via openFDA): resolves the drug with RxNorm, then quotes the boxed warning, indications, contraindications, warnings, interactions or pregnancy sections verbatim with SPL version, effective date, labeler and DailyMed link.',
    sources: ['openFDA drug label API (FDA, public domain)', 'RxNorm / RxNav (US NLM)'],
    samples: ['What are the contraindications on the US label for metformin?', 'Does the isotretinoin label carry a boxed warning?', 'Indications for Ozempic according to the FDA label'],
  },
  {
    key: 'recalls', slug: 'lablens-recalls', hint: 'The recall question in plain language: the drug, device or food product (or recall reason such as listeria), optionally the recall class.', name: 'LabLens RecallRadar (FDA recalls)', module: recalls,
    intent: 'RESEARCH_QUERY_GENERAL', param: 'question',
    description: 'FDA enforcement report (recall) intelligence for drugs, medical devices and food: recall number, class (I/II/III), status, reason, recalling firm, initiation and report dates, with the total count of matching recalls.',
    sources: ['openFDA enforcement reports (FDA, public domain)', 'RxNorm / RxNav (US NLM)'],
    samples: ['Have there been FDA recalls of metformin extended-release?', 'Recent class I recalls of infusion pumps', 'Food recalls for listeria in cheese'],
  },
  {
    key: 'rxnorm', slug: 'lablens-rxnorm', hint: 'The drug-name question in plain language: a brand, generic or misspelt drug name to normalise to RxNorm.', name: 'LabLens RxCanon (RxNorm drug normaliser)', module: rxnorm,
    intent: 'RESEARCH_QUERY_GENERAL', param: 'question',
    description: 'Drug terminology normalisation with US NLM RxNorm: maps brand, generic or misspelt drug names to RxCUI concepts, active ingredients, brand names, marketed clinical drugs (strength + dose form) and dose forms.',
    sources: ['RxNorm / RxNav REST API (US NLM)'],
    samples: ['What is the RxCUI and active ingredient of Glucophage?', 'Which brand names contain atorvastatin?', 'Normalise "metfromin 500" to RxNorm'],
  },
  {
    key: 'genes', slug: 'lablens-genes', hint: 'The gene question in plain language: the official gene symbol (e.g. BRCA1, CFTR) and organism if not human.', name: 'LabLens GeneID (NCBI + Ensembl + UniProt)', module: genes,
    intent: 'RESEARCH_QUERY_GENERAL', param: 'question',
    description: 'Gene and protein identity binding: for a gene symbol (human by default; mouse, rat, zebrafish, yeast, fly on request) returns NCBI Gene ID, Ensembl ID with assembly and coordinates, reviewed UniProtKB accession, protein name, curated function and annotated disease associations.',
    sources: ['NCBI Gene E-utilities (US NLM)', 'Ensembl REST (EMBL-EBI, Apache 2.0)', 'UniProtKB REST (CC BY 4.0)'],
    samples: ['Identifiers and location of the human BRCA1 gene', 'What protein does CFTR encode and which diseases is it linked to?', 'Mouse Trp53 Ensembl ID'],
  },
  {
    key: 'labtests', slug: 'lablens-labtests', hint: 'The laboratory-test question in plain language: the test name (e.g. HbA1c, creatinine, potassium) and, for a conversion, the value with its unit.', name: 'LabLens LabRef (LOINC lab tests + SI units)', module: labtests,
    intent: 'RESEARCH_QUERY_GENERAL', param: 'question',
    description: 'Clinical laboratory test intelligence built by a medical laboratory technologist: maps a test name to its LOINC code (confirmed against NLM), specimen, collection tube and order of draw, and converts results between conventional and SI units in code (glucose, HbA1c NGSP<->IFCC, creatinine, urea/BUN, lipids, bilirubin, enzymes, electrolytes and more).',
    sources: ['LOINC via NLM Clinical Table Search Service', 'Curated MLT reference table (conversion factors, tubes, CLSI GP41 order of draw)'],
    samples: ['Convert fasting glucose 126 mg/dL to mmol/L', 'What is the LOINC code and tube for HbA1c, and what is 7% in IFCC units?', 'What is the order of draw for blood collection tubes?'],
  },
  {
    key: 'icd10', slug: 'lablens-icd10', hint: 'The diagnosis-coding question in plain language: an ICD-10-CM code (e.g. E11.9) or the condition to code.', name: 'LabLens ICDx (ICD-10-CM lookup)', module: icd10,
    intent: 'RESEARCH_QUERY_GENERAL', param: 'question',
    description: 'ICD-10-CM diagnosis code lookup in both directions: a code returns its official title and more specific child codes; a condition returns ranked candidate codes with the total number of matches.',
    sources: ['ICD-10-CM via NLM Clinical Table Search Service (CDC NCHS, public domain)'],
    samples: ['What is ICD-10 code E11.9?', 'ICD-10-CM codes for iron deficiency anemia', 'Code for essential hypertension'],
  },
  {
    key: 'evidence', slug: 'lablens-evidence', hint: 'The literature search in plain language: topic, intervention, population, study design (randomised trial, systematic review, guideline) and date range if any.', name: 'LabLens EvidenceHound (Europe PMC + Crossref)', module: evidence,
    intent: 'ACADEMIC_SEARCH_GENERAL', param: 'query',
    description: 'Clinical and academic literature search: Europe PMC (PubMed, PMC, preprints) with design filters for randomised trials, systematic reviews and guidelines, date filters and retraction flags; Crossref fallback for non-biomedical topics. Returns titles, DOIs, PMIDs and total matches.',
    sources: ['Europe PMC REST API (EMBL-EBI)', 'Crossref REST API (metadata CC0)'],
    samples: ['Recent randomised trials comparing SGLT2 inhibitors and GLP-1 agonists in type 2 diabetes', 'Systematic reviews on vitamin D supplementation and fractures', 'Transformer attention mechanism papers'],
  },
];

export function bySlugOrKey(x) {
  return MINERS.find(m => m.slug === x || m.key === x);
}
