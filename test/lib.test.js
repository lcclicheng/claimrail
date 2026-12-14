import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import {
  buildClaimLink, buildClaimants, canonicalAmount, describePredicate,
  evaluatePredicate, parseBalanceId, parseClaimLink, payerPredicate,
  recipientPredicate, stroopsToXlm, validateWindow, windowFromOffsets,
  xlmToStroops,
} from '../src/lib.js';

test('amount conversion: XLM <-> stroops', () => {
  assert.equal(xlmToStroops('1'), 10_000_000n);
  assert.equal(xlmToStroops('25'), 250_000_000n);
  assert.equal(xlmToStroops('0.0000001'), 1n);
  assert.equal(xlmToStroops('12.5'), 125_000_000n);
  assert.equal(stroopsToXlm(1n), '0.0000001');
  assert.equal(stroopsToXlm(125_000_000n), '12.5');
  assert.equal(stroopsToXlm(250_000_000n), '25');
  assert.equal(canonicalAmount('10.5000000'), '10.5');
});

test('amount conversion rejects bad input', () => {
  for (const bad of ['0', '0.0', '-5', '1.00000001', 'abc', '', '1e3', '.5', '1,000']) {
    assert.throws(() => xlmToStroops(bad), undefined, bad);
  }
  assert.throws(() => xlmToStroops(5));
});

test('window validation', () => {
  assert.deepEqual(validateWindow(100, 200), { unlockSec: 100, expirySec: 200 });
  assert.throws(() => validateWindow(200, 200));
  assert.throws(() => validateWindow(300, 200));
  assert.throws(() => validateWindow(0, 200));
  assert.throws(() => validateWindow(100.5, 200));
  assert.deepEqual(windowFromOffsets(1000, 0, 3600), { unlockSec: 1000, expirySec: 4600 });
  assert.throws(() => windowFromOffsets(1000, 3600, 3600));
  assert.throws(() => windowFromOffsets(1000, -1, 3600));
});

test('predicates build and differ by role', () => {
  const unlock = 1_800_000_000;
  const expiry = unlock + 7 * 24 * 3600;
  const recip = recipientPredicate(unlock, expiry).toXDR('base64');
  const payer = payerPredicate(unlock, expiry).toXDR('base64');
  assert.ok(recip.length > 0 && payer.length > 0);
  assert.notEqual(recip, payer);
  // Same inputs are deterministic; different expiry changes the predicate.
  assert.equal(recip, recipientPredicate(unlock, expiry).toXDR('base64'));
  assert.notEqual(recip, recipientPredicate(unlock, expiry + 1).toXDR('base64'));
  assert.throws(() => recipientPredicate(expiry, unlock));
});

test('buildClaimants: recipient first, payer second, distinct parties', () => {
  const payer = Keypair.random().publicKey();
  const recipient = Keypair.random().publicKey();
  const claimants = buildClaimants({ payer, recipient, unlockSec: 100, expirySec: 200 });
  assert.equal(claimants.length, 2);
  assert.equal(claimants[0].destination, recipient);
  assert.equal(claimants[1].destination, payer);
  assert.throws(() => buildClaimants({ payer, recipient: payer, unlockSec: 100, expirySec: 200 }));
  assert.throws(() => buildClaimants({ payer: 'nope', recipient, unlockSec: 100, expirySec: 200 }));
});

// Horizon predicate JSON for recipient window [2027-01-15T08:00Z, 2027-01-22T08:00Z)
const UNLOCK_ISO = '2027-01-15T08:00:00Z';
const EXPIRY_ISO = '2027-01-22T08:00:00Z';
const recipJson = { and: [{ not: { abs_before: UNLOCK_ISO } }, { abs_before: EXPIRY_ISO }] };
const payerJson = { not: { abs_before: EXPIRY_ISO } };
const sec = (iso) => Math.floor(Date.parse(iso) / 1000);

test('evaluatePredicate: recipient window opens at unlock, closes at expiry', () => {
  assert.equal(evaluatePredicate(recipJson, sec(UNLOCK_ISO) - 1), false);
  assert.equal(evaluatePredicate(recipJson, sec(UNLOCK_ISO)), true);
  assert.equal(evaluatePredicate(recipJson, sec(EXPIRY_ISO) - 1), true);
  assert.equal(evaluatePredicate(recipJson, sec(EXPIRY_ISO)), false);
});

test('evaluatePredicate: payer reclaim only from expiry', () => {
  assert.equal(evaluatePredicate(payerJson, sec(EXPIRY_ISO) - 1), false);
  assert.equal(evaluatePredicate(payerJson, sec(EXPIRY_ISO)), true);
  assert.equal(evaluatePredicate({ unconditional: true }, 0), true);
  assert.equal(evaluatePredicate({ rel_before: '3600' }, sec(UNLOCK_ISO)), null);
  assert.equal(evaluatePredicate(null, 0), null);
});

test('describePredicate renders windows readably', () => {
  assert.match(describePredicate(recipJson), /at or after 2027-01-15/);
  assert.match(describePredicate(recipJson), /before 2027-01-22/);
  assert.match(describePredicate(payerJson), /at or after 2027-01-22/);
  assert.match(describePredicate({ unconditional: true }), /unconditional/);
});

test('balance id parsing', () => {
  const id = 'a'.repeat(64);
  const full = '00000000' + id;
  assert.equal(parseBalanceId(id), full);
  assert.equal(parseBalanceId(full), full);
  assert.equal(parseBalanceId(id.toUpperCase()), full);
  assert.equal(parseBalanceId(`0x${id}`), full);
  for (const bad of ['', 'xyz', 'a'.repeat(63), 'g'.repeat(64), 42]) {
    assert.throws(() => parseBalanceId(bad));
  }
});

test('claim link round-trip and network guard', () => {
  const claimant = Keypair.random().publicKey();
  const id = 'b'.repeat(64);
  const link = buildClaimLink('https://example.com/app', { balanceId: id, claimant });
  const parsed = parseClaimLink(link);
  assert.deepEqual(parsed, { balanceId: '00000000' + id, claimant, network: 'testnet' });
  assert.throws(() => parseClaimLink('https://example.com/?balance=' + id + '&network=public'));
  assert.throws(() => buildClaimLink('https://example.com/', { balanceId: 'nope', claimant }));
});
