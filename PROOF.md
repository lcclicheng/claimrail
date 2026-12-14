# ClaimRail testnet proof

Network: Stellar **testnet** (`https://horizon-testnet.stellar.org`).
No mainnet, no real funds. Secret keys are not in this repo (stored outside
it, mode 0600); only public keys, balance IDs and tx hashes appear here.

## Accounts (generated + Friendbot-funded, verified 2026-12-14)

| Role | Public key | Balance at funding | Explorer |
|---|---|---|---|
| Payer | `GDY5KJ2JN7Q2FRHF2TKOABJYGV7KPWO33PHD3FFHJSEYUP4LK7UIIEWX` | 10,000 XLM | https://stellar.expert/explorer/testnet/account/GDY5KJ2JN7Q2FRHF2TKOABJYGV7KPWO33PHD3FFHJSEYUP4LK7UIIEWX |
| Recipient | `GC4FSDLSFVBGDSSFFEGFVUVFO7FERACQVYOFB7AUOPZVFV7GNAOUCXK2` | 10,000 XLM | https://stellar.expert/explorer/testnet/account/GC4FSDLSFVBGDSSFFEGFVUVFO7FERACQVYOFB7AUOPZVFV7GNAOUCXK2 |

Verified live from this build session: `node src/cli.js status` shows both
accounts at 10,000.0000000 XLM; `node src/cli.js list --account recipient`
queries Horizon successfully (0 balances before the demo run);
`node src/cli.js dry-run --amount 25` builds and signs a valid
create-claimable-balance transaction locally (both predicate claimants
present) without submitting.

## Claimable balances & transactions — DONE 2026-12-14

Demo run completed on the owner's machine (`npm run demo`), testnet only.

| Item | Balance ID | Create tx | Claim tx |
|---|---|---|---|
| Judge milestone (25 XLM, claimable now, payer reclaim after 30 days) | `0000000037787a6e899a12ff494cd99df77fc325ba55daa7116a6d607f51d592b9aa1d52` | `f44115d209c2f9a6c510bffa1445dcaeea6d69a92741734030977a1b724b3824` (ledger 6242052) | — (left claimable for judges) |
| Full cycle (10 XLM, created then claimed by recipient) | `00000000a0c84ce5131c359f3012f237ed51c0e1c2c4fccf5db4a7d9e110a50106f152c6` | `efd564dd08396f0558503f3608b41e009a81b1fbc462cdbf3f447a6310be4659` (ledger 6242053) | `47441b8cb1199fb914387ae9adc83d381a878c7daeba771c0f4e1b13b84cf473` (ledger 6242054) |

Explorer: `https://stellar.expert/explorer/testnet/tx/<hash>` ·
Horizon: `https://horizon-testnet.stellar.org/claimable_balances/<id>`
