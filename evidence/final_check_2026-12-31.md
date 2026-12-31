# Final pre-submission check — 2026-12-31 (UTC)

Run the day before the deadline (1 Jan 2027, 23:59 UTC). All checks green.

## On-chain miner status (devnode validator, live)

Read from `https://devnode.telegraphprotocol.com/api/miners/<id>/validation` on 2026-12-31. Every miner is `active`, `mode: enforce`, intent `state: approved`, `routable: true`.

| Reg | Slug | Intent | Graded pass | Routable |
|---|---|---|---|---|
| 6468 | lablens-labtests | RESEARCH_QUERY_GENERAL | 5/5 | yes |
| 6470 | lablens-druglabel | RESEARCH_QUERY_GENERAL | 4/5 | yes |
| 6471 | lablens-evidence | ACADEMIC_SEARCH_GENERAL | 3/5 | yes |
| 6472 | lablens-genes | RESEARCH_QUERY_GENERAL | 5/5 | yes |
| 6473 | lablens-icd10 | RESEARCH_QUERY_GENERAL | 4/5 | yes |
| 6474 | lablens-recalls | RESEARCH_QUERY_GENERAL | 4/5 | yes |
| 6475 | lablens-rxnorm | RESEARCH_QUERY_GENERAL | 4/4 | yes |
| 6476 | lablens-trials | RESEARCH_QUERY_GENERAL | 5/5 | yes |

## Offline tests

`npm install && node --test test/*.test.js` → **163 of 163 pass**, 0 fail (duration ~3.8 s).

## Live smoke test

`BASE_URL=https://lablens-51vx.onrender.com node scripts/smoke.js` → **32 of 32 questions answered** with a real answer, every miner exercised (specialist + fallback paths).

## Live service counters

`GET https://lablens-51vx.onrender.com/stats` (uptime since 2026-12-29T13:58:39Z):

- trials 21 calls / 0 err, druglabel 21 / 0, recalls 21 / 0, rxnorm 25 / 0, genes 22 / 0, labtests 27 / 0, icd10 21 / 0, evidence 26 / 0.
- **0 errors across all miners.** (Counts include our own smoke tests; not evidence of outside demand.)

`GET /health` → `{"ok":true}`.
