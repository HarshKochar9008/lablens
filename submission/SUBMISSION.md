# LabLens: submission answers

Draft for https://anjoman.ai/dashboard/submit. Closes **1 January 2027, 23:59 UTC**. Each text answer has a 4,000-character limit.
Items marked `[FILL]` need the entrant. Keep contact details out of this public repository.

## Contact (enter in the form only)

- contactName, contactEmail, discordUsername: `[FILL in the form, not here]`

## Project fields

- **Track:** Miners / Providers (`MINER`)
- **missions:** `healthcare-life-sciences`
- **projectName:** LabLens
- **githubUrl:** https://github.com/HarshKochar9008/lablens
- **accessUrl / liveUrl:** https://lablens-51vx.onrender.com (`/health` for status)
- **demoUrl:** https://cdn.jsdelivr.net/gh/HarshKochar9008/lablens@main/submission/lablens-demo.mp4 (2:07, with captions; the file is `submission/lablens-demo.mp4` in the repository)

### publicSummary

LabLens is eight healthcare miners for Telegraph. Each one answers from a different official public source: ClinicalTrials.gov, openFDA labels, FDA recalls, RxNorm, NCBI/Ensembl/UniProt, LOINC, ICD-10-CM and Europe PMC. Answers are short, dated and cited. Unit conversions and identifiers come from code, not from a model. If a source is down, the answer says so instead of claiming there are no records. For research and informed human review; it does not give medical advice.

### howToRun

Live, no key needed:

    curl -X POST https://lablens-51vx.onrender.com/labtests/ask \
      -H 'content-type: application/json' \
      -d '{"question":"Convert HbA1c 7% (NGSP) to IFCC mmol/mol and give the LOINC code"}'

Replace `labtests` with `trials`, `druglabel`, `recalls`, `rxnorm`, `genes`, `icd10` or `evidence`.

Locally (Node 18.17+):

    git clone https://github.com/HarshKochar9008/lablens && cd lablens
    npm install && npm test
    node server.js
    BASE_URL=http://localhost:8080 node scripts/smoke.js

### details.pairs

Network: Ethereum Sepolia testnet (chain 11155111). All eight pairs are active, approved and routable.

| ID | Miner | Intent | Validation | Source |
|---|---|---|---|---|
| 6468 | lablens-labtests | RESEARCH_QUERY_GENERAL | 5/5 | NLM LOINC + curated lab table |
| 6470 | lablens-druglabel | RESEARCH_QUERY_GENERAL | 4/5 | openFDA labels + RxNorm |
| 6471 | lablens-evidence | ACADEMIC_SEARCH_GENERAL | 3/5 | Europe PMC + Crossref |
| 6472 | lablens-genes | RESEARCH_QUERY_GENERAL | 5/5 | NCBI, Ensembl, UniProt |
| 6473 | lablens-icd10 | RESEARCH_QUERY_GENERAL | 4/5 | NLM Clinical Tables |
| 6474 | lablens-recalls | RESEARCH_QUERY_GENERAL | 4/5 | openFDA enforcement |
| 6475 | lablens-rxnorm | RESEARCH_QUERY_GENERAL | 4/4 | RxNorm / RxNav |
| 6476 | lablens-trials | RESEARCH_QUERY_GENERAL | 5/5 | ClinicalTrials.gov API v2 |

Three passes were needed. Validation is public: https://devnode.telegraphprotocol.com/api/miners/6476/validation (change the ID for the others).

Serving conditions: one Node.js service with no runtime dependencies. Price paid per MCP request: $0.01. Hosting: Render free plan, $0 a month. Language model: openai/gpt-oss-120b on Groq's free tier, $0; when its rate limit is reached, answers use a template instead. All eight share one host, so a host outage affects all of them.

Licensing: MIT for the code. Data terms are listed per source in the README.

### evidence

- Validation records: `evidence/validation_2026-12-27.jsonl`; still approved and routable when rechecked on 28 December.
- Tests: 132 of 132 pass (28 December). CI runs on `main`.
- Live smoke test, 28 December: 32 of 32 questions answered. An earlier run is in `evidence/smoke_live_2026-12-27.txt`.
- Service counters from the restart on 27 December 17:19 UTC to 29 December 06:54 UTC: 185 calls, 0 errors. These include our own tests, and are not evidence of outside demand.
- Ranking, epoch 300 (29 December): `lablens-trials` was first on RESEARCH_QUERY_GENERAL with 0.782; the next score was 0.5. See `evidence/ranking_2026-12-29.md`.
- MCP requests with receipts: `evidence/mcp_requests_2026-12-29.md` (all eight miners) and `evidence/mcp_requests_2026-12-27.md`.

Known limits: off-topic questions use Wikipedia and Europe PMC and are marked `coverage: "fallback"`. In the 28 December smoke test, three of them took about 12.5 seconds. `lablens-evidence` is the weakest miner: 3/5 in validation and a score of 0 in epoch 300.

### details.mcp

Client: Claude Code 2.1.358 with the Telegraph MCP server 2.4.4. Network: Ethereum Sepolia testnet. Date: 29 December 2026, epoch 301. Tool: `telegraph_ask_miner`. Cost: $0.01 each, from escrow.

1. lablens-trials (6476), 07:11:48 UTC: "Find recruiting phase 3 clinical trials for type 2 diabetes in India." Result: 24 matches with registry IDs, top NCT07784270. Receipt 0xfb1c517488fe06a9bfad1e1d1b4e17e335cce7a44066c748904cba4c868a1bb3
2. lablens-labtests (6468), 07:13:27 UTC: "Convert HbA1c 7% (NGSP) to IFCC mmol/mol and give the LOINC code and collection tube." Result: 53 mmol/mol, LOINC 4548-4, K2 EDTA tube. Receipt 0x6bb946abca13e02c2c07fda4b8fe2e9bc897e04b32626802519c05360500629b

All eight miners were tested this way. Every request, result and receipt: https://github.com/HarshKochar9008/lablens/blob/main/evidence/mcp_requests_2026-12-29.md

Requests on 27 December exposed two defects, an ignored country filter and a cut-off recalls answer. Neither occurred when the same questions were repeated on 29 December.

The requests named the miner, so they do not show the network choosing LabLens.

### details.consumption (optional)

Leave blank unless there is use by other groups. Our own requests are not independent consumption.

## Before sending

- [x] Miners claim posted on issue #267 (`submission/CLAIM_COMMENT.md`)
- [x] Demo recorded and linked
- [x] Hosting and model costs filled in
- [x] Evidence files pushed, so the links work
- [x] Fresh pre-deadline check 2026-12-31: 8/8 miners live+routable, 163/163 tests, 32/32 smoke, 0 errors (`evidence/final_check_2026-12-31.md`)
- [x] Scorecard-optimised body drafted (`submission/submission.json`) and signed-API submit script ready (`scripts/submit-hackathon.js`)
- [ ] **FILE THE ENTRY** before 1 Jan 2027 23:59 UTC — website form at anjoman.ai/dashboard/submit, OR `node scripts/submit-hackathon.js --send` (dry-run first). All eight pairs are inventoried in `details.pairs`.
- [ ] Confirm it landed: `node scripts/submit-hackathon.js --list` (or "My submissions" on the site)

### How to file from the terminal

```bash
# set in your shell only — never commit:
export HACKATHON_PRIVATE_KEY=0x...        # the wallet that REGISTERED the miners
export HACKATHON_CONTACT_NAME="..."
export HACKATHON_CONTACT_EMAIL="..."
export HACKATHON_DISCORD="..."
node scripts/submit-hackathon.js          # dry run: review the exact message + body
node scripts/submit-hackathon.js --send   # actually submit (Item defaults to 6476 lablens-trials)
```
