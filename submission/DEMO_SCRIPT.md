# Demo script (about 3 minutes)

Record a terminal and a browser. Do not show `.env`, the Render dashboard, or any wallet or API key.

Before recording, open https://lablens-51vx.onrender.com/health to wake the service, then paste this helper:

```bash
ask() { curl -s -X POST "https://lablens-51vx.onrender.com/$1/ask" -H 'content-type: application/json' \
  -d "{\"question\":\"$2\"}" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["brief"], d["answer"], *d["sources"][:3], sep="\n\n")'; }
```

| Time | Show | Say |
|---|---|---|
| 0:00 | README table | "LabLens is eight healthcare miners on Telegraph. Each answers from a different official source, with citations and a date." |
| 0:20 | `ask trials "Find recruiting phase 3 clinical trials for type 2 diabetes in India."` | "Condition, phase, status and country are all applied. Each trial has its registry ID." Open the first link. |
| 0:55 | `ask labtests "Convert HbA1c 7% (NGSP) to IFCC mmol/mol and give the LOINC code and collection tube."` | "53 millimoles per mole. Code does the conversion, not a language model." |
| 1:20 | `ask druglabel "What is the boxed warning on the US label for metformin?"` | "It quotes the label and links to that exact version on DailyMed." |
| 1:45 | `ask recalls "What are the most recent FDA recalls for metformin?"` | "Class, status, reason and date for each recall." |
| 2:05 | `ask genes "Give the NCBI Gene ID, Ensembl ID and UniProt accession for human BRCA1."` | "Three databases in one answer." |
| 2:25 | One lablens request in Claude Code through Telegraph MCP, showing the receipt | "The same miners, paid for and answered through Telegraph." |
| 2:50 | Validation page for 6476 | "All eight are approved and routable. This is research information, not medical advice." |

Counts change as the registries update, so read the number on screen. If the MCP request fails while recording, show the saved receipts in `evidence/` and say they are from an earlier run.
