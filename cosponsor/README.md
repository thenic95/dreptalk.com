# DRepTalk CoSponsor 0.2.0

**Preprod rehearsal only. Disabled by default.** No public campaign has been run for this build. No real wallet extension has been certified. Do not send funds to addresses from fixtures. This change contains no mainnet release, platform signing service, rescue key or upgrade route.

The pilot covers one Cardano Info Action per campaign. Contributors fund its ledger deposit with test ADA. Budget funding, rewards for lending, vote consideration, platform fees, trading and fiat are outside the pilot. The local validator is a new, incompatible implementation based on the CoSponsor design. [Upstream reproduction and the safety assessment](ASSESSMENT.md) explain the changes and list open gates. [Recovery instructions](RECOVERY.md) stand alone.

For a quick tour of the implementation, tests and open work, read the [agent handoff](AGENTS.md).

## What a participant approves

1. An author links their own public Proposal Draft in the [existing submission flow](https://dreptalk.com/help/submit-a-governance-action/). The site publishes the exact CIP-108 document and displays the immutable snapshot before a wallet signs the opening transaction. Cancelling can leave metadata public. A new anchor, payload, cutoff, amount or configuration requires a fresh campaign. Existing credits stay in their original campaign.
2. Anyone can pledge before the published cutoff. The wallet sends principal directly to the script. The page shows credited principal, repayments, outstanding balances, validity, network fee, minimum ADA, change, fixed payout address and collateral. The cap is **100 distinct payment keys**. Every pledge and top-up is at least **one hundredth of the deposit**, with at most six decimal places. That is 10 tADA for the 1,000 tADA deposit on Preprod and would be 1,000 ADA for a deposit of 100,000 ADA. The website and the recovery tool accept only campaigns with this minimum, and the contract enforces the amount frozen in the campaign. **All 100 places are only used if everyone pledges exactly the minimum.** Each larger pledge leaves room for fewer people. Top-ups aggregate for the same full address. A pledge must fill the target exactly or leave at least the minimum, so the last pledge can be up to twice the minimum. No amount is rounded or clipped.
3. At the exact target anyone with separate fee inputs may submit the frozen action. The script state is consumed once. The ID is the confirmed transaction hash followed by `#0`. The wallet, API and indexer cannot manufacture confirmation. A stale input loses a race even if its preview once evaluated.
4. Funding and submission use **one exclusive upper bound**, no later than the end of the second Preprod epoch after the opening. Funding therefore stays open for up to three epochs, at most 15 days. There is no early withdrawal, also not from a campaign that fills up slowly. If no submission confirms, any payer may start refunds at the cutoff, even at full funding. Changed parameters never authorize a different deposit or proposal. On a funding mismatch, let the cutoff pass and use refunds.
5. On submission the ledger holds the principal. The registered script reward account receives its return. A separate permissionless collection withdraws the whole available balance into the same authenticated state. Both the minimum return time and a sufficient credited balance are required. The epoch 332 snapshot has a six-epoch lifetime. The ledger returns the deposit at the start of the submission epoch plus eight, typically 35–40 days after submission, with additional delays possible. The frozen minimum time is that of a submission in the opening epoch. A later submission returns up to two epochs later, and until then the balance is missing. In the longest case, a contributor who pledges on the first day waits about 50 days. The outcome of a vote does not allocate principal.
6. Each claim or refund releases the whole remaining balance for the indicated key. Anyone can pay for it. The original payment key controls spending at the recorded address. The receipt is a public confirmation reference. Copying, deleting or selling the file gives no authority to change the destination. Control of a key establishes spending power, not a person's identity. Key loss or transfer can change who can spend. There is no key replacement. Recovery is neither instant nor guaranteed.

### Costs and stray value

The opening wallet pays a **permanently locked 33 tADA** state reserve and the network stake registration deposit (2 tADA in the recorded snapshot). The reserve is this high because the ledger requires a minimum of ADA for the size of the state, which lists up to 100 contributors. The script cannot unregister or burn the unique state token. The closed state stays on chain. Closing means that all credited principal has been paid. An empty campaign has no payable credits and remains inert after the deadline.

Each caller supplies its own network fee, change, separate collateral and any extra ADA needed to satisfy later minimum-output rules. The successful transaction does not spend collateral. The preview gives the maximum loss on phase-two failure. Additional ADA required on a payout belongs to the payee. Extra state ADA and rewards above the target remain permanently locked. Unsolicited transfers without the thread token are unreachable and never count as pledges. **Never send directly to a script address.** Do not reuse the reward address for other proposals or transfers.

## Fast local development

Use Node 24 or later. Run the first two commands once in a fresh checkout on Apple Silicon macOS or Linux x86-64. After that, run the last command after each change.

```sh
npm ci
npm run cosponsor:setup
npm run test:cosponsor:local
```

Setup verifies the pinned archives and caches the native tools under `node_modules/.cache/cosponsor-tools`. Rerun setup after `npm ci` clears the cache. To use existing archives, set `COSPONSOR_ARCHIVES` to their directory. You can also skip setup if all the pinned executables are already on `PATH`. Initial dependency resolution and tool downloads can require internet access.

Each test compiles the current Aiken sources into a temporary bundle. It prints the template hash and flags differences from the browser artifact. The script used by the Preprod pilot and the distributed recovery tool stay unchanged. The test starts a new native Conway ledger on network magic 42, creates disposable keys and runs Kupo and Ogmios on dynamically allocated loopback ports. It needs no public endpoint, wallet, faucet or DRepTalk service.

The development clock uses 200 slots of 50 ms per epoch and a one-epoch action lifetime. A run took about 42 seconds on Apple Silicon. On a slower machine, use `npm run test:cosponsor:local -- --relaxed` for 75-second epochs. Both profiles check the same three campaigns.

- Submit the exact Info Action, wait for the ledger to credit its registered reward account, collect and pay all eight contributors. A changed anchor and a redirected batch must fail.
- Refund two contributors after a fully funded campaign misses the cutoff.
- Refund two contributors in reverse order after an underfunded campaign misses the cutoff.

The test checks actual payout UTxOs, standalone recovery, conflicting transactions and separate fees. It reads each inclusion slot from Kupo to verify the cutoff and earliest possible deposit collection. Each successful run replaces `cosponsor/artifacts/local-run.json`. A failure leaves the last successful report in place. The node, keys and temporary bundle are removed on exit. Only the separate release command with `--evidence` replaces [the recorded local run](evidence/local.json). Neither profile counts as public Preprod acceptance.

`npm run test:cosponsor:local -- --hundred` rehearses **100 contributors** in two campaigns, with 25-second epochs. It takes about three minutes. In the first campaign ten people pledge at once, funding runs over three epochs, two people compete for the last slot and the action is submitted in the third epoch. The second campaign fills up but is never submitted. Both repay all 100 contributors in four transactions, one of them built with the standalone tool. The node must refuse a refund before the cutoff and a collection before the deposit is back. The result is `cosponsor/artifacts/local-100.json`, and `npm run test:cosponsor:devnet -- --hundred --evidence` replaces [the recorded run](evidence/local-100.json).

## Reproducing the assurance run

Use Node 24 or later, the committed npm lock, Aiken `v1.1.17+c3a7fba`, cardano-node `11.2.4` with its bundled cardano-testnet, cardano-cli `11.7.0.0`, Kupo `2.12.0` and Ogmios `7.0.0`. [The installer](../scripts/cosponsor/install-tools.sh) verifies pinned archives for Linux x86-64 and Apple Silicon macOS. With no flags it extracts to a new temporary directory and prints its path. To reuse a local installation, set `tool_dir=node_modules/.cache/cosponsor-tools` instead of running the first line below. Set `COSPONSOR_ARCHIVES` to an existing directory of the exact release archives for offline installation. On other platforms put matching binaries on `PATH`. No global installation of Cardano software is performed by npm.

```sh
tool_dir=$(bash scripts/cosponsor/install-tools.sh)
export PATH="$(paste -sd: - < "$tool_dir/paths"):$PATH"
export CARDANO_CLI="$(command -v cardano-cli)"
export CARDANO_NODE="$(command -v cardano-node)"
aiken --version
cardano-node --version
cardano-testnet version
```

On Apple Silicon the verified `11.2.4` release ships a `cardano-testnet` helper whose version command identifies itself as `cardano-node 11.4.0`. Its binary SHA-256 was `b357e6a8915465680c4e3a9ba327e58fa3969d296a382a41b55f96105b0046e3` on both extractions. The running node itself reported `11.2.4`. The installer pins the complete release archives, including this helper.

Run `npm ci` in a fresh checkout before installing or activating the tools. From the repository root, run the following checks. Browser and native tests bind local ports. The assurance run takes several minutes.

```sh
npm run test:cosponsor:contract
npm run test:cosponsor
npm run test:cosponsor:bounds
npm run cosponsor:preprod-evaluation -- --replay
npm run cosponsor:preview-evaluation -- --replay
npm run test:cosponsor:recovery
npx playwright install chromium --only-shell
npm run build
npm run check:chunks
npm run test:cosponsor:browser
npm run test:cosponsor:devnet -- --evidence
npm run test:cosponsor:devnet -- --hundred --evidence
node scripts/cosponsor/evidence.mjs
```

Run `npm run typecheck`, `npm run lint` and `npm test` as repository checks. On Node 26 use `NODE_OPTIONS=--no-experimental-webstorage npm test` for the repository's DOM environment. `npm run cosponsor -- --help` shows the unsigned CLI. No local test needs a seed, public test funds, D1 production data or Pinata credentials.

- The contract command checks formatting, runs twenty-nine Aiken properties at 500 cases each, compiles the blueprint, compares it to [the browser artifact](../src/lib/cosponsor/script.json) and tests the payout rule in an isolated mutated copy. Keep the fixture assertions independent of proposed fixes.
- The budget command reads [fixed input parameters](evidence/preprod.json) and compares its result byte for byte with [the reviewed measurements](evidence/bounds.json). The recovery command produces `cosponsor/artifacts/recover.mjs` with notices, `manifest.json` and `SHA256SUMS`. It tests that file outside the workspace with fixture transports. Run `npm run build:cosponsor:recovery -- --zip` with Info-ZIP to package the standalone files as `cosponsor/artifacts/cosponsor-recovery.zip`.
- The Chromium command uses a fresh local D1 database, fixture Koios and CIP-30 wallet doubles with transaction checks. It exercises opening, two pledges, pending reload, receipt export and submission. It then loads two older fixture histories to test collection, two claims and two refunds through the same browser and Worker. The devnet command runs the same native ledger checks with the pinned script, 100 ms slots, 750 slots per epoch and a one-epoch lifetime. Use `--evidence` only when intentionally replacing [local.json](evidence/local.json).
- The [CI job](../.github/workflows/cosponsor.yml) has read-only repository access. It archives the executable, licenses, test evidence, locks, blueprint and digest list. `artifacts/rehearsal.json` records the tested commit, any working tree modifications and per-file hashes. A modified checkout does not identify a released commit. The [archived verification record](evidence/verification.json) includes the exact source digests and observed counts from one run. Use `node scripts/cosponsor/evidence.mjs --record-verification` to replace it only after the complete sequence. **The archived record is from version 0.1.0.** It can be renewed once the public evaluations are. The job cannot publish a transaction or authorize release.

### Optional Preprod evaluation

**The recorded results belong to version 0.1.0 and its old script.** Until someone records them again, `--replay` and `evidence.mjs` fail for this version.

The [public evaluator results](evidence/preprod-evaluation.json) record a phase-two check on the Preprod Koios service with fabricated transaction inputs. Run `npm run cosponsor:preprod-evaluation -- --synthetic` to repeat the checks. The `--replay` option rebuilds the recorded transactions and runs the validator offline against the same fabricated inputs. It compares identifiers, fees and each purpose's execution costs with the public evaluation. Add `--record` to a synthetic run only to replace that evidence under matching pinned parameters. The command reads current network parameters, evaluates opening, final pledge, submission, return collection, an eight-key claim and an individual refund. It has no signing or broadcast operation. Each example supplies its own simulated input state. Success does not establish registration, chain inclusion, an actual reward credit or wallet support.

### Preview timing experiment

Preview is available for synthetic evaluation only. The DRepTalk pilot, wallet connection, recovery tool and public acceptance collector remain on Preprod. Do not point them at Preview or reuse a campaign across networks.

```sh
npm run cosponsor:preview-evaluation -- --synthetic
npm run cosponsor:preview-evaluation -- --replay
```

The first command checks Preview's genesis, tip and parameters and requests only phase-two evaluation. The second runs offline. See [Preview measurements](evidence/preview-evaluation.json) and [the timing comparison](ASSESSMENT.md#preview-timing-experiment). No Preview wallet is involved.

### DRepTalk rehearsal

Use an isolated Preprod environment following [development setup](../docs/development.md). Apply [0143_cosponsor.sql](../migrations/0143_cosponsor.sql) and [0144_cosponsor_documents.sql](../migrations/0144_cosponsor_documents.sql) together with the existing migrations to that database. Keep wallet connections, databases, IPFS and chain credentials separate from production. Use a Koios token that production does not use: one campaign read makes at least six requests on it, and more as the history grows. A finished campaign with 100 contributors has about 200 transactions. Reading it took an estimated 14 requests and 2 MB, on every page view. **Add a short cache before you open the page to that many people.** The application and governance sync worker both need the following explicitly set for discovery.

```dotenv
CARDANO_NETWORK=preprod
COSPONSOR_PILOT=rehearsal
```

The author flow uses the existing signed-in session, rate limiter, D1, CIP-108 metadata endpoints and IPFS pinning configuration. Configure the normal Preprod Koios service, with a token if required for its limits. Use `COSPONSOR_PAUSE_FUNDING=true` on the app to hide new openings and pledges in the frontend. The evaluation API reports this flag to the browser and continues to evaluate valid transactions. That flag has no on-chain effect. Anyone can still submit a fully funded campaign, collect or repay directly. Keep the campaign page accessible for recovery.

Open `/ga/new/`, choose Info Action, link an owned open draft, select CoSponsor, choose a UTC cutoff and review the published bytes. Review the separate permanent costs. Confirm only from a dedicated Preprod wallet. The opening mints the unique token, registers its reward account and installs the inline state in one transaction. Each transaction carries the validator. There is no shared reference-script service to keep online.

**Before you deploy a new contract template,** plan for the campaigns that use the old one. The website reads only campaigns of its own template, so their pages stop working, and their contributors need the standalone tool. Keep the old recovery kit published, link to it from the drafts of those campaigns, and tell contributors before the change. Better still, wait until every campaign of the old template is closed. The funds stay repayable in either case.

The discussion links to confirmed campaigns after sync. `/cosponsor/<script-hash>/` displays the full proposal and recovery links. `GET /api/cosponsor/<script-hash>?tx=<tx-hash>` returns an observed event or null, a snapshot and the latest projection. Null is not confirmation of rejection. The wallet signs in the browser after the app rebuilds and evaluates the body. The hosted endpoint accepts structured intents only. Pending IDs survive reloads. A stale source, inconsistent lineage or rollback suppresses retries until reconciled. The worker periodically rebuilds projections from the token's transaction history. D1 is a discovery cache. Recovery can run without it.

### Public acceptance still required

Use [the runbook and release gates](ASSESSMENT.md#public-preprod-runbook) before any public trial. No automatic deployment or mainnet signing path is included. Only the local campaigns in this checkout have been reconciled.
