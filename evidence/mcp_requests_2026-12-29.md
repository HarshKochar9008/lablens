# Telegraph MCP requests, 2026-12-29

Client: Claude Code 2.1.358 with the Telegraph MCP server 2.4.4 (Anjoman account, escrow rail). Epoch 301. Tool: `telegraph_ask_miner`.
Each request cost $0.01 (10000 uUSDC), $0.08 in total. Every request named the LabLens miner, so these do not show the network
choosing LabLens, and they are our own requests, not independent consumption.

| # | UTC time | Miner | Request | Result | Receipt hash |
|---|---|---|---|---|---|
| 1 | 07:11:48 | lablens-trials (6476) | Find recruiting phase 3 clinical trials for type 2 diabetes in India. | 24 matches, top NCT07784270 | 0xfb1c517488fe06a9bfad1e1d1b4e17e335cce7a44066c748904cba4c868a1bb3 |
| 2 | 07:12:26 | lablens-druglabel (6470) | What is the boxed warning on the US label for metformin? | Lactic acidosis warning, label v2 effective 2026-12-22 | 0x10357d37c14a95caf8f6996f2e5a0c3b0aac147a00bc88204da1978a0970ea75 |
| 3 | 07:12:49 | lablens-recalls (6474) | What are the most recent FDA recalls for metformin? | 91 records, newest D-0657-2026 (Class II, ongoing) | 0xbae927ef8fe7cac8fd901a3d2cc49bfc35fae4193dd21997feb8bcac1f7ad0bf |
| 4 | 07:13:03 | lablens-rxnorm (6475) | What is the RxCUI and active ingredient of Glucophage? | RxCUI 151827, metformin | 0x66f4f4bbff373e04d9c0564accbe3035490c96b3c0f40ca1d2a1735ecf076b96 |
| 5 | 07:13:13 | lablens-genes (6472) | Give the NCBI Gene ID, Ensembl ID and UniProt accession for human BRCA1. | 672, ENSG00000012048, P38398 | 0xf4e5bf7cd3ac738c15db72a7d4dbb85d21fcf33a65e54e4ca673b2107ff43439 |
| 6 | 07:13:27 | lablens-labtests (6468) | Convert HbA1c 7% (NGSP) to IFCC mmol/mol and give the LOINC code and collection tube. | 53 mmol/mol, LOINC 4548-4, K2 EDTA tube | 0x6bb946abca13e02c2c07fda4b8fe2e9bc897e04b32626802519c05360500629b |
| 7 | 07:13:39 | lablens-icd10 (6473) | What is the ICD-10-CM code for iron deficiency anemia, unspecified? | D50.9 | 0xf995303d0d3e7b6e604a06414a8a4b229dc06c9773d6dd67dc85ee1d91a980fc |
| 8 | 07:13:52 | lablens-evidence (6471) | Find randomised controlled trials comparing semaglutide with placebo for weight loss in adults with obesity. | 50 matches, six listed | 0x3248d185ad75ca506267118e058af669ffc2b266414fed2dff9e4b23660dcd14 |

## Result checks

- Request 1 applied the India filter, which was ignored on 27 December.
- Request 3 returned a complete answer; on 27 December it was cut off.
- Request 8 is only partly on target: the top result tests add-on drugs during semaglutide treatment, and the fourth is an
  indirect comparison of two semaglutide forms.
- Eight earlier attempts, at about 06:51 UTC, failed because backend.telegraphprotocol.com was unreachable. They were not charged.
