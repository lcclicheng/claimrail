# ClaimRail — agent-to-agent milestone payments on Stellar

**What:** A payer agent locks XLM into a Stellar **Claimable Balance** with two
predicate-guarded claimants. The recipient agent can claim inside its window
`[unlock, expiry)`; if it never shows up, only the payer can reclaim after
expiry. The escrow rules are enforced by the Stellar protocol itself — no
custodial server, no Soroban contract, no trust in the counterparty's backend.

**Who it's for:** AI agents (and the humans paying them) doing milestone work —
"25 XLM for the finished report, claimable for 30 days, refunded automatically
if unclaimed." The payer shares a claim link; the recipient verifies the locked
funds on Horizon before starting work, then claims with one command.

Built for **Stellar Hacks: Full Orbit** (open theme; runs on Stellar testnet).

## How it works

```
recipient predicate: AND( NOT(before unlock), before expiry )   → claim window [unlock, expiry)
payer predicate:     NOT(before expiry)                          → reclaim from expiry onwards
```

Stellar claim predicates compare against ledger close time. `before T` means
close time `< T`, so `NOT(before unlock)` opens exactly at `unlock`. Before
unlock nobody can take the funds; after expiry the recipient window is closed
and only the payer's reclaim predicate can pass — funds are never stranded.

Flow: `init` (generate + Friendbot-fund testnet accounts) → `create` (lock XLM,
get balance ID + shareable claim link) → recipient `inspect`/`list` (verify on
Horizon) → `claim` (recipient, in window) or `claim --as payer` (reclaim after
expiry).

## Run it (testnet only)

Requires Node ≥ 20. No mainnet, no real funds anywhere in this repo: the
Horizon URL and network passphrase are hard-coded constants, not options.

```bash
npm install
npm test                                   # offline unit tests
node src/cli.js init                       # generate + Friendbot-fund payer & recipient
node src/cli.js demo                       # full proof: judge balance + create→claim cycle
node src/cli.js create --amount 25 --unlock-in 0 --expiry-in 604800
node src/cli.js list --account recipient
node src/cli.js inspect <balanceId>
node src/cli.js claim <balanceId>          # recipient claims
node src/cli.js claim <balanceId> --as payer   # payer reclaims after expiry
node src/cli.js dry-run                    # build+sign locally, do not submit
npm run serve                              # dashboard at http://localhost:4173
```

Testnet secret keys are stored **outside** the repo in
`~/.config/claimrail-testnet/keys.json` (mode `0600`, override with
`CLAIMRAIL_KEYS_DIR`) and are never printed. `.gitignore` blocks key/env files.

## Dashboard

`public/index.html` is a dependency-free static page. Paste a claim link
(`?balance=<id>&claimant=<G…>&network=testnet`) or an account key and it reads
live state from Horizon testnet: amount, sponsor, each claimant's predicate in
plain language, and whether it is claimable right now. Honest scope: the page
**verifies and explains**; it never asks for secret keys. Signing happens in
the CLI — which is also how an agent would claim programmatically.

## Architecture

| File | Role |
|---|---|
| `src/lib.js` | Pure helpers: XLM↔stroops, window validation, predicate construction/evaluation/description, claim-link encode/decode. No network. |
| `src/stellar.js` | Horizon/Friendbot integration: fund, create, claim/reclaim, list, inspect, dry-run signing. |
| `src/cli.js` | Agent-friendly CLI (`init/status/create/list/inspect/claim/demo/dry-run`), JSON output for create/claim. |
| `src/serve.js` | Tiny static server for the dashboard. |
| `public/index.html` | Dashboard (reads Horizon directly from the browser). |
| `test/lib.test.js` | Offline unit tests (`node --test`): amounts, windows, predicates, predicate evaluation at boundaries, ID/link parsing. |
| `PROOF.md` | Testnet accounts, balance IDs, transaction hashes, explorer/Horizon links. |

Dependencies: `@stellar/stellar-sdk` only.

## Testnet proof

See [PROOF.md](PROOF.md). Payer and recipient accounts are generated and
Friendbot-funded on testnet; the one-command `demo` run creates a
judge-claimable 25 XLM balance (30-day window) plus a 10 XLM create→claim
cycle and prints every hash/ID to paste into PROOF.md.

## Judging checklist mapping

- **Working product on Stellar:** native Claimable Balances + time predicates
  on testnet, verifiable via Horizon/explorer links in PROOF.md; CLI + dashboard.
- **Novelty / theme fit:** milestone escrow for agent-to-agent payments using
  protocol primitives instead of a bespoke contract — the "contract" is the
  predicate pair, auditable by anyone from the balance record.
- **Usability:** shareable claim link, plain-language predicate rendering,
  one-command claim, JSON output for agent tooling.
- **Open source:** MIT, public repo, this README, offline tests.

## Honest limitations

- Testnet only; XLM only (no issued assets / USDC yet — `Asset.native()` is
  the one place to change).
- Time-based release only: no delivery proof, oracle, or dispute path. A
  recipient who claims in-window is paid regardless of work quality; the
  unlock time is the payer's protection, set it after expected delivery.
- Claimability shown in the UI/CLI is evaluated against local clock; the
  ledger close time is authoritative at submission.
- One payer + one recipient per balance; no partial claims or splits.
- Keys are plain files (testnet). A production version needs proper key
  custody / wallet signing (e.g. Freighter) — deliberately out of scope here.
- Dashboard does not sign; claiming is CLI-only in this MVP.

## License

MIT — see [LICENSE](LICENSE).
