# LabLens: medical-truth miners for Telegraph

LabLens gives eight healthcare specialist miners to the Telegraph network. All eight run from one small Node.js service with no dependencies. It was built for the **Anjoman Telegraph Hackathon, Season II Part 2, Mission 17 (Healthcare & Life Sciences)**, which runs 17 Dec 2026 to 1 Jan 2027, 23:59 UTC.

Each miner wraps a different official, free, public source. Every answer is short, cited, and dated. Arithmetic and identifiers are always produced in code, never by a model.

| Slug | What it answers | Source | Intent |
|---|---|---|---|
| `lablens-trials` | Registered trials by condition, drug or NCT ID: phase, status as of today, enrolment, countries, sponsor, primary outcome | ClinicalTrials.gov API v2 | RESEARCH_QUERY_GENERAL |
| `lablens-druglabel` | Verbatim US label sections (boxed warning, indications, contraindications…) with SPL version, effective date and a DailyMed link | openFDA labels + RxNorm | RESEARCH_QUERY_GENERAL |
| `lablens-recalls` | FDA recalls for drugs, devices and food: class, status, reason, firm, dates | openFDA enforcement | RESEARCH_QUERY_GENERAL |
| `lablens-rxnorm` | Brand, generic or misspelt drug name → RxCUI, ingredients, brands, strengths, dose forms; compares the ingredients of two or more names | RxNorm / RxNav | RESEARCH_QUERY_GENERAL |
| `lablens-genes` | Gene symbol → NCBI Gene ID, Ensembl ID + assembly coordinates, UniProt accession, function, disease annotations | NCBI, Ensembl, UniProt | RESEARCH_QUERY_GENERAL |
| `lablens-labtests` | **MLT special.** Lab test → LOINC (confirmed live), specimen, tube, order of draw, conventional↔SI conversion (HbA1c NGSP↔IFCC, BUN↔urea…) | NLM LOINC + curated MLT table | RESEARCH_QUERY_GENERAL |
| `lablens-icd10` | ICD-10-CM code ↔ title, categories, condition → candidate codes | NLM Clinical Tables (CDC NCHS) | RESEARCH_QUERY_GENERAL |
| `lablens-evidence` | RCTs, systematic reviews and guidelines with retraction flags; Crossref for non-biomedical queries | Europe PMC + Crossref | ACADEMIC_SEARCH_GENERAL |

## Status on the network (27 Dec 2026)

All eight miners are registered, active, approved and routable. Source: `evidence/validation_2026-12-27.jsonl`, read from
`https://devnode.telegraphprotocol.com/api/miners/<registrationId>/validation`.

| Registration | Slug | Graded questions passed |
|---|---|---|
| 6468 | `lablens-labtests` | 5 of 5 |
| 6470 | `lablens-druglabel` | 4 of 5 |
| 6471 | `lablens-evidence` | 3 of 5 |
| 6472 | `lablens-genes` | 5 of 5 |
| 6473 | `lablens-icd10` | 4 of 5 |
| 6474 | `lablens-recalls` | 4 of 5 |
| 6475 | `lablens-rxnorm` | 4 of 4 |
| 6476 | `lablens-trials` | 5 of 5 |

Three passes were needed. Paid Telegraph MCP requests with receipts are in `evidence/mcp_requests_2026-12-27.md`; in the two
that LabLens answered, the miner was named in the request rather than chosen by the network.

## How it behaves

- `POST /<miner>/ask` with `{"question": "..."}`. The service also accepts `query`, `claim`, `q`, `text` or `prompt`. The response has `answer`, `brief` (80 characters or fewer), `source_count`, `sources`, `citations`, `as_of`, `coverage`, and structured `data`. `lablens-evidence` also returns `paper_titles`, `dois` and `total_matches`.
- **It never returns an error for an off-topic question.** Telegraph's validation counts a 4xx/5xx as "unanswered", so a question outside the miner's source gets an honest answer from general sources (Wikipedia + Europe PMC), marked `coverage: "fallback"`.
- **The optional LLM composer** (any OpenAI-compatible endpoint, for example a Groq free key) rewrites the paragraph from the retrieved evidence only, with citations. The template answer is used instead when the model call fails, its reply is cut off or cites an identifier that is not in the evidence, or the answer lists only some of the matches.
- In-memory cache (10 min, capped at 32 MB), per-call timeouts, one retry on upstream 429/5xx, and `/health` and `/stats` endpoints.
- If a main source is down, the answer says it could not be reached instead of claiming there are no records.
- Malformed requests get a 400 and bodies over 64 KB get a 413. The rate limit is 6,000 requests a minute per client (`RATE_LIMIT_PER_MIN`, 0 turns it off). Logs hold no question text. SIGTERM shuts down cleanly.

## Run it

```bash
node server.js                      # Node 18.17+; no npm install needed to run
npm install && npm test             # 163 offline tests (fixtures shaped from live API replies), including YAML schema checks
BASE_URL=http://localhost:8080 node scripts/smoke.js   # live end-to-end check, needs internet
```

## Deploy your own

1. Push to a GitHub repository, then on Render choose New + → Blueprint and pick it (`render.yaml` is included). Any Node host works: `node server.js` with `PORT` set.
2. Set `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL` in the host's environment (see `.env.example`). Never commit them.
3. Free Render instances sleep after 15 idle minutes and can miss the 90 s validation window. Use an always-on plan, or a hosted uptime pinger on `/health` every 5 minutes.
4. Check it: `BASE_URL=https://<your-host> node scripts/smoke.js`.
5. Generate the registration files: `BASE_URL=https://<your-host> REPO_URL=https://github.com/<you>/lablens node scripts/gen-yaml.js`, then paste each file from `yaml/` at anjoman.ai/dashboard/earn. Validation results appear at the URL above. To fix a rejection, send an update for the same ID.

Evaluation-pool tooling is in `eval-pool/` (`UPLOAD.md` has the steps).

## Honest limitations

- The miners register on general judgment intents, so validation questions can be off-topic. The fallback answers them, but a pass isn't guaranteed. The LLM composer matters a lot here, and a free LLM tier hits its rate limit under a burst; those answers use the template.
- Misspelt conditions and everyday phrases ("broken wrist", "blood cancer") may find no ICD-10 code. `lablens-evidence` answers off-topic questions with papers.
- Sources are mostly US-focused.
- Judges count *distinct* miners. Each LabLens miner uses a different source and gives a different kind of answer, but whether they count separately is the reviewers' call.
- openFDA allows 1,000 requests/day per IP without a key. Set `OPENFDA_API_KEY` (free) for headroom.
- Answers are research information from public records. They are not clinical advice, and the disclaimer is in every response.

## Data sources and licences

ClinicalTrials.gov, openFDA, RxNorm/RxNav, NCBI E-utilities, NLM Clinical Table Search (LOINC, ICD-10-CM): US government services. LOINC content is © Regenstrief Institute and used under the LOINC licence, which allows display of codes and names with attribution. Ensembl: Apache 2.0. UniProt: CC BY 4.0. Europe PMC: metadata via the EMBL-EBI terms of use. Crossref metadata: CC0. Wikipedia extracts: CC BY-SA 4.0. The curated MLT table (conversion factors, tube colours, CLSI GP41 order of draw) is original work, and all 48 of its LOINC codes were checked against the NLM LOINC service on 18 Dec 2026.

MIT licence for the LabLens code.
