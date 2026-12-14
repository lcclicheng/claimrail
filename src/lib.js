// ClaimRail pure helpers: amounts, time windows, predicates, claim links.
// No network access in this module, so everything here is unit-testable offline.
import { Claimant, StrKey } from '@stellar/stellar-sdk';

export const STROOPS_PER_XLM = 10_000_000n;
export const HORIZON_TESTNET = 'https://horizon-testnet.stellar.org';
export const EXPLORER_TESTNET = 'https://stellar.expert/explorer/testnet';

/** Parse a decimal XLM string ("12", "12.5", "0.0000001") into stroops (BigInt). */
export function xlmToStroops(amount) {
  if (typeof amount !== 'string') throw new TypeError('amount must be a string');
  const s = amount.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(s)) {
    throw new RangeError(`invalid XLM amount "${amount}": use a positive decimal with at most 7 decimal places`);
  }
  const [whole, frac = ''] = s.split('.');
  const stroops = BigInt(whole) * STROOPS_PER_XLM + BigInt(frac.padEnd(7, '0') || '0');
  if (stroops <= 0n) throw new RangeError('amount must be greater than zero');
  return stroops;
}

/** Format stroops (BigInt or integer string) as a trimmed decimal XLM string. */
export function stroopsToXlm(stroops) {
  const v = BigInt(stroops);
  if (v < 0n) throw new RangeError('stroops must not be negative');
  const whole = v / STROOPS_PER_XLM;
  const frac = (v % STROOPS_PER_XLM).toString().padStart(7, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Normalise an amount string to Stellar's canonical 7-decimal form. */
export function canonicalAmount(amount) {
  return stroopsToXlm(xlmToStroops(amount));
}

export function isValidPublicKey(key) {
  return typeof key === 'string' && StrKey.isValidEd25519PublicKey(key);
}

export function assertPublicKey(key, label = 'public key') {
  if (!isValidPublicKey(key)) throw new RangeError(`invalid ${label}: ${key}`);
  return key;
}

/** Claimable balance IDs are 32-byte hashes (64 hex). The SDK result XDR
 * prefixes them with the 4-byte balance type (00000000 = native), giving
 * 72 hex chars; Horizon accepts the full 72-char form. Normalize to that. */
export function parseBalanceId(id) {
  if (typeof id !== 'string') throw new TypeError('balance id must be a string');
  let s = id.trim().toLowerCase().replace(/^0x/, '');
  if (/^[0-9a-f]{64}$/.test(s)) s = '00000000' + s;
  if (!/^00000000[0-9a-f]{64}$/.test(s)) throw new RangeError(`invalid claimable balance id: ${id}`);
  return s;
}

export function isBalanceId(id) {
  try { parseBalanceId(id); return true; } catch { return false; }
}

/**
 * Validate a milestone window. unlock may be in the past (immediately
 * claimable); expiry must be after unlock. Both are unix seconds.
 */
export function validateWindow(unlockSec, expirySec) {
  for (const [name, v] of [['unlock', unlockSec], ['expiry', expirySec]]) {
    if (!Number.isInteger(v) || v <= 0) throw new RangeError(`${name} must be a positive unix timestamp (seconds)`);
  }
  if (expirySec <= unlockSec) throw new RangeError('expiry must be after unlock');
  return { unlockSec, expirySec };
}

/** Parse "--unlock-in 60" / "--expiry-in 86400" style offsets against now. */
export function windowFromOffsets(nowSec, unlockInSec, expiryInSec) {
  if (!Number.isInteger(nowSec)) throw new RangeError('now must be unix seconds');
  if (!Number.isInteger(unlockInSec) || unlockInSec < 0) throw new RangeError('unlock offset must be >= 0 seconds');
  if (!Number.isInteger(expiryInSec) || expiryInSec <= unlockInSec) {
    throw new RangeError('expiry offset must be greater than unlock offset');
  }
  return validateWindow(nowSec + unlockInSec, nowSec + expiryInSec);
}

/**
 * Recipient predicate: claimable in [unlock, expiry).
 *   AND( NOT(before unlock), before expiry )
 * "before T" means ledger close time < T, so NOT(before unlock) opens at unlock.
 */
export function recipientPredicate(unlockSec, expirySec) {
  validateWindow(unlockSec, expirySec);
  return Claimant.predicateAnd(
    Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(String(unlockSec))),
    Claimant.predicateBeforeAbsoluteTime(String(expirySec)),
  );
}

/** Payer predicate: reclaimable from expiry onwards. NOT(before expiry). */
export function payerPredicate(unlockSec, expirySec) {
  validateWindow(unlockSec, expirySec);
  return Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(String(expirySec)));
}

export function buildClaimants({ payer, recipient, unlockSec, expirySec }) {
  assertPublicKey(payer, 'payer public key');
  assertPublicKey(recipient, 'recipient public key');
  if (payer === recipient) throw new RangeError('payer and recipient must differ (a milestone needs two parties)');
  return [
    new Claimant(recipient, recipientPredicate(unlockSec, expirySec)),
    new Claimant(payer, payerPredicate(unlockSec, expirySec)),
  ];
}

/**
 * Evaluate a Horizon predicate JSON object at a given unix time.
 * Horizon shapes: {unconditional:true} | {abs_before:"<iso>"} |
 * {rel_before:"<seconds>"} | {and:[...]} | {or:[...]} | {not:{...}}.
 * rel_before depends on balance creation time, which Horizon does not put in
 * the predicate itself, so it evaluates to null (unknown) here.
 * Returns true / false / null(unknown).
 */
export function evaluatePredicate(pred, nowSec) {
  if (!pred || typeof pred !== 'object') return null;
  if (pred.unconditional) return true;
  if (pred.abs_before) return nowSec < Math.floor(Date.parse(pred.abs_before) / 1000);
  if (pred.rel_before !== undefined) return null;
  if (Array.isArray(pred.and)) {
    const rs = pred.and.map((p) => evaluatePredicate(p, nowSec));
    if (rs.includes(false)) return false;
    return rs.includes(null) ? null : true;
  }
  if (Array.isArray(pred.or)) {
    const rs = pred.or.map((p) => evaluatePredicate(p, nowSec));
    if (rs.includes(true)) return true;
    return rs.includes(null) ? null : false;
  }
  if (pred.not) {
    const r = evaluatePredicate(pred.not, nowSec);
    return r === null ? null : !r;
  }
  return null;
}

/** Human-readable rendering of a Horizon predicate JSON object. */
export function describePredicate(pred) {
  if (!pred || typeof pred !== 'object') return 'unknown predicate';
  if (pred.unconditional) return 'any time (unconditional)';
  if (pred.abs_before) return `before ${pred.abs_before}`;
  if (pred.rel_before !== undefined) return `within ${pred.rel_before}s of creation`;
  if (Array.isArray(pred.and)) return pred.and.map(describePredicate).join(' AND ');
  if (Array.isArray(pred.or)) return pred.or.map(describePredicate).join(' OR ');
  if (pred.not) {
    const inner = pred.not;
    if (inner.abs_before) return `at or after ${inner.abs_before}`;
    return `NOT (${describePredicate(inner)})`;
  }
  return JSON.stringify(pred);
}

/** Shareable claim link: everything a recipient agent needs to find the funds. */
export function buildClaimLink(baseUrl, { balanceId, claimant }) {
  const url = new URL(baseUrl);
  url.searchParams.set('balance', parseBalanceId(balanceId));
  if (claimant) url.searchParams.set('claimant', assertPublicKey(claimant, 'claimant public key'));
  url.searchParams.set('network', 'testnet');
  return url.toString();
}

export function parseClaimLink(link) {
  const url = new URL(link);
  const balance = url.searchParams.get('balance');
  const claimant = url.searchParams.get('claimant');
  const network = url.searchParams.get('network') || 'testnet';
  if (network !== 'testnet') throw new RangeError(`unsupported network "${network}": ClaimRail MVP is testnet-only`);
  return {
    balanceId: balance ? parseBalanceId(balance) : null,
    claimant: claimant ? assertPublicKey(claimant, 'claimant public key') : null,
    network,
  };
}

export function explorerTxUrl(hash) {
  if (!/^[0-9a-f]{64}$/i.test(hash || '')) throw new RangeError(`invalid tx hash: ${hash}`);
  return `${EXPLORER_TESTNET}/tx/${hash.toLowerCase()}`;
}

export function explorerAccountUrl(publicKey) {
  return `${EXPLORER_TESTNET}/account/${assertPublicKey(publicKey)}`;
}

export function horizonBalanceUrl(balanceId) {
  return `${HORIZON_TESTNET}/claimable_balances/${parseBalanceId(balanceId)}`;
}
