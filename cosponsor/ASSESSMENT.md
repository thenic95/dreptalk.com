# CoSponsor rehearsal assessment

**Release status remains blocked.** These results cover a local implementation of a single Preprod Info Action. Public Preprod evidence, actual Eternl and Lace versions, a clean tested release commit and independent review remain outstanding. There are no mainnet credentials or deployment steps in the pilot.

## Reproducing the reference

The reference is [Sundae Labs CoSponsor at 91759bff](https://github.com/SundaeSwap-finance/cosponsor-contracts/tree/91759bff0433092c871decca6a000f04528c27c5), including `@sundaeswap/cosponsor-sdk` 0.0.9 in `offchain/`. The [machine-readable baseline](evidence/upstream.json) gives the full commit, original lockfile digests, dependency resolutions, compiler, both sets of template hashes, tests and license-file digests. Nothing from its deployment scripts or configuration is run.

Use Aiken `v1.1.17+c3a7fba`, Bun `1.2.22` and Node with npm (tested with Node 26.15.1 and npm 11.21.3). Run the following in a disposable development environment from the repository root. The helper archives exact revisions in fresh directories. It never writes to the input repositories.

```sh
work=$(mktemp -d)
git clone https://github.com/SundaeSwap-finance/cosponsor-contracts "$work/contracts"
git clone https://github.com/SundaeSwap-finance/uplc-node "$work/uplc"
bash scripts/cosponsor/upstream.sh "$work/contracts" "$work/uplc"
```

1. The unmodified checkout passed `aiken fmt --check`. Both `aiken check -D` and `aiken build` failed compiling `aiken-lang/fuzz#main`. The moving dependency observed at `4624a796376b78a8b84257e2eded0cd313220a0e` imports `cardano/assets.Assets` with stdlib `v2.2.0`. The lock records a moving branch and etag. A future fresh fetch can behave differently. The helper preserves both statuses even when this phase fails.
2. In a separate comparison tree only the fuzz dependency was pinned to `v2.2.0` (revision `06874926ec70747f3fc4e2b9364ee9e1393441cc`). The seven original properties passed, seed 3790695577. Silent and verbose builds differ. The verbose blueprint matched the upstream committed bytes exactly. Git archive and recursive comparisons keep validator and test sources unchanged. The comparison does not repair the original failure.
3. The upstream npm lock was out of sync. Frozen Bun installation stalled in this environment. The helper verifies the committed Bun lock digest, extracts its dependency tarballs through npm's integrity-checking pacote, and archives [the pinned uplc-node source](https://github.com/SundaeSwap-finance/uplc-node/tree/2d99037a215950b46a47a13eb69a12190cb25836). It does not update either dependency lock. Prettier, `bun run build` and the unchanged `bun test` suite passed with 165 tests in 22 files and 322 expectations.
4. The upstream root and SDK have MIT license files. The [original notice](LICENSE) is preserved. Its Aiken manifest and blueprint declare Apache-2.0. Clarify this discrepancy with the authors before upstream redistribution. Blaze's packages ship an Apache-2.0 license text, the SDK's JavaScript Merkle Patricia Forestry package declares MPL-2.0 and the pinned uplc-node package lacks a verified license. These packages are confined to comparison. The [upstream UI checklist](https://github.com/SundaeSwap-finance/cosponsor-ui/blob/2ec670ecb88cbf1ab8518e9103b520519d5223b2/TODO.md) is a reference. No license grant was verified there and no UI code was copied. The DRepTalk app retains its existing Apache license. The separate pilot Aiken sources retain the CoSponsor MIT notice. See [runtime and compiler dependencies](evidence/dependencies.json), the full [npm lock](../package-lock.json) and the generated recovery manifest and bundled notices. The selected dependencies and notices have been inspected. This is not a legal opinion or a comprehensive license audit of the host app.

## Why this has a separate script and SDK

The [upstream validator](https://github.com/SundaeSwap-finance/cosponsor-contracts/blob/91759bff0433092c871decca6a000f04528c27c5/validators/cosponsor.ak), [calculation library](https://github.com/SundaeSwap-finance/cosponsor-contracts/blob/91759bff0433092c871decca6a000f04528c27c5/lib/calculation/cosponsor.ak) and [conversion code](https://github.com/SundaeSwap-finance/cosponsor-contracts/blob/91759bff0433092c871decca6a000f04528c27c5/lib/calculation/conversion.ak) do not meet the pilot contract. These are deployment blockers for the reference version. DRepTalk's gated pilot uses a different parameterized Plutus V3 validator and transaction format. No upstream receipt or deployment is accepted.

| Requirement | Reference behavior and gap | Pilot enforcement |
| --- | --- | --- |
| T01 exact proposal | `metadata_validation` prefixes nine map entries (`a9`) but appends ten, including proposals. Conversion and raw collateral fragments give no reproducible canonical submission here. V3's proposal context omits the anchor. | [body.ak](lib/body.ak) reconstructs the complete restricted ten-field Conway body with typed collateral fields, the exact Info Action, return script, URL, hash and network ID 0. Its digest must be the ledger transaction ID. An inline 32-byte integrity field carries body field 11 without a circular redeemer. |
| T02 principal, ownership and isolation | Minted upstream receipt tokens can move. A person holding a public receipt file has no special identity status. The reference does not bind repayment to the pilot's original payment key. | One unique policy, empty-name state NFT, opening seed and datum per snapshot. [pool.ak](lib/pool.ak) requires a pledge signatory, keeps one full address per key and rejects excess, dust remainders and overflow. No receipt asset or transferable claim token is minted. |
| T03 exact funding, only once | `propose` handles deposits at or below target with the same no-leftover branch. It does not enforce the required exact aggregate and shared submission deadline. | [campaign.ak](validators/campaign.ak) consumes one authenticated state, requires exact funding, an exclusive deadline and exactly one frozen proposal. Pledge, submission and repayment compete for the same UTxO. The ledger checks the actual protocol deposit. The builder rechecks target, lifetime and that the current epoch is one of the three from the opening. |
| T04 no submission | The upstream state and expiry proof do not implement a permissionless refund at one fixed cutoff in both funding cases. | The lower validity bound must reach the cutoff for a funding refund. Both underfunded and full rounds use the same path. No pre-cutoff exit, proposer approval, pause or rollover. |
| T05 returned deposits | Shared withdrawal accounting and `redeem` token-burn buckets, including the empty-name bucket, do not provide the required dedicated campaign return and payout binding. | The script credential is registered at mint. Withdrawal invokes the same validator and must consume the unique submitted state. After the time guard a full credited balance goes to the same script. A payment must have a dedicated ADA output per selected key in credit order. Change is excluded. The immutable remainder stays at the script. |
| T06 invariants | Passing the reference properties and SDK tests does not establish the pilot rules. | New positive and adversarial [properties](lib/pool.test.ak), phase-two CBOR cases and isolated [mutation test](../scripts/cosponsor/mutation.mjs) cover preservation, ordering, double payment, alternate destinations and campaign isolation. |
| T07 outage recovery | No verified reference path for this campaign ID, script, wallet policy and deadline. | Browser signing checks both live wallet inputs, current script, preview and payment signatures. [Independent recovery](RECOVERY.md) uses Kupo and Ogmios or a node with a campaign-only export. D1 and the hosted evaluator are optional for recovery. |
| T08 bounds and release | No imported UI limit or transaction estimate qualifies the pilot. | [The measurement program](../scripts/cosponsor/measure.mjs) evaluates all 100 funding steps and up to 30 recipients per transaction. On failure each credit remains individually payable. Public wallet limits and hosted service quotas still need measurement. |

The upstream [per-campaign design under review](https://github.com/SundaeSwap-finance/cosponsor-contracts/blob/e40990fee650af42215d5d6a59d0723bee476709/DESIGN-per-campaign-instantiation.md) informed the isolation choice. Matching just the script-visible proposal context would omit the anchor. The pilot commits to the target, epochs, schedule, draft slug, immutable metadata, network, version, action and seed in deterministic schema order, then applies these parameters to the compiled template. The applied script hash is the campaign ID, minting policy, script credential and return credential. The proposal's return field is derived after applying the parameters. A change to any bound value gives a different script.

The [ledger design](https://cips.cardano.org/cip/CIP-1694) and the observed registration, action and reward states inform this implementation. The validator cannot inspect chain magic, current protocol parameters or the origin of funds within a reward balance. Network ID 0 denotes testnets collectively. The public builder fixes magic 1 and verifies live Preprod data. The [CIP-142](https://cips.cardano.org/cip/CIP-0142) extension is requested when advertised. If absent, the wallet must still report testnet and both specific spendable UTxOs must match the Preprod source. Standalone recovery verifies the node genesis. The collection time guard assumes the frozen ledger lifetime and epoch schedule. A withdrawal proves sufficient available balance at that credential. The separate public evidence check additionally requires a ledger proposal refund for the expected epoch and amount. Re-review these assumptions on any ledger or parameter change.

## Local evidence and limits

The [snapshot tip](evidence/tip.json) and [parameters](evidence/preprod.json) were read from Preprod Koios at epoch 333, slot 142253740. The recorded deposit is 1,000,000,000 lovelace. These files are static test inputs. Opening and submitting use live parameters. The V3 template hash is `0ee75d7ec3c756efaf1ad951886b18c35ce5ac8bc3821f56828b74fa`. Applied hashes vary by campaign.

| Native isolated ledger campaign | Credited | Paid | Settlement |
| --- | ---: | ---: | --- |
| Submitted, expired and returned | 1,000 tADA | 1,000 tADA | Eight keys, two individual claims and batches of two and four |
| Fully funded, deadline passed | 1,000 tADA | 1,000 tADA | Two individual refunds |
| Underfunded, deadline passed | 255 tADA | 255 tADA | Two individual refunds |

[Local evidence](evidence/local.json) records the snapshots, IDs, confirmed procedure, script credential, fees, budgets, payout checks, stale competitors and settlement. It uses a native disposable ledger with an accelerated expiration. Its test-only CLI child uses magic 42 and a different clock. The distributable file only accepts Preprod. The individual recovery transactions use separate Node processes and node/indexer reads. The test checks the actual ledger's payout UTxOs. Thirty-three tADA of state reserve and two tADA of registration per opening remain locked separately. Wallet setup splits are outside the campaign totals. The injected finalized and expired balance cases in TypeScript are simulations. The native Info Action exercised expiry. None of these are public Preprod transaction IDs.

[Preprod evaluation](evidence/preprod-evaluation.json) used the public Koios evaluator with six unsigned examples at slot 142253792 on 22 December 2026. Creation, the 100th pledge, submission, both collection purposes, a claim for 30 people and one refund returned execution costs within budget. The inputs and rewards were fabricated. No signing or broadcast took place. [Offline replay](README.md#optional-preprod-evaluation) detects changes to the exact bodies or costs.

[Recorded phase-two measurements](evidence/bounds.json) use a 128-byte anchor URL, base addresses, high output indices, separate fee and collateral keys, current cost models from the snapshot and explicit witness headroom. Fees include the declared execution budgets. These are measurements of the indicated cases, not guarantees under other parameters, extensions or future eras.

| Operation | Signed size bound, bytes | Measured memory | Measured steps | Fee, lovelace |
| --- | ---: | ---: | ---: | ---: |
| Open and register | 6,653 | 188,029 | 73,271,415 | 484,099 |
| First pledge | 6,791 | 282,934 | 106,482,600 | 492,731 |
| 50th pledge | 10,173 | 1,598,290 | 570,711,785 | 766,986 |
| 100th pledge | 13,623 | 2,939,187 | 1,044,041,859 | 1,046,794 |
| Submit | 13,821 | 1,730,077 | 1,204,986,827 | 1,055,506 |
| Collect, both redeemers | 13,615 | 1,641,053 | 608,498,737 | 922,329 |
| Individual claim, 100 outstanding | 13,586 | 2,940,256 | 995,058,846 | 1,045,166 |
| Eight claims | 13,768 | 5,443,407 | 1,759,479,937 | 1,275,146 |
| Thirty claims | 14,346 | 12,311,983 | 3,873,872,316 | 1,910,783 |
| Thirty refunds | 14,313 | 12,323,982 | 3,879,375,711 | 1,909,331 |
| Snapshot limit | 16,384 | 16,500,000 | 10,000,000,000 | — |

**Network limits can fall.** Preprod lowered the memory limit per transaction from 17,500,000 to 16,500,000 in epoch 333. Forty repayments fitted before and no longer do. The tests now use thirty, which would still fit at 14,000,000. A single repayment declares about 3,400,000 with 100 contributors, so everyone can still be paid one by one.

With 100 contributors the minimum for the worst modeled state output was 31,023,380 lovelace for the Preprod deposit, and 32,747,380 lovelace for a deposit of 100,000 ADA. The 33,000,000 lovelace reserve is slightly higher than both. On a rise in minimum ADA the payer supplies shortfalls on settlement. A new execution budget, epoch schedule, unsupported wallet serialization, network outage or change to the ledger could still delay access. A single thread serializes competing transactions. The live browser only builds individual payments. The harness tests batches and recovery after a rejected batch.

**Wallet constraints.** Target Eternl and Lace on Preprod. Only injected CIP-30 doubles and test keys have been tested. The browser needs two distinct plain key-controlled ADA UTxOs. It reserves the smallest eligible output of at least 5 tADA for collateral and selects the largest remaining input for spending, without asking the extension to create collateral. Both successful change and failed-transaction collateral return must satisfy minimum ADA. Token-bearing outputs, pointer addresses, multisig wallets, script staking credentials in a payout address and hardware wallet UX are outside the tested set. Each wallet must support partial `signTx` and return exactly the required key witnesses without rewriting the body. Mobile width was tested in desktop Chromium. Network ID, magic when available, current inputs and account change are checked before signing. An arbitrary wallet-reported network name is insufficient.

## Preview timing experiment

On 22 December 2026 the public [Preview evaluator](evidence/preview-evaluation.json) returned budgets within the declared limits for opening, the 100th pledge, submission, both collection purposes, a claim for 30 people and one refund. This was an unsigned experiment with synthetic inputs, separate from the Preprod pilot. Local phase-two execution reproduced all seven measurements. No campaign was registered and no ADA moved on Preview.

The guard opens at the start of the opening epoch plus the action lifetime plus two epochs. The script also requires enough return-account balance, which arrives as many epochs later as the submission came after the opening. These estimates apply only to submissions in the sampled epochs. A claim requires a separate collection transaction and confirmation.

| Sampled network | Epoch duration | Lifetime | First eligible epoch | Earliest collection in UTC | Time from submission |
| --- | ---: | ---: | ---: | --- | --- |
| [Preview, epoch 1519](evidence/preview.json) | 1 day | 30 epochs | 1551 | 23 Jan 2027, 00:00 | 31–32 days |
| [Preprod, epoch 333](evidence/preprod.json) | 5 days | 6 epochs | 341 | 31 Jan 2027, 00:00 | 35–40 days |

[Cardano's Preview genesis](https://book.world.dev.cardano.org/environments/preview/shelley-genesis.json) fixes network magic 2 and a one-day epoch. [Info Actions cannot be ratified or enacted](https://cips.cardano.org/cip/CIP-1694). In [eight historical Preview examples](evidence/preview-history.json), an account credit of the same amount was spendable 32 epochs after proposal. Each observation matches a return address, amount and epoch in the public Koios data. These are unrelated governance actions and do not count toward acceptance. The [local development command](README.md#fast-local-development) exercises the lifecycle with ten-second epochs and waits for an actual local reward credit.

## Public Preprod runbook

Only use dedicated test wallets and explicit human authorization. Keep public campaign artifacts separate from fixtures. Capture the precise tested commit, compiled and applied hashes, locks, parameter source, wallet and browser versions, signed previews and explorer IDs. Preserve the exact UTF-8 metadata files without adding a trailing newline. Record independent observations at each checkpoint. Use the same frozen build for both campaigns. A funding freeze in the UI is only advisory to external builders.

1. Complete review of the new scripts, deployment environment and recovery kit. Check actual node, Koios and wallet versions and service limits. Verify the app and sync worker are connected to the same Preprod database. Confirm no release flags or secrets leaked to a different environment. Use [the existing draft workflow](README.md#dreptalk-rehearsal).
2. Open two different campaigns, each with a fresh seed and a dedicated script account. Record stake registration and state UTxO before funding. Use distinct contributor payment keys and separate fee and collateral inputs. Confirm the exact campaign ID, receipt and matching metadata after each pledge. Test cancellation, wallet switches, missed confirmations and offline recovery without risking extra payments.
3. For the first campaign, reach the exact target and submit once before cutoff. Record the action ID, return script, anchor and deposit from the ledger. Verify claims are unavailable before collection. Observe the actual ledger credit, collect and confirm multiple payment transactions. Run one individual claim using only [the independent recovery kit](RECOVERY.md), save its exact CLI preview as `claim-preview.json` and verify its body and destination against the ledger. Keep a witness of the website-offline run. A matching JSON preview alone cannot prove how software was operated.
4. For the second campaign, reach the target and let the shared cutoff pass. Since submission is permissionless and funding is open, a third party could submit. If that happens record the outcome and repeat the timeout trial with a new campaign. Confirm at least two separate refunds with the proposer and site offline.
5. Run the following read-only collector. It requires unique applied scripts, complete lineages, matching metadata bytes, historical parameters, a matching ledger outcome and proposal refund, full repayment to the original addresses, two payment transactions per round, the standalone claim preview and positive observed confirmation depth. Use a fresh output name.

```sh
npm run cosponsor:public-evidence -- \
  --submitted first.campaign.json --submitted-metadata first.cip108.json \
  --refunded second.campaign.json --refunded-metadata second.cip108.json \
  --standalone claim-preview.json --out preprod-observations.json
```

6. Review finality and rollback history independently. Compare the Koios observations with the local node, both wallet histories and the recorded signed bodies. Resolve any discrepancies before acceptance. Publish the evidence, standalone instructions, wallet versions, limits and remaining risks only after review. The collector does not submit, grant release approval or certify finality.

### Unsigned CLI equivalents

Use `node recover.mjs` from the verified artifact directory. Supply the actual linked metadata bytes and immutable IPFS anchor. CLI-only openings do not automatically appear in the DRepTalk discovery database. This path is for independent builders. Use the site author flow for a DRepTalk-listed campaign.

```sh
node recover.mjs create --metadata action.json --url "$IPFS_URL" --draft "$DRAFT_SLUG" \
  --cutoff "$LAST_EXCLUSIVE_SLOT" --wallet opener.json --out open.tx
node recover.mjs pledge --bundle open.tx.campaign.json --amount 130.000001 \
  --socket "$PREPROD_SOCKET" --wallet contributor.json --out pledge.tx
node recover.mjs export --bundle open.tx.campaign.json --receipt pledge.tx.pending.json \
  --socket "$PREPROD_SOCKET" --out receipt.json
node recover.mjs submit --bundle open.tx.campaign.json --wallet fee.json \
  --socket "$PREPROD_SOCKET" --out submit.tx
```

These commands are independent checkpoints. After each transaction build, inspect, sign externally and confirm before proceeding. Refresh fee inputs after each spend. `export` requires a confirmed pledge and full history. `submit` prepares a proposal transaction and sends nothing. The `collect-return`, `claim` and `refund` commands prepare specific operations. `recover` selects the operation from current state. Use [the recovery guide](RECOVERY.md) for fee inputs and verification.

## Release blockers

- Obtain actual public evidence and matching automated tests for the same clean commit. Check the commit and `modifiedSources` flag in [the verification record](evidence/verification.json) before relying on its source hashes. Test actual wallet versions, provider quotas and fresh recovery on another machine. Verify registration and principal reconciliation end to end. Resolve any issue that could change the funded action, lock or divert funds, or give an inaccurate balance. Passing tests do not prove safety.
- No mainnet authorization is implied. A separate release requires independent Cardano review of the exact scripts, builders, dependencies and deployment configuration, remediation and retesting, reproduced deployed hashes, verified return registration and reviewed public recovery instructions.
- Before real ADA, name the legal operator, seek Austrian and EU counsel on MiCA, the hosted service and receipt structure, publish the incident policy and fund operational support. Any later launch needs an explicit decision and one capped campaign. Do not introduce an operator recovery key or automatic production signing.
