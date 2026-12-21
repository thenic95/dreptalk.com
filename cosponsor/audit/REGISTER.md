# CoSponsor audit register

Audited commit `d1a4609`, script template `b8dbecbb45f9ce57af136d63972edd89ba26ca4bb3712839fd9374ad`. Work done on 20 December 2026 with scratch copies and the local ledger only. No public Cardano services, wallets or real keys were used. The branch code was not changed.

**Downloads:** one `git fetch` and Playwright's Chromium for the browser test. By mistake, `npx biome` in a copy without installed modules also fetched and ran the unrelated npm package `biome` 0.3.3. It only created an empty `~/.biome` folder. Both were removed.

**Scope so far:** workstreams A to D of [PLAN.md](PLAN.md), which cover the baseline and the contract. E to H (signing, display, recovery, server) have not been started, apart from the parts named below.

**Fixes:** on 21 December 2026 all six patches were committed on `feat/cosponsor-local-ledger`, one commit per card, in the order of [FIX-ORDER.md](FIX-ORDER.md). Each commit has the same patch ID as the tested stack. The evidence for the new template `4e799a24ef5df94634f2b891638febd109e9f00421b169770a603671` is in `6818305`. The code guard tool then found two tests that the fixes had made too loose. `6603f1c` tightens them, and `fcfed1c` holds the verification record for that commit. They were pushed on 21 December 2026, together with this folder.

## Findings

| Card | Finding | Severity | Status |
| --- | --- | --- | --- |
| [CS-002](findings/CS-002.md) | Seven tiny pledges can block a campaign | Medium | Fixed in `35c941a`, option A |
| [CS-005](findings/CS-005.md) | One unusual repayment can stop the website for a campaign | Medium | Fixed in `364ecc0`, test in `6603f1c` |
| [CS-003](findings/CS-003.md) | A stranger can make an opening fail | Low | Fixed in `195ddbc`, test in `6603f1c`. Publish the new recovery kit first |
| [CS-004](findings/CS-004.md) | Nothing stops a wrong price from inflating the network charges | Low | Fixed in `5b45ad2` |
| [CS-001](findings/CS-001.md) | Most contract rules can be removed without any test failing | Test gap | Fixed in `38186a4` |
| [CS-006](findings/CS-006.md) | Most checks in the website and server code have no test | Test gap | Fixed in `d19578f` |

No Critical or High finding so far. No way was found to take, redirect or permanently lock a contributor's principal.

## Leads

| ID | Lead | Result |
| --- | --- | --- |
| L-01 | Small pledges use up the slots | Confirmed on the ledger. CS-002 |
| L-02 | Someone else registers the return account first | Confirmed on the ledger. CS-003 |
| L-03 | Unusual but valid transactions break the website's reader | Confirmed for repayments, refuted for pledges. CS-005 |
| L-04 | Wrong prices inflate the charges | Confirmed, but limited by the collateral output. CS-004 |
| L-05 | One author delays updates for real campaigns | **Open.** Workstream H |
| L-06 | Very long histories exceed Worker limits | **Open.** Workstream E |
| L-07 | Another proposal returns money to the campaign account | Refuted as a loss to contributors. See below |
| L-08 | The API hides evaluation errors and logs nothing | **Open.** Workstream H |
| L-09 | IPFS cleanup removes a campaign's metadata | Mostly refuted by reading the code. The case after a long sync outage is **open**. Workstream H |
| L-10 | A caller puts extra bytes into the rebuilt submission through the collateral reference or the integrity value | Refuted. The length rules in `body.ak` stop it. CS-001 adds a test for each |
| L-11 | With 2 to 4 tADA missing, the page names a minimum that is refused | **Open.** Display only. Workstream F |

**L-07 in detail.** On the local ledger, a stranger submitted a second proposal that returned its 1,000 tADA deposit to the campaign account. At collection the account held 2,000 tADA. Both contributors were paid in full and the campaign closed. The stranger's 1,000 tADA stayed locked in the campaign. `README.md` already warns against reusing the account.

## Independent check

A fresh agent tried to disprove CS-002, CS-003 and CS-005 from the cards alone, and repeated the ledger proof. None was disproved. It found these faults, which are now fixed:

- The CS-002 patch broke the recovery test.
- The CS-003 patch let a second opening be signed while the first was pending.
- Two documented checks failed once CS-002 was applied.
- CS-003 was rated Medium. It is now Low.
- CS-002 did not mention the option without a contract change.

The corrected patches were tested again by the audit session, not by the agent.

## Checks repeated

| Check on `d1a4609` | Result |
| --- | --- |
| Contract, budgets, both evaluation replays, recovery, type check, lint, build, browser | Passed |
| Focused tests | 74 passed |
| Full repository tests | 7,402 passed, 5 skipped |
| Local ledger, `--relaxed` | Passed. 2,055 test ADA repaid |
| `npm audit` | **Not run.** It needs the public registry |
| `test:cosponsor:devnet -- --evidence` | **Not run.** It overwrites tracked evidence |

## All fixes together

The six patches were also applied together in a scratch copy, with option A for CS-002.

| Check | Result |
| --- | --- |
| Aiken properties, type check, lint | Passed. 25 properties. The set without CS-002 also passes type check and lint |
| Build, recovery, browser test | Passed |
| Budgets | Passed. Recorded before the last changes, which do not touch the contract or builder |
| All 105 contract changes on the changed contract | 88 caught, 17 without effect, none missed |
| Focused tests | 144 of 145 pass. The last one compares the recorded evidence, which still has the old script hash |
| Local ledger | Passed with all six patches applied, in 41 seconds. Run before the lock in CS-003 was added. The ledger programs do not use that file |
| All patches except CS-002, full repository tests | 7,472 passed, 5 skipped |
| All patches except CS-002, focused tests, type check, recovery | Passed. 144 of 144 focused tests |
