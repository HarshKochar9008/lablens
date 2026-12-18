# Uploading your MLT questions to the Telegraph evaluation pool (Track 3)

This is the flow from anjoman.ai/docs/scoring/contribute-evaluation-data. There's no fee or bond, and you don't register anything on-chain.

## 1. Write and check the rows

```bash
node eval-pool/mcq-to-evalpool.js my-mcqs.json --intent QUESTION_ANSWERING_GENERAL --out eval-pool/out/qa.jsonl
```

- Use **your own** questions with a real reference (textbook + edition/page, or a guideline URL in `reference_url`). Rows whose `source_kind` is `llm`/`synthetic` always count as unverified. Don't upload AI-written items.
- The judge reads only the first **400 characters of the prompt** and the first **700 of the truth**. Keep the stems tight and put the key fact first in the explanation.
- The pool rejects any prompt that's 85% or more similar to an existing one. The converter catches duplicates inside your file, but it can't see what's already in the pool.
- Cover edge cases. Judges reward "coverage of meaningful cases and edge conditions": pre-analytical errors (haemolysis, EDTA contamination, under-filled citrate tubes), unit traps (BUN vs urea, NGSP vs IFCC), interfering substances (biotin), critical values, look-alike tests.

## 2. Sign and upload (Foundry `cast`)

Use a **separate testnet wallet** whose key you keep only on your own machine. Never paste the key into chat, a GitHub issue or this repo.

```bash
NODE=https://devnode.telegraphprotocol.com
INTENT=QUESTION_ANSWERING_GENERAL
FILE=eval-pool/out/qa.jsonl
CONTRIBUTOR_PRIVATE_KEY=0x...            # set in your shell only
ADDR=$(cast wallet address --private-key "$CONTRIBUTOR_PRIVATE_KEY")

BODY_SHA=$(sha256sum "$FILE" | cut -d' ' -f1)
NONCE=$(openssl rand -hex 16)
MSG=$(printf 'Telegraph eval-pool submission v1\nintent_id: %s\nbody_sha256: %s\nnonce: %s\nchain_id: %s' \
  "$INTENT" "$BODY_SHA" "$NONCE" 11155111)
SIG=$(cast wallet sign --private-key "$CONTRIBUTOR_PRIVATE_KEY" "$MSG")

curl -s -X POST "$NODE/api/evalpool/submissions?intent_id=$INTENT&submitter=$ADDR" \
  -H "Content-Type: application/x-ndjson" \
  -H "X-Evalpool-Signature: $SIG" \
  -H "X-Evalpool-Nonce: $NONCE" \
  --data-binary @"$FILE"
```

Use `--data-binary`, not `-d`. `-d` strips the newlines and the upload fails with `signer_mismatch`.

## 3. Check the result

```bash
curl -s "$NODE/api/evalpool/status?intent_id=$INTENT"
```

Rows start in `quarantine`, then move to `admitted` once they pass the checks, then to `eligible` at the next freeze. An intent's questions are only used once **at least 3 different contributors** have rows in it, so coordinate in the mission's GitHub discussion.

## 4. Evidence for your submission

Put these in your submission: the response JSON (received / accepted / duplicate / rejected), your contributor address, row counts per intent, and how you sourced and checked the references. If any material is protected, share it through the private review path rather than a public issue.
