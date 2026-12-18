# LabLens: medical-truth miners for Telegraph

LabLens gives eight healthcare specialist miners to the Telegraph network. All eight run from one small Node.js service with no dependencies. It was built for the **Anjoman Telegraph Hackathon, Season II Part 2, Mission 17 (Healthcare & Life Sciences)**, which runs 17 Dec 2026 to 1 Jan 2027, 23:59 UTC.

Each miner wraps a different official, free, public source. Every answer is short, cited, and dated. Arithmetic and identifiers are always produced in code, never by a model.

| Slug | What it answers | Source | Intent |
|---|---|---|---|
| `lablens-trials` | Registered trials by condition, drug or NCT ID: phase, status as of today, enrolment, countries, sponsor, primary outcome | ClinicalTrials.gov API v2 | RESEARCH_QUERY_GENERAL |
| `lablens-druglabel` | Verbatim US label sections (boxed warning, indications, contraindications…) with SPL version, effective date and a DailyMed link | openFDA labels + RxNorm | RESEARCH_QUERY_GENERAL |
| `lablens-recalls` | FDA recalls for drugs, devices and food: class, status, reason, firm, dates | openFDA enforcement | RESEARCH_QUERY_GENERAL |
| `lablens-rxnorm` | Brand, generic or misspelt drug name → RxCUI, ingredients, brands, strengths, dose forms | RxNorm / RxNav | RESEARCH_QUERY_GENERAL |
| `lablens-genes` | Gene symbol → NCBI Gene ID, Ensembl ID + assembly coordinates, UniProt accession, function, disease annotations | NCBI, Ensembl, UniProt | RESEARCH_QUERY_GENERAL |
| `lablens-labtests` | **MLT special.** Lab test → LOINC (confirmed live), specimen, tube, order of draw, conventional↔SI conversion (HbA1c NGSP↔IFCC, BUN↔urea…) | NLM LOINC + curated MLT table | RESEARCH_QUERY_GENERAL |
| `lablens-icd10` | ICD-10-CM code ↔ title, categories, condition → candidate codes | NLM Clinical Tables (CDC NCHS) | RESEARCH_QUERY_GENERAL |
| `lablens-evidence` | RCTs, systematic reviews and guidelines with retraction flags; Crossref for non-biomedical queries | Europe PMC + Crossref | ACADEMIC_SEARCH_GENERAL |

**Why this can win.** On 18 Dec 2026 the live registry held 2,306 miners from 117 builders. Almost none of them used RxNorm, LOINC, ICD-10, UniProt/Ensembl or DailyMed, and only about two each used openFDA and ClinicalTrials.gov. Track 1 counts *distinct qualified miners* (6 × $250), and Track 3 (3 × $200) pays for exactly the kind of lab-medicine Q&A an MLT question author already writes.

## How it behaves

- `POST /<miner>/ask` with `{"question": "..."}`. The service also accepts `query`, `claim`, `q`, `text` or `prompt`. The response has `answer`, `brief` (80 characters or fewer), `source_count`, `sources`, `citations`, `as_of`, `coverage`, and structured `data`. `lablens-evidence` also returns `paper_titles`, `dois` and `total_matches`.
- **It never returns an error for an off-topic question.** Telegraph's validation counts a 4xx/5xx as "unanswered", so a question outside the miner's source gets an honest answer from general sources (Wikipedia + Europe PMC), marked `coverage: "fallback"`.
- **The optional LLM composer** (any OpenAI-compatible endpoint, for example a Groq free key) rewrites the paragraph from the retrieved evidence only, with citations. Identifiers and numbers still come from code. If the model call fails, the deterministic template answer is used.
- In-memory cache (10 min), per-call timeouts, a retry on Europe PMC 503s, and `/health` and `/stats` endpoints.

## Run it

```bash
node server.js                      # Node 18.17+; no npm install needed to run
npm install && npm test             # 22 offline tests (fixtures shaped from live API replies) + YAML schema checks
BASE_URL=http://localhost:8080 node scripts/smoke.js   # live end-to-end check, needs internet
```

## Your path to submission (today → 1 Jan)

**1. Deploy (18–19 Dec).** Push this folder to a new GitHub repo, then deploy it:
- **Render:** New + → Blueprint → pick the repo (`render.yaml` is included). Free instances sleep after 15 minutes idle and can miss the 90 s validation window. Either use the Starter plan, or point a free uptime pinger (UptimeRobot, cron-job.org) at `/health` every 5 minutes.
- Railway, Fly.io or any VPS also works: `node server.js`, with `PORT` set by the host.
- **Set `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` before you register.** Validation for these intents grades answers to *generic* research questions from the eval pool against reference answers. The template fallback alone is unlikely to pass 3 of 5. See `.env.example` and check your provider's current model list.
- Run `BASE_URL=https://<your-host> node scripts/smoke.js` and save the output as evidence.

**2. Register the miners (19 Dec).**
```bash
BASE_URL=https://<your-host> REPO_URL=https://github.com/<you>/lablens node scripts/gen-yaml.js
```
For each file in `yaml/`, open **anjoman.ai/dashboard/earn**, paste the YAML and validate it (the sandbox calls your live endpoints), then register. Registering from your email account has gas sponsored. The bond comes from your wallet in **test** USDC: about $1.70 for 8 single-intent miners ($1 for the first intent, then $0.10 each), and you get it back when you deregister. Get test USDC from the dashboard Faucet. All eight slugs were free on 18 Dec.

About 10–15 minutes after registering, check `https://devnode.telegraphprotocol.com/api/miners/<registrationId>/validation`. If an intent was rejected, fix the cause and send an **update** for the same ID. Don't register again. If the node ever rejects the `intent_mapping` block, regenerate with `node scripts/gen-yaml.js --no-mapping`.

**3. Telegraph MCP evidence (from 20 Dec). This is required for every track.** Add Telegraph MCP from anjoman.ai/dashboard/integrations (one click for Claude Desktop / Cursor). Run real Mission 17 requests, such as "find recruiting phase 3 trials for type 2 diabetes in India" or "compare the US label contraindications for metformin". Record the request, result, client/version, network, and the delivery/cost evidence.

The consumption score gives points for: at least 3 distinct inputs, use on 2 different UTC dates, ranked routing, and **use by up to 3 independent groups**. Post in the Mission 17 GitHub discussion and ask other builders to try your miners.

**4. Track 3 material (22–30 Dec).** Convert your own MLT MCQs with `eval-pool/mcq-to-evalpool.js` and upload them as described in `eval-pool/UPLOAD.md`. Cover edge cases: haemolysis, EDTA contamination, under-filled citrate tubes, BUN vs urea, NGSP vs IFCC, biotin interference.

**5. Submit (by 1 Jan, 23:59 UTC = 2 Jan, 05:29 IST).** Use anjoman.ai/dashboard/submit. Include: every miner's slug + registration ID + intent, access instructions, the smoke-test output, validation results, quality/reliability evidence, serving costs (free public APIs + host + optional LLM), the licences below, the MCP evidence, and a **2–5 minute demo** that shows real calls and at least one error case (for example an off-topic question going to fallback, or a misspelt drug being corrected).

## Honest limitations

- The miners register on general judgment intents, so validation questions can be off-topic. The fallback answers them, but a pass isn't guaranteed. The LLM composer matters a lot here.
- Judges count *distinct* miners. Each LabLens miner uses a different source and gives a different kind of answer, but whether they count separately is the reviewers' call.
- openFDA allows 1,000 requests/day per IP without a key. Set `OPENFDA_API_KEY` (free) for headroom.
- Answers are research information from public records. They are not clinical advice, and the disclaimer is in every response.

## Data sources and licences

ClinicalTrials.gov, openFDA, RxNorm/RxNav, NCBI E-utilities, NLM Clinical Table Search (LOINC, ICD-10-CM): US government services. LOINC content is © Regenstrief Institute and used under the LOINC licence, which allows display of codes and names with attribution. Ensembl: Apache 2.0. UniProt: CC BY 4.0. Europe PMC: metadata via the EMBL-EBI terms of use. Crossref metadata: CC0. Wikipedia extracts: CC BY-SA 4.0. The curated MLT table (conversion factors, tube colours, CLSI GP41 order of draw) is original work, and all 48 of its LOINC codes were checked against the NLM LOINC service on 18 Dec 2026.

MIT licence for the LabLens code.
