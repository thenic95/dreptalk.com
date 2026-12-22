# CoSponsor test kit for version 0.2.0

This kit is for a tester who did not write the change. Follow it from top to bottom and report what you see. Do not fix anything.

## What must be true

| # | Requirement | Where it is checked |
| --- | --- | --- |
| R1 | 100 different people can fund one proposal. Number 101 is refused | Steps 1, 2, 3, 6 |
| R2 | Every pledge and top-up is at least one hundredth of the deposit: 1,000 ADA for 100,000 ADA, 10 tADA on Preprod. One lovelace less is refused, also by the contract | Steps 1, 2, 7 |
| R3 | Funding and submission stay open for at most three epochs, and work in each of them | Steps 2, 6, 7 |
| R4 | Nobody can withdraw before the cutoff, or while the ledger holds the deposit | Steps 1, 2, 6 |
| R5 | Every contributor gets exactly their pledge back, to the address they paid from, in both outcomes | Steps 1, 2, 6 |
| R6 | A contributor can recover the money without the website | Steps 4, 6 |
| R7 | Every transaction fits the network limits, with 100 contributors and 40 repayments at once | Steps 3, 6 |

The reasons are in [the plan](plans/100-contributors.md). The rules for participants are in the [README](README.md#what-a-participant-approves).

## Rules for the tester

- Work locally. Do not push, publish, deploy or sign for a public network. Do not call a public Cardano service. No step here needs one.
- Do not edit tracked files in this checkout. Make experiments in a copy outside the repository.
- Do not weaken, skip or rerun a check until it passes. If one fails, save the output and go on. Rerun a failed ledger step once, alone, and report both results.
- Run steps 5 and 6 alone. They fail on a busy machine.

## Setup

Apple Silicon macOS or Linux x86-64, Node 24 or later. Skip the first two commands if `node_modules` and `node_modules/.cache/cosponsor-tools/paths` exist.

```sh
npm ci
npm run cosponsor:setup
export NODE_OPTIONS=--no-experimental-webstorage   # only for Node 25 and later
export PATH="$(paste -sd: - < node_modules/.cache/cosponsor-tools/paths):$PWD/node_modules/.bin:$PATH"
export CARDANO_CLI="$(command -v cardano-cli)" CARDANO_NODE="$(command -v cardano-node)"
git status --short; git log --oneline -1
```

Record the commit. `git status` must print nothing.

## Steps

Times are from an Apple Silicon Mac. Steps 1 to 4 do not depend on each other. Run at most two of them at the same time.

### 1. Contract rules, about 1 minute

```sh
npm run test:cosponsor:contract
```

Expected: `29 properties passed with 14500 checks`, the script matches `script.json`, and the last check reports that a deliberately broken payout rule is caught.

### 2. Application rules, about 1 minute

```sh
npm run test:cosponsor
npm run typecheck
npm run lint
biome lint --max-diagnostics=500 src/lib/cosponsor src/components/cosponsor src/pages/api/cosponsor scripts/cosponsor
```

Expected: 18 files and at least 204 tests pass, none skipped. Typecheck reports 0 errors. Lint reports no error. The only warnings in CoSponsor files are 7 times `noExplicitAny` in `src/lib/cosponsor/contract`.

### 3. Size and cost limits, about 30 seconds

```sh
npm run test:cosponsor:bounds
```

Expected: exit code 0, which means that the result equals the recorded one. In the output, no transaction is above 16,384 bytes (second number) and no fee above 3,000,000 lovelace (first number). The memory (third number) stays below 17,500,000.

### 4. Recovery without the website, about 30 seconds

```sh
npm run test:cosponsor:recovery
```

Expected: exit code 0, with one line for `claim` and one for `refund`.

### 5. Website in a real browser, about 3 minutes

```sh
npm run build
npm run test:cosponsor:browser
```

Needs the Playwright browser. If it is missing, the test says so. Then install it with `npx playwright install chromium --only-shell`, or report the step as not run.

Expected: exit code 0. `cosponsor/artifacts/browser.json` lists two pledges, a submission, a collection, two claims and two refunds.

### 6. A real local ledger

Each command starts a private Cardano network with throwaway keys and removes it at the end.

```sh
npm run test:cosponsor:local                 # 8 contributors, about 1 minute
npm run test:cosponsor:local -- --hundred    # 100 contributors, about 3 minutes
```

Expected from the second command: exit code 0. Then read `cosponsor/artifacts/local-100.json` yourself, do not rely on the script's own checks, and confirm for both campaigns:

- 100 different `creditedAddress` values, and the same 100 in `payoutAddresses`
- 1,000 tADA paid in and 1,000 tADA paid out
- pledges in the first three epochs of the first campaign (`epoch`, compared with `snapshot.epoch`)
- the first campaign was submitted in the third epoch (`proposedIn` is `snapshot.epoch` plus 2) and returned four epochs later (`returnedIn`), because the action lives for two epochs here
- `rush` says that 10 people pledged at once and 9 had to try again
- an early refund and an early collection were refused
- one repayment in each campaign was built by the recovery tool (`recovered`)

### 7. Your own checks

The tests above were written together with the change. This step is there to catch what they miss. Work in a copy, for example:

```sh
copy=$(mktemp -d) && git archive HEAD | tar -x -C "$copy"
ln -s "$PWD/node_modules" "$copy/node_modules" && cp -R cosponsor/build "$copy/cosponsor/build"
```

1. **Mainnet amounts.** Write a small script against `src/lib/cosponsor/`. Use a deposit of 100,000 ADA. Show that 1,000 ADA is accepted and 999.999999 ADA refused, both as a first pledge and as a top-up, and that 100 pledges of 1,000 ADA fill the target. `scripts/cosponsor/measure.mjs` shows how to build such a campaign.
2. **Broken rules.** Change one rule at a time in the copy and run the matching test. Each of these must make at least one test fail: the cap in `pool.ak` set to 101, the minimum check in `pool.ak` removed, `FUNDING_EPOCHS` set to 4, the divisor of `minimumPledge` set to 101. After a change to a contract file, run `cd cosponsor && aiken build && cd .. && node scripts/cosponsor/blueprint.mjs` in the copy first. Otherwise the application tests still use the old script. Report any change that no test notices.
3. **Texts.** Read `Open.tsx`, `Campaign.tsx`, `Shared.tsx`, `README.md`, `RECOVERY.md` and `ASSESSMENT.md`. Look for a statement about 8 contributors, 2 tADA, 6 tADA or one epoch that is no longer true, and for a promise that the contract does not keep.

## Known and accepted

Do not report these as failures.

- `npm run cosponsor:preprod-evaluation -- --replay`, the same command for Preview, and `node scripts/cosponsor/evidence.mjs` fail. Their records from a public server name the old script. Renewing them needs the owner's approval. `evidence.mjs` can also stop earlier with `Stale recovery ZIP`, if an old ZIP is left over. `evidence/verification.json` is from version 0.1.0 for the same reason.
- The CI job runs these commands too, so it fails until then.
- The website repays one person per transaction. The contract and the ledger test repay up to 40.
- The author does not get the 33 ADA reserve and the 2 ADA registration back.
- Campaign pages have no cache yet. This must change before anyone hosts a campaign for 100 people.

## Report

Write one table and nothing that you did not run.

| Step | Result | Evidence |
| --- | --- | --- |
| 1 to 7 | Passed, failed or not run | The numbers you saw, not the expected ones |

Add for each problem: what you did, what you expected, what happened, how serious it is, and the output. Finish with one sentence per requirement R1 to R7: shown, not shown or contradicted. Name the commit, and say whether `git status` was clean before and after.
