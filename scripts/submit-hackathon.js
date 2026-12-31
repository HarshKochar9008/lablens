#!/usr/bin/env node
// Submit the LabLens entry to the Anjoman Telegraph S2P2 hackathon via the signed API.
// Docs: https://anjoman.ai/docs/using/hackathon-submission-api
//
// DRY RUN BY DEFAULT: prints the exact signed message + body and does NOT POST.
// Add --send to actually file the entry. Add --list to list this wallet's entries.
//
// Required env (never commit these; set them in your shell only):
//   HACKATHON_PRIVATE_KEY   0x... testnet wallet that REGISTERED the miners (same wallet signed in to anjoman.ai)
//   HACKATHON_CONTACT_NAME  your name
//   HACKATHON_CONTACT_EMAIL valid email
//   HACKATHON_DISCORD       your discord username
// Optional env:
//   ITEM_ID     registration id used as the signed "Item" (default 6476, lablens-trials, the #1-ranked miner)
//   API_BASE    default https://backend.telegraphprotocol.com
//   ACCOUNT     override the Account wallet address (default: derived from the private key)
//
// Examples:
//   node scripts/submit-hackathon.js             # dry run: review message + body
//   node scripts/submit-hackathon.js --send      # actually submit
//   node scripts/submit-hackathon.js --list      # list your API entries
//   node scripts/submit-hackathon.js --withdraw <id>   # withdraw an entry, then you can re-submit

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';

const __dir = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const has = f => argv.includes(f);
const val = f => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };

const API_BASE = (process.env.API_BASE || 'https://backend.telegraphprotocol.com').replace(/\/$/, '');
const ITEM_ID = String(process.env.ITEM_ID || '6476');
const SEND = has('--send');
const LIST = has('--list');
const WITHDRAW_ID = has('--withdraw') ? val('--withdraw') : undefined;

const KEY = process.env.HACKATHON_PRIVATE_KEY;
if (!KEY || !/^0x[0-9a-fA-F]{64}$/.test(KEY)) {
  fail('Set HACKATHON_PRIVATE_KEY to the 0x… testnet key of the wallet that registered the miners (shell env only, never commit).');
}
const account = privateKeyToAccount(KEY);
const ACCOUNT = process.env.ACCOUNT || account.address;

function fail(msg) { console.error('ERROR: ' + msg); process.exit(1); }
function nowIssued() { return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'); }
async function sign(lines) { return account.signMessage({ message: lines.join('\n') }); }

async function post(path, body) {
  const res = await fetch(API_BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}

// ---- withdraw ---------------------------------------------------------------
if (WITHDRAW_ID) {
  const lines = ['Telegraph Hackathon S2P2', 'Action: withdraw', 'Track: MINER', `Item: ${ITEM_ID}`, `Account: ${ACCOUNT}`, `Issued: ${nowIssued()}`];
  const signature = await sign(lines);
  if (!SEND) { console.log('[dry run] withdraw message:\n' + lines.join('\n') + `\n\nWould DELETE ${API_BASE}/hackathon/signed/submissions/${WITHDRAW_ID}. Add --send.`); process.exit(0); }
  const res = await fetch(`${API_BASE}/hackathon/signed/submissions/${WITHDRAW_ID}`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: lines.join('\n'), signature }),
  });
  console.log('withdraw status', res.status, res.status === 204 ? 'OK' : await res.text());
  process.exit(res.status === 204 ? 0 : 1);
}

// ---- list -------------------------------------------------------------------
if (LIST) {
  const lines = ['Telegraph Hackathon S2P2', 'Action: list', `Issued: ${nowIssued()}`];
  const signature = await sign(lines);
  const { status, body } = await post('/hackathon/signed/submissions/list', { message: lines.join('\n'), signature });
  console.log('list status', status);
  console.log(JSON.stringify(body, null, 2));
  process.exit(status >= 400 ? 1 : 0);
}

// ---- submit -----------------------------------------------------------------
const sub = JSON.parse(readFileSync(join(__dir, '..', 'submission', 'submission.json'), 'utf8'));
delete sub._comment;

const contactName = process.env.HACKATHON_CONTACT_NAME;
const contactEmail = process.env.HACKATHON_CONTACT_EMAIL;
const discordUsername = process.env.HACKATHON_DISCORD;
if (!contactName || !contactEmail || !discordUsername) fail('Set HACKATHON_CONTACT_NAME, HACKATHON_CONTACT_EMAIL and HACKATHON_DISCORD.');
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactEmail)) fail('HACKATHON_CONTACT_EMAIL is not a valid email.');

// Validate limits from the docs: each text answer <=4000, each link <=500, details total <=20000.
for (const k of ['publicSummary', 'howToRun', 'evidence']) {
  if (!sub[k] || !sub[k].trim()) fail(`submission.json is missing ${k}`);
  if (sub[k].length > 4000) fail(`${k} is ${sub[k].length} chars (max 4000)`);
}
for (const [k, v] of Object.entries(sub.details || {})) {
  if (typeof v !== 'string' || !v.trim()) fail(`details.${k} must be a non-empty string`);
  if (v.length > 4000) fail(`details.${k} is ${v.length} chars (max 4000)`);
}
if (!sub.details?.pairs) fail('details.pairs is required for a MINER submission');
if (!sub.details?.mcp) fail('details.mcp is required for a MINER submission');
const detailsLen = JSON.stringify(sub.details).length;
if (detailsLen > 20000) fail(`details total is ${detailsLen} chars (max 20000)`);
for (const k of ['githubUrl', 'accessUrl', 'liveUrl', 'demoUrl']) {
  if (sub[k] && (sub[k].length > 500 || !sub[k].startsWith('https://'))) fail(`${k} must be an https:// link <=500 chars`);
}

const lines = ['Telegraph Hackathon S2P2', 'Action: submit', 'Track: MINER', `Item: ${ITEM_ID}`, `Account: ${ACCOUNT}`, `Issued: ${nowIssued()}`];
const message = lines.join('\n');
const signature = await sign(lines);
const body = { ...sub, contactName, contactEmail, discordUsername, message, signature };

console.log('--- signed message ---');
console.log(message);
console.log('\n--- wallet ---');
console.log('account (from key):', account.address, process.env.ACCOUNT ? `(overridden to ${ACCOUNT})` : '');
console.log('item:', ITEM_ID, '| track: MINER | missions:', sub.missions.join(','));
console.log('\n--- body summary ---');
console.log('projectName:', sub.projectName, '| github:', sub.githubUrl, '| access:', sub.accessUrl);
console.log('publicSummary', sub.publicSummary.length, '| howToRun', sub.howToRun.length, '| evidence', sub.evidence.length, '| details total', detailsLen, 'chars');
console.log('contacts:', contactName, '/', contactEmail, '/', discordUsername);

if (!SEND) {
  console.log(`\n[dry run] Nothing sent. Review above, then re-run with --send to POST to ${API_BASE}/hackathon/signed/submissions`);
  console.log('Tip: the signing wallet MUST be the one that registered the miners, and must have signed in to anjoman.ai at least once.');
  process.exit(0);
}

const { status, body: resp } = await post('/hackathon/signed/submissions', body);
console.log('\n--- response ---');
console.log('status', status);
console.log(JSON.stringify(resp, null, 2));
if (status >= 400) {
  if (status === 409) console.log('\n409 = this item is already submitted. Withdraw it first (--withdraw <id>) or edit it, then retry.');
  process.exit(1);
}
console.log('\nSubmitted. Save the entry id above. Verify with: node scripts/submit-hackathon.js --list');
