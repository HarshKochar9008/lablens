# Telegraph MCP requests, 2026-12-27

Client: Claude Code, Telegraph MCP server (Anjoman account, escrow rail). Epoch 290. Each request cost $0.01 (10000 uUSDC).

| # | UTC time | Tool | Request | Answered by | Receipt hash |
| --- | --- | --- | --- | --- | --- |
| 1 | 14:48:38Z | telegraph_ask_miner | What are the most recent FDA recalls for metformin? | lablens-recalls (6474) | 0x472ae616bea2af0a23ca588770ca3308eb84fbf7a042ea8bbac7048710a97493 |
| 2 | 14:48:46Z | telegraph_ask_miner | Find recruiting phase 3 clinical trials for type 2 diabetes in India. | lablens-trials (6476) | 0x3851df84c7d881b624843a429c3b74bfdf2c7a9c68e39cdd1e86a4a8993d9739 |
| 3 | 14:48:27Z | telegraph_ask | Convert HbA1c 7% (NGSP) to IFCC mmol/mol and give the LOINC code for the HbA1c blood test. | clinical-trials-research (6365), another builder's miner | 0x9579b4293942fcbcc438634b981df82d4d2d5235d43af7a2904255d5f4710dae |

Requests 1 and 2 named the LabLens miner. In request 3 the node chose the miner itself and picked another builder's, so it
is not evidence of LabLens being selected by ranking. `RESEARCH_QUERY_GENERAL` was not ranked at the time.

## Result checks

1. Correct recalls (91 records, newest D-0657-2026, Synjardy XR, Class II, ongoing), but the answer text was cut off
   mid-sentence.
2. The miner ignored "in India" and searched worldwide (144 matches). A defect, not a finding about India.
3. 53 mmol/mol and LOINC 4548-4, both correct; no sources given.
