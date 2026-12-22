# CoSponsor agent handoff

**Status — local rehearsal passed. Public acceptance is open.** ADA holders can pool the refundable ledger deposit for one Cardano Info Action. The proposer never receives the pool. DRepTalk publishes the frozen proposal, builds unsigned transactions and shows confirmed activity. The contract controls the principal. The action's outcome has no effect on who gets paid.

Start with the local ledger. Keep the Eternl and Lace wallet pilot on Preprod, disabled by default. Preview was used for unsigned evaluation with synthetic inputs. Mainnet is a separate release decision.

## First run

From the repository root, use Node 24 and the committed npm lock. On Apple Silicon macOS or Linux x86-64, run the first two commands once per fresh install. Skip setup if the [pinned tools](README.md#reproducing-the-assurance-run) are already on `PATH`.

```sh
npm ci
npm run cosponsor:setup
npm run test:cosponsor:local
npm run test:cosponsor
```

- **After editing a validator or builder**, rerun `npm run test:cosponsor:local`. It compiles the current Aiken sources into an isolated bundle and starts cardano-node, Kupo and Ogmios on loopback with fresh magic-42 keys. Ten-second epochs give a complete run in about 42 seconds on the development Mac. On a slow machine use `npm run test:cosponsor:local -- --relaxed`. Both wait for a real local reward credit. No wallet, service account, D1 or public test funds are needed.
- **Clock changes** need special care in [devnet.mjs](../scripts/cosponsor/devnet.mjs). Both the main test and recovery child use a 25-slot validity window on the fast ledger. A longer window can trigger Ogmios `PastHorizon` near an epoch transition. Keep the public builder on its own schedule.
- **Expected result** is three closed campaigns and 2,255 test ADA repaid. The submitted round expires, collects 1,000 and pays eight keys individually and in batches. The other rounds refund 1,000 and 255 after the cutoff. The node must reject an altered anchor, a redirected batch and stale competing spends. The latest successful report is `cosponsor/artifacts/local-run.json`. For 100 contributors add `-- --hundred`. See [hundred.mjs](../scripts/cosponsor/hundred.mjs). Check its start time and template hash after a failed run.
- **After changing the website**, run the focused Vitest suite above. The [browser test](../scripts/cosponsor/browser.mjs) also exercises the built Worker with local D1, fixture chain responses and CIP-30 wallet doubles. Follow the [full check sequence](README.md#reproducing-the-assurance-run) for browser prerequisites, Aiken properties, mutation tests, execution budgets and independent recovery.

## Trace a contribution

| Step | Where to read and what to verify |
| --- | --- |
| Open | [SubmitGovAction.tsx](../src/components/SubmitGovAction.tsx) and [Open.tsx](../src/components/cosponsor/Open.tsx) reuse the public Proposal Draft and CIP-108 metadata. [chain.ts](../src/lib/cosponsor/chain.ts) freezes the snapshot. [campaign.ts](../src/lib/cosponsor/campaign.ts) applies it to the script with a unique seed UTxO. The resulting script hash identifies this campaign, its single state token and return credential. |
| Review and sign | [builder.ts](../src/lib/cosponsor/builder.ts) builds the transaction and cost preview. [client.ts](../src/lib/cosponsor/client.ts) and [wallet.ts](../src/lib/cosponsor/wallet.ts) check the published snapshot, inputs, wallet and witnesses. The [API](../src/pages/api/cosponsor/%5Bid%5D.ts) rebuilds and evaluates structured intents. Only the user's wallet signs. |
| Verify the spend | [campaign.ak](validators/campaign.ak) checks minting, registration, spends and reward withdrawals. [pool.ak](lib/pool.ak) accounts for credits, outstanding principal and exact payout destinations. [body.ak](lib/body.ak) reconstructs the restricted Conway submission body because the Plutus V3 proposal context omits the anchor. Keep it aligned with the builder. |
| Confirm | [chain.ts](../src/lib/cosponsor/chain.ts) verifies transaction bodies and follows the state token through spent outputs. [store.ts](../src/lib/cosponsor/store.ts) caches the projection in [D1](../migrations/0143_cosponsor.sql). [Governance sync](../src/lib/sync/phases/governance.ts) refreshes it. [Campaign.tsx](../src/components/cosponsor/Campaign.tsx) reconciles pending IDs after reload. Missing or stale data requires a chain check before retrying. |
| Recover | [commands.mjs](../scripts/cosponsor/commands.mjs) and [independent.mjs](../scripts/cosponsor/independent.mjs) build unsigned recovery transactions from a bundle and Ogmios. Receipt verification also uses Kupo history. A synced node can supply missing reward-account data. See [RECOVERY.md](RECOVERY.md). The distributable tool accepts Preprod only. A test-only process uses the disposable genesis and clock. |

## Rules that protect principal

- One state UTxO serializes all changes. Funding is open to 100 distinct payout keys. Use integer lovelace, a strict minimum of one hundredth of the deposit for every pledge and top-up, the same full address for top-ups and an exact final pledge. Never change an existing campaign's target, payload, anchor, return account or cutoff.
- The on-chain stages are `Funding → Submitted → Returned → Closed` and `Funding → Refunding → Closed`. The UI derives **Funded**, **Refundable** and **Claimable** from verified state, totals and the slot. Pending and stale are UI flags. A campaign may close in a single payment.
- Funding and submission share one exclusive cutoff, at most the end of the second epoch after the opening. No early withdrawal. If submission never confirms, full and partial pools can refund from the cutoff. A submitted pool needs both the return time guard and a sufficient reward balance before permissionless collection. Never infer payment availability from elapsed time alone.
- Anyone can pay a fee to trigger repayment. Each selected key receives its entire remaining credit at its recorded address. A receipt proves a confirmed credit and grants no power to redirect it. Keep fees, collateral, the permanently locked 33 tADA state reserve, stake registration and any minimum-output top-ups separate from principal. See [stray value policy](README.md#costs-and-stray-value).
- No operator signing key, approval, sweep or upgrade path exists. The UI funding pause cannot block repayment. The [Preprod gate](../src/lib/cosponsor/gate.ts) requires `CARDANO_NETWORK=preprod` and `COSPONSOR_PILOT=rehearsal`. Only enable these for a deliberately configured [hosted rehearsal](README.md#dreptalk-rehearsal).

## Evidence and remaining work

This is a distinct, incompatible validator derived from the CoSponsor design. [ASSESSMENT.md](ASSESSMENT.md) explains the upstream blockers, pins, licenses, T01–T08 coverage and limits. Preserve the MIT notice. Keep the independent expectations in [check-ledger.mjs](../scripts/cosponsor/check-ledger.mjs) and [the properties](lib/pool.test.ak) separate from implementation changes.

The fast runner leaves [the published template](../src/lib/cosponsor/script.json) and [recorded release rehearsal](evidence/local.json) alone. The [assurance workflow](../.github/workflows/cosponsor.yml) checks the pinned template, uses 75-second epochs and records [verification hashes](evidence/verification.json). Rebuild ignored artifacts from source. Never commit generated keys, signed transaction files, service tokens or local databases.

The next release milestone is the [public Preprod runbook](ASSESSMENT.md#public-preprod-runbook). It requires real wallet testing, one submitted campaign with a return and multiple claims, one fully funded unsubmitted campaign with multiple refunds, and independent recovery and reconciliation. Neither public evaluator replay nor a local run satisfies this milestone. No production deployment or real-value signing has been approved.
