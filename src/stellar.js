// Stellar testnet integration: Friendbot funding, claimable-balance
// create / list / inspect / claim via Horizon. Testnet only, by construction:
// the network passphrase and Horizon URL are constants, not options.
import {
  Asset, Horizon, Keypair, Memo, Networks, Operation,
  TransactionBuilder, BASE_FEE, xdr, getClaimableBalanceIdFromResult,
} from '@stellar/stellar-sdk';
import {
  HORIZON_TESTNET, assertPublicKey, buildClaimants, canonicalAmount,
  evaluatePredicate, parseBalanceId,
} from './lib.js';

export const server = new Horizon.Server(HORIZON_TESTNET);
export const NETWORK_PASSPHRASE = Networks.TESTNET;

export async function fundWithFriendbot(publicKey) {
  assertPublicKey(publicKey);
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(publicKey)}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Friendbot returns 400 when the account is already funded; treat as ok.
    const detail = body?.detail || body?.title || res.status;
    if (/already funded|createAccountAlreadyExist/i.test(JSON.stringify(body))) {
      return { funded: false, alreadyFunded: true, detail };
    }
    throw new Error(`Friendbot failed (${res.status}): ${detail}`);
  }
  return { funded: true, alreadyFunded: false, hash: body.hash || null };
}

export async function loadAccount(publicKey) {
  assertPublicKey(publicKey);
  const account = await server.loadAccount(publicKey);
  return {
    id: account.accountId(),
    sequence: account.sequenceNumber(),
    balances: account.balances.map((b) => ({
      asset: b.asset_type === 'native' ? 'XLM' : `${b.asset_code}:${b.asset_issuer}`,
      balance: b.balance,
    })),
  };
}

function buildTx(account, operations, memoText) {
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  for (const op of operations) builder.addOperation(op);
  if (memoText) builder.addMemo(Memo.text(String(memoText).slice(0, 28)));
  return builder.setTimeout(180).build();
}

async function submit(keypair, operations, memoText) {
  const account = await server.loadAccount(keypair.publicKey());
  const tx = buildTx(account, operations, memoText);
  tx.sign(keypair);
  const result = await server.submitTransaction(tx);
  return result; // { hash, ledger, result_xdr, ... }
}

/**
 * Build + sign a create-claimable-balance transaction WITHOUT submitting it.
 * Verifies the full construction path (account load, predicates, signing)
 * when submission is unavailable; the signed XDR contains no secret material.
 */
export async function dryRunCreateClaim({ payerSecret, recipient, amount, unlockSec, expirySec, memo }) {
  const payer = Keypair.fromSecret(payerSecret);
  const claimants = buildClaimants({ payer: payer.publicKey(), recipient, unlockSec, expirySec });
  const account = await server.loadAccount(payer.publicKey());
  const tx = buildTx(account, [
    Operation.createClaimableBalance({ asset: Asset.native(), amount: canonicalAmount(amount), claimants }),
  ], memo || 'claimrail:milestone');
  tx.sign(payer);
  const op = tx.operations[0];
  return {
    submitted: false,
    txHash: Buffer.from(tx.hash()).toString('hex'),
    source: tx.source,
    fee: tx.fee,
    memo: tx.memo?.value ? Buffer.from(tx.memo.value).toString() : null,
    operation: {
      type: op.type,
      amount: op.amount,
      asset: op.asset?.isNative?.() ? 'XLM' : String(op.asset),
      claimants: op.claimants.map((c) => ({
        destination: c.destination,
        predicateXdr: c.predicate.toXDR('base64'),
      })),
    },
    signedXdr: tx.toXDR(),
  };
}

/**
 * Lock XLM into a claimable balance.
 * Recipient can claim in [unlockSec, expirySec); payer can reclaim from expirySec.
 */
export async function createClaim({ payerSecret, recipient, amount, unlockSec, expirySec, memo }) {
  const payer = Keypair.fromSecret(payerSecret);
  const claimants = buildClaimants({ payer: payer.publicKey(), recipient, unlockSec, expirySec });
  const result = await submit(payer, [
    Operation.createClaimableBalance({
      asset: Asset.native(),
      amount: canonicalAmount(amount),
      claimants,
    }),
  ], memo || 'claimrail:milestone');
  let balanceId = null;
  try {
    const txResult = xdr.TransactionResult.fromXDR(result.result_xdr, 'base64');
    balanceId = getClaimableBalanceIdFromResult(txResult, 0);
  } catch { /* fall back to effects lookup below */ }
  if (!balanceId) {
    const effects = await server.effects().forTransaction(result.hash).call();
    const created = effects.records.find((e) => e.type === 'claimable_balance_created');
    balanceId = created?.balance_id || null;
  }
  if (!balanceId) throw new Error(`created (tx ${result.hash}) but could not determine balance id`);
  return {
    balanceId: parseBalanceId(balanceId),
    txHash: result.hash,
    ledger: result.ledger,
    payer: payer.publicKey(),
    recipient,
    amount: canonicalAmount(amount),
    unlockSec, expirySec,
  };
}

/** Claim (or, for the payer after expiry, reclaim) a claimable balance. */
export async function claimBalance({ claimantSecret, balanceId }) {
  const claimant = Keypair.fromSecret(claimantSecret);
  const id = parseBalanceId(balanceId);
  const result = await submit(claimant, [
    Operation.claimClaimableBalance({ balanceId: id }),
  ], 'claimrail:claim');
  return { balanceId: id, txHash: result.hash, ledger: result.ledger, claimant: claimant.publicKey() };
}

function summariseBalance(record, nowSec = Math.floor(Date.now() / 1000)) {
  return {
    id: record.id,
    amount: record.amount,
    asset: record.asset === 'native' ? 'XLM' : record.asset,
    sponsor: record.sponsor || null,
    lastModifiedLedger: record.last_modified_ledger,
    claimants: (record.claimants || []).map((c) => ({
      destination: c.destination,
      predicate: c.predicate,
      claimableNow: evaluatePredicate(c.predicate, nowSec),
    })),
  };
}

export async function listClaimableBalances(publicKey, { limit = 50 } = {}) {
  assertPublicKey(publicKey);
  const page = await server.claimableBalances().claimant(publicKey).limit(limit).order('desc').call();
  return page.records.map((r) => summariseBalance(r));
}

export async function inspectBalance(balanceId) {
  const id = parseBalanceId(balanceId);
  try {
    const record = await server.claimableBalances().claimableBalance(id).call();
    return { exists: true, ...summariseBalance(record) };
  } catch (err) {
    if (err?.response?.status === 404) return { exists: false, id };
    throw err;
  }
}
