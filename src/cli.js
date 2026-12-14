#!/usr/bin/env node
// ClaimRail CLI (Stellar testnet only).
//
//   node src/cli.js init                      generate + Friendbot-fund payer & recipient
//   node src/cli.js status                    show both accounts and XLM balances
//   node src/cli.js create --amount 25 --unlock-in 0 --expiry-in 604800 [--memo "..."]
//   node src/cli.js list [--account payer|recipient|<G...>] 
//   node src/cli.js inspect <balanceId>
//   node src/cli.js claim <balanceId> [--as recipient|payer]   (payer = reclaim after expiry)
//   node src/cli.js demo                      init + one judge-claimable balance + one created-and-claimed
//   node src/cli.js dry-run                   build+sign a create tx locally, do not submit
//
// Testnet secret keys live OUTSIDE the repo in ~/.config/claimrail-testnet/
// (override with CLAIMRAIL_KEYS_DIR), mode 0600, and are never printed.
import { Keypair } from '@stellar/stellar-sdk';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  buildClaimLink, describePredicate, explorerAccountUrl, explorerTxUrl,
  horizonBalanceUrl, windowFromOffsets,
} from './lib.js';
import {
  claimBalance, createClaim, dryRunCreateClaim, fundWithFriendbot, inspectBalance,
  listClaimableBalances, loadAccount,
} from './stellar.js';

const KEYS_DIR = process.env.CLAIMRAIL_KEYS_DIR || join(homedir(), '.config', 'claimrail-testnet');
const KEYS_FILE = join(KEYS_DIR, 'keys.json');
const UI_BASE = process.env.CLAIMRAIL_UI_URL || 'http://localhost:4173/';

function loadKeys({ create = false } = {}) {
  if (existsSync(KEYS_FILE)) return JSON.parse(readFileSync(KEYS_FILE, 'utf8'));
  if (!create) throw new Error(`no keys at ${KEYS_FILE}; run: node src/cli.js init`);
  mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
  const payer = Keypair.random();
  const recipient = Keypair.random();
  const keys = {
    network: 'testnet',
    payer: { publicKey: payer.publicKey(), secret: payer.secret() },
    recipient: { publicKey: recipient.publicKey(), secret: recipient.secret() },
  };
  writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2), { mode: 0o600 });
  chmodSync(KEYS_FILE, 0o600);
  return keys;
}

function arg(args, name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}

function printBalance(b) {
  console.log(`  balance ${b.id}`);
  console.log(`    amount ${b.amount} ${b.asset}  sponsor ${b.sponsor || '-'}`);
  for (const c of b.claimants) {
    console.log(`    claimant ${c.destination}`);
    console.log(`      predicate: ${describePredicate(c.predicate)}  claimableNow=${c.claimableNow}`);
  }
  console.log(`    horizon: ${horizonBalanceUrl(b.id)}`);
}

async function cmdInit() {
  const keys = loadKeys({ create: true });
  for (const role of ['payer', 'recipient']) {
    const r = await fundWithFriendbot(keys[role].publicKey);
    console.log(`${role}: ${keys[role].publicKey} (${r.alreadyFunded ? 'already funded' : 'funded via Friendbot'})`);
    console.log(`  ${explorerAccountUrl(keys[role].publicKey)}`);
  }
  console.log(`keys stored outside repo: ${KEYS_FILE} (0600, testnet only)`);
  return keys;
}

async function cmdStatus() {
  const keys = loadKeys();
  for (const role of ['payer', 'recipient']) {
    const acct = await loadAccount(keys[role].publicKey);
    console.log(`${role}: ${acct.id}`);
    for (const b of acct.balances) console.log(`  ${b.balance} ${b.asset}`);
  }
}

async function cmdCreate(args) {
  const keys = loadKeys();
  const amount = arg(args, 'amount', '10');
  const unlockIn = Number(arg(args, 'unlock-in', '0'));
  const expiryIn = Number(arg(args, 'expiry-in', String(7 * 24 * 3600)));
  const now = Math.floor(Date.now() / 1000);
  const { unlockSec, expirySec } = windowFromOffsets(now, unlockIn, expiryIn);
  const created = await createClaim({
    payerSecret: keys.payer.secret,
    recipient: keys.recipient.publicKey,
    amount, unlockSec, expirySec,
    memo: arg(args, 'memo', 'claimrail:milestone'),
  });
  console.log(JSON.stringify({
    ...created,
    unlockIso: new Date(unlockSec * 1000).toISOString(),
    expiryIso: new Date(expirySec * 1000).toISOString(),
    txUrl: explorerTxUrl(created.txHash),
    horizonUrl: horizonBalanceUrl(created.balanceId),
    claimLink: buildClaimLink(UI_BASE, { balanceId: created.balanceId, claimant: created.recipient }),
  }, null, 2));
  return created;
}

async function cmdList(args) {
  const keys = loadKeys();
  const which = arg(args, 'account', 'recipient');
  const publicKey = keys[which]?.publicKey || which;
  const balances = await listClaimableBalances(publicKey);
  console.log(`${balances.length} claimable balance(s) for ${publicKey}`);
  balances.forEach(printBalance);
}

async function cmdInspect(args) {
  const id = args.find((a) => !a.startsWith('--'));
  if (!id) throw new Error('usage: inspect <balanceId>');
  const b = await inspectBalance(id);
  if (!b.exists) { console.log(`balance ${b.id}: not found (already claimed/reclaimed, or never existed)`); return b; }
  printBalance(b);
  return b;
}

async function cmdClaim(args) {
  const keys = loadKeys();
  const id = args.find((a) => !a.startsWith('--'));
  const as = arg(args, 'as', 'recipient');
  if (!id || !keys[as]) throw new Error('usage: claim <balanceId> [--as recipient|payer]');
  const claimed = await claimBalance({ claimantSecret: keys[as].secret, balanceId: id });
  console.log(JSON.stringify({ ...claimed, as, txUrl: explorerTxUrl(claimed.txHash) }, null, 2));
  return claimed;
}

/** End-to-end proof run: fund, leave one balance claimable, create+claim another. */
async function cmdDemo() {
  const keys = await cmdInit();
  console.log('\n[1/2] milestone for judges: 25 XLM, claimable now, payer reclaim after 30 days');
  const judge = await createClaim({
    payerSecret: keys.payer.secret, recipient: keys.recipient.publicKey,
    amount: '25', memo: 'claimrail:judge-demo',
    ...windowFromOffsets(Math.floor(Date.now() / 1000), 0, 30 * 24 * 3600),
  });
  console.log(JSON.stringify({
    ...judge, txUrl: explorerTxUrl(judge.txHash), horizonUrl: horizonBalanceUrl(judge.balanceId),
    claimLink: buildClaimLink(UI_BASE, { balanceId: judge.balanceId, claimant: judge.recipient }),
  }, null, 2));

  console.log('\n[2/2] full cycle: 10 XLM created, then claimed by recipient');
  const cycle = await createClaim({
    payerSecret: keys.payer.secret, recipient: keys.recipient.publicKey,
    amount: '10', memo: 'claimrail:full-cycle',
    ...windowFromOffsets(Math.floor(Date.now() / 1000), 0, 24 * 3600),
  });
  console.log(`created ${cycle.balanceId} tx ${cycle.txHash}`);
  const claimed = await claimBalance({ claimantSecret: keys.recipient.secret, balanceId: cycle.balanceId });
  console.log(JSON.stringify({
    created: { ...cycle, txUrl: explorerTxUrl(cycle.txHash) },
    claimed: { ...claimed, txUrl: explorerTxUrl(claimed.txHash) },
  }, null, 2));
  await cmdStatus();
  return { judge, cycle, claimed };
}

const [command, ...args] = process.argv.slice(2);
async function cmdDryRun(args) {
  const keys = loadKeys();
  const now = Math.floor(Date.now() / 1000);
  const { unlockSec, expirySec } = windowFromOffsets(now, Number(arg(args, 'unlock-in', '0')), Number(arg(args, 'expiry-in', String(30 * 24 * 3600))));
  const out = await dryRunCreateClaim({
    payerSecret: keys.payer.secret, recipient: keys.recipient.publicKey,
    amount: arg(args, 'amount', '25'), unlockSec, expirySec, memo: 'claimrail:dry-run',
  });
  console.log(JSON.stringify({ ...out, signedXdr: out.signedXdr.slice(0, 60) + '…(truncated)' }, null, 2));
}

const commands = { init: cmdInit, status: cmdStatus, create: cmdCreate, list: cmdList, inspect: cmdInspect, claim: cmdClaim, demo: cmdDemo, 'dry-run': cmdDryRun };
if (!commands[command]) {
  console.log('usage: node src/cli.js <init|status|create|list|inspect|claim|demo|dry-run> [options]');
  process.exit(command ? 1 : 0);
}
commands[command](args).catch((err) => {
  const detail = err?.response?.data ? JSON.stringify(err.response.data) : '';
  console.error(`error: ${err.message}${detail ? `\n${detail}` : ''}`);
  process.exit(1);
});
