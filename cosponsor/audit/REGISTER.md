# CoSponsor audit register

Audited commit `d1a4609`, script template `b8dbecbb45f9ce57af136d63972edd89ba26ca4bb3712839fd9374ad`. Work done on 20 December 2026 with scratch copies and the local ledger only. No public Cardano services, wallets or real keys were used. The branch code was not changed.

**Downloads:** one `git fetch` and Playwright's Chromium for the browser test. By mistake, `npx biome` in a copy without installed modules also fetched and ran the unrelated npm package `biome` 0.3.3. It only created an empty `~/.biome` folder. Both were removed.

**Scope:** workstreams A to D of [PLAN.md](PLAN.md) covered the baseline and the contract at `d1a4609`. Workstreams E to H (signing, display, recovery, server) followed on 21 December 2026 at `06f7126`, with the first six fixes in place. Their cards are CS-007 to CS-024.

**Fixes:** on 21 December 2026 all six patches were committed on `feat/cosponsor-local-ledger`, one commit per card, in the order of [FIX-ORDER.md](FIX-ORDER.md). Each commit has the same patch ID as the tested stack. The evidence for the new template `4e799a24ef5df94634f2b891638febd109e9f00421b169770a603671` is in `6818305`. The code guard tool then found two tests that the fixes had made too loose. `6603f1c` tightens them, and `fcfed1c` holds the verification record for that commit. They were pushed on 21 December 2026, together with this folder.

**Workstreams E to H:** 18 new cards at `06f7126`, CS-007 to CS-024: 2 Medium (CS-007, CS-012), 14 Low and 2 test gaps. None is Critical or High, and none changes the script hash. Every card has a patch, and the 18 patches pass together (see the last section). All 18 were applied on 21 December 2026 on branch `fix/cosponsor-audit-batch-2`, with most of the recommendations in [FIX-ORDER.md](FIX-ORDER.md#owner-decisions). Before a Preprod trial: publish the new recovery kit, and settle the open decisions listed there. The audit found nothing else that should delay a Preprod trial. Not tested: real wallets, real Preprod timing and refusals by the ledger itself. The three checks that need the network were run afterwards and found nothing that should delay a trial (see the last section).

## Findings

| Card | Finding | Severity | Status |
| --- | --- | --- | --- |
| [CS-002](findings/CS-002.md) | Seven tiny pledges can block a campaign | Medium | Fixed in `35c941a`, option A |
| [CS-005](findings/CS-005.md) | One unusual repayment can stop the website for a campaign | Medium | Fixed in `364ecc0`, test in `6603f1c` |
| [CS-007](findings/CS-007.md) | A wrong governance lifetime can push the collection date out by years | Medium | Fixed in `c9699e0`, Worker check in `b7c2dd8`. Severity Medium, bound 1 to 15 epochs |
| [CS-012](findings/CS-012.md) | Unsigned openings copy the whole document into rows that are never deleted | Medium | Fixed in `b3b986e`, one copy per document in `8525a93`. The per-user limit and the deletion of old rows are left out |
| [CS-003](findings/CS-003.md) | A stranger can make an opening fail | Low | Fixed in `195ddbc`, test in `6603f1c`. Publish the new recovery kit first |
| [CS-004](findings/CS-004.md) | Nothing stops a wrong price from inflating the network charges | Low | Fixed in `5b45ad2` |
| [CS-008](findings/CS-008.md) | A retry from another wallet output can open the same campaign twice | Low | Fixed in `245973e` |
| [CS-009](findings/CS-009.md) | A compromised API can make a confirmed pledge look expired | Low | Fixed in `b792cea` |
| [CS-010](findings/CS-010.md) | A wrong device clock is reported as a stale index | Low | Fixed in `a9b21cc` |
| [CS-011](findings/CS-011.md) | New openings can stop the sync of live campaigns | Low | Fixed in `4c14df2` |
| [CS-013](findings/CS-013.md) | Every evaluation refusal gives the same 409, and nothing is logged | Low | Fixed in `ea97b66`. Its new messages reach the page since `1ae13ce` |
| [CS-014](findings/CS-014.md) | The recovery kit can lose its package records and licence notices without an error | Low | Fixed in `5f5e718` |
| [CS-015](findings/CS-015.md) | `verify` passes an export whose instructions were rewritten | Low | Fixed in `1a28529` |
| [CS-016](findings/CS-016.md) | `recover` prints a preview for a transaction it then fails to write | Low | Fixed in `5c07819` |
| [CS-017](findings/CS-017.md) | The recovery tool does not say which chain source failed | Low | Fixed in `2af06d5` |
| [CS-018](findings/CS-018.md) | Refunds and claims need `--socket` although they never read the balance | Low | Fixed in `8942af3` |
| [CS-020](findings/CS-020.md) | The pledge guidance names amounts that the contract refuses | Low | Fixed in `683519e` |
| [CS-021](findings/CS-021.md) | The signing preview does not take focus, and Cancel drops it | Low | Fixed in `bf50e4f` |
| [CS-022](findings/CS-022.md) | Direction overrides change how the frozen proposal reads | Low | Fixed in `726302b` |
| [CS-023](findings/CS-023.md) | Any error text from the API is shown as the page's own alert | Low | Fixed in `758c4ff`. Its list missed three refusals that CS-012 and CS-013 add. Fixed in `1ae13ce` |
| [CS-001](findings/CS-001.md) | Most contract rules can be removed without any test failing | Test gap | Fixed in `38186a4` |
| [CS-006](findings/CS-006.md) | Most checks in the website and server code have no test | Test gap | Fixed in `d19578f` |
| [CS-019](findings/CS-019.md) | No test covers `inspect`, the campaign-only export or the published parser on a ledger | Test gap | Fixed in `d348e60` |
| [CS-024](findings/CS-024.md) | No test ties the preview and the summary to the signed bytes and the chain | Test gap | Fixed in `a9d41e3` |

No Critical or High finding so far. No way was found to take, redirect or permanently lock a contributor's principal.

## Leads

| ID | Lead | Result |
| --- | --- | --- |
| L-01 | Small pledges use up the slots | Confirmed on the ledger. CS-002 |
| L-02 | Someone else registers the return account first | Confirmed on the ledger. CS-003 |
| L-03 | Unusual but valid transactions break the website's reader | Confirmed for repayments, refuted for pledges. CS-005 |
| L-04 | Wrong prices inflate the charges | Confirmed, but limited by the collateral output. CS-004 |
| L-05 | One author delays updates for real campaigns | Confirmed in the Workers pool. With 2 unsigned openings per run, a live campaign was not refreshed in 12 runs. CS-011 |
| L-06 | Very long histories exceed Worker limits | Refuted for Preprod. A 1,000 tADA campaign has at most 449 transactions: 23 Koios requests, 5.9 MB and 0.4 s per read. Recheck before mainnet |
| L-07 | Another proposal returns money to the campaign account | Refuted as a loss to contributors. See below |
| L-08 | The API hides evaluation errors and logs nothing | Confirmed. Signed out, Koios down, script failure and bad JSON all give the same 409, with no log. CS-013 |
| L-09 | IPFS cleanup removes a campaign's metadata | Refuted for a sync outage. Cleanup runs only after a clean discovery in the same tick, and discovery reads the full proposal list (`src/lib/sync/phases/governance.ts:283`, `src/lib/governance/sync.ts:310`). Tested through the real phases. The remaining cases are H-06 |
| L-10 | A caller puts extra bytes into the rebuilt submission through the collateral reference or the integrity value | Refuted. The length rules in `body.ak` stop it. CS-001 adds a test for each |
| L-11 | With 2 to 4 tADA missing, the page names a minimum that is refused | Confirmed in the page and in Chromium. Display only. CS-020 |

**L-07 in detail.** On the local ledger, a stranger submitted a second proposal that returned its 1,000 tADA deposit to the campaign account. At collection the account held 2,000 tADA. Both contributors were paid in full and the campaign closed. The stranger's 1,000 tADA stayed locked in the campaign. `README.md` already warns against reusing the account.

## Leads from workstreams E to H

Each workstream also settled leads of its own, at `06f7126`.

| ID | Lead | Result |
| --- | --- | --- |
| E-01 | The opening lock fails for a retry that spends another wallet output, or after a fast clock | Confirmed offline. CS-008, which completes CS-003 |
| E-02 | The chain data source can freeze an implausible governance lifetime into a campaign | Confirmed offline. CS-007 |
| E-03 | A compromised API can make a confirmed pledge look expired, so a second pledge is signed | Confirmed offline. CS-009 |
| E-04 | Every relay error, including a definite wallet refusal, is reported as "unavailable" and locks for the TTL | Changed in `27633a1`. The lock stays, and the notice now quotes the wallet as plain text |
| E-05 | A wrong device clock blocks signing with a message about the index | Confirmed offline. CS-010 |
| E-06 | A compromised API can serve a fabricated, never-relayed submission as proof, which hides the refunds | Changed in `abee4b4`. The page now says that DRepTalk reported the submission and names the recovery tool for an independent check. The browser still checks only the consistency of the view |
| E-07 | False prices below the CS-004 limits pass without warning | Accepted. What CS-004 leaves: `min_fee_b` ×10 gives a 1.94 tADA fee instead of 0.56 |
| E-08 | The preview amounts shown could differ from the signed body | Refuted. All come from one `build()` call, and `checkPreview` ties bytes, body and ID together |
| E-09 | A hostile wallet changes what is signed | Refuted. Changed inputs, accounts, keys, signatures and bodies are all refused before relay |
| E-10 | A lost relay response or a second tab gets a second signature | Refuted. The pending lock refuses it, and both would spend the same state output |
| E-11 | A rollback after confirmation releases the lock | Refuted. The observed record restores the lock until the TTL |
| E-12 | A stale or false state leads to a second pledge without a warning | Refuted for stale, lagging or hostile-Koios data, because any retry spends the same state output. Only a compromised API can do it: CS-009 |
| E-13 | A false View or Context value makes the user sign away principal | Refuted. The script refuses a forged state. The worst signed cost is the CS-004 fee limit (E-07), apart from CS-007 |
| F-01 | The pledge guidance never states "leave at least 2 tADA or pay the exact remainder". The refusal blames "the final slot" with seven slots open, and the wallet opens before the amount is checked | Confirmed, Low. CS-020, together with L-11 |
| F-02 | The signing preview does not take focus, and Cancel drops it to the page body | Confirmed, Low. CS-021 |
| F-03 | Direction overrides and invisible characters change how the frozen proposal reads | Confirmed, Low. CS-022 |
| F-04 | The page shows any API error text as its own alert | Confirmed, Low. CS-023 |
| F-05 | No test ties the preview and summary to the signed bytes and the chain | Confirmed, test gap. 26 of 28 display changes went unnoticed. CS-024 |
| F-06 | Markup in the proposal text is run or injected | Refuted. React shows it as text. In Chromium no script ran and no element was added |
| F-07 | Long unbroken strings break the mobile layout | Refuted. No overflow at 390 or 1180, also with the details open |
| F-08 | A preview row differs from the signed transaction | Refuted. All rows matched the decoded bytes for pledge, submit, collect-return, claim, refund, opening, a state top-up and a payout top-up. CS-024 keeps these tests |
| F-09 | The summary, history or receipts disagree with the chain | Refuted. They matched the fixture ledger. CS-024 keeps these tests |
| F-10 | A date is wrong because of the time zone or the slot conversion | Refuted. An independent formula agrees under UTC, UTC+14 and UTC−3:30, and in Chromium at UTC+14 |
| F-11 | The page's cost text contradicts README "Costs and stray value" | Refuted. Consistent. The one omission is F-15 |
| F-12 | The draft link can point to another or hostile thread | Refuted by reading. The slug pattern is fixed, it is in the script hash, and the server accepts only the author's own open draft |
| F-13 | The recovery file has an unsafe or wrong name or content | Refuted. Real Chromium downloads restore, and the receipt amounts are right. Cosmetic: the instructions inside the file say `receipt.json`, while the saved name is `cosponsor-….json` |
| F-14 | The signing step fails on a phone or with the keyboard at 390, 910 or 1180 | Refuted, apart from the focus fault in F-02 |
| F-15 | The page does not repeat README's warning not to reuse the return account | Changed in `abee4b4` and `facf6d6`. The page warns under "Deposit return" |
| F-16 | The collection preview names neither the amount withdrawn nor the excess that stays locked | Changed in `abee4b4`. A "Collected" row shows both amounts |
| F-17 | The pledge preview looks the same for a top-up and for a new payout key that uses a slot | Changed in `abee4b4`. A "Payout key" row shows the slot or the new total |
| F-18 | "Valid until" shows five minutes, but the server refuses after 90 slots and the page after 180 seconds | Changed in `abee4b4` and `b7c2dd8`. The preview says how long to sign, and the server says when a preview is too old |
| G-01 | A symlinked `node_modules` drops the kit's package records and notices | Confirmed offline. CS-014 |
| G-02 | `verify` accepts rewritten instructions and unknown fields | Confirmed offline and on the ledger. CS-015 |
| G-03 | `recover` prints a preview before a write that fails | Confirmed on the ledger. CS-016 |
| G-04 | An unreachable source is not named | Confirmed on the ledger. CS-017 |
| G-05 | Ogmios 7.0.0 never lists the campaign account, so every action needs `--socket` | Confirmed on the ledger. CS-018 |
| G-06 | No test runs the CLI `inspect` | Confirmed: a mutant passes all tests. CS-019 |
| G-07 | The local ledger's recovery child skips campaign-only exports, `restore()` and nonces | Confirmed on the ledger. CS-019 |
| G-08 | A hostile Kupo can make a forged receipt pass | Accepted, and stated in RECOVERY.md in `5cb954c`. No loss: the payout comes from the state checked through Ogmios |
| G-09 | RECOVERY.md names no independent source for the kit's hash | **Open.** RECOVERY.md can only name a second place for the hash once the owner has chosen one |
| G-10 | The kit bundles fast-check and pure-rand (155,339 bytes) through `effect` | Accepted. `Schema.js` in `effect` itself calls fast-check, and Evolution SDK uses `Schema` throughout, so no narrower import drops it |
| G-11 | Kupo and Ogmios disagree (behind, ahead, old datum, no rows) | Refuted. Each case refused, pass-through control accepted |
| G-12 | Kupo history missing (late index, pruned, down) | Refuted. Receipt path refuses with "Incomplete Kupo history"; campaign-only path works |
| G-13 | Wrong network | Refuted. Refused in each direction, magic-42 control accepted |
| G-14 | Altered export, receipt, wallet or kit file | Refuted, apart from G-02. 12 export, 7 receipt and 5 wallet edits refused |
| G-15 | CS-005 payout forms in refunds and claims | Refuted. Three forms, each in a refund and a claim, confirmed on the ledger and read by the kit and the website |
| G-16 | A nonce campaign (CS-003) cannot recover | Refuted. Both nonce campaigns closed through the kit |
| G-17 | Kit integrity and reproducibility | Refuted. `shasum -c` OK, manifest matches, ZIP rebuilds byte for byte |
| G-18 | A third-party fee payer redirects a repayment | Refuted. Sponsored builds paid the recorded address the exact amount |
| G-19 | CLI output files can be overwritten | Refuted. Never overwritten; the preview problem is G-03 |
| H-01 | A row that cannot be loaded blocks the sync queue for good | Confirmed. Two such rows stopped every refresh in 6 runs. CS-011 |
| H-02 | A template change cuts the website off from existing campaigns | Accepted, with a deployment rule in `cosponsor/README.md` since `5cb954c`. `GET` returns 409 and evaluations fail with "Unknown campaign.". The standalone kit with the old bundle still works |
| H-03 | Unsigned openings store about 458 KB per request of 1.3 KB, and are never deleted | Confirmed. CS-012 |
| H-04 | One anonymous campaign read makes 6 uncached Koios requests on the shared token | **Open.** The route allows 40 reads a minute per address. A limit of 15 without a session was tried and dropped: in the browser test, wallets behind one address used it up in under a minute, and a refused read also closes an open preview. Caching belongs with L-06. The README asks for a separate Koios token since `5cb954c` |
| H-05 | `cosponsor_events` is rewritten on every refresh but never read | Removed in `8525a93` |
| H-06 | The pin's seven-day grace restarts only when the browser fetches the document, not on `head` or `create` | Changed in `6a0e25e`. `head` and `create` restart the period, and the document of a confirmed campaign is kept until its earliest return date |
| H-07 | The kit packager credits only top-level packages | Refuted. All 9 bundled packages are top-level today (`scripts/cosponsor/package.mjs:31-35`) |
| H-08 | CI supply chain: Playwright download, tool checksums, transitive `esbuild`, no `paths` filter | Changed in `bf5ec04`: digests recorded and compared, version comments, a `paths` filter. The Playwright download is accepted for a read-only job |

## Independent check

A fresh agent tried to disprove CS-002, CS-003 and CS-005 from the cards alone, and repeated the ledger proof. None was disproved. It found these faults, which are now fixed:

- The CS-002 patch broke the recovery test.
- The CS-003 patch let a second opening be signed while the first was pending.
- Two documented checks failed once CS-002 was applied.
- CS-003 was rated Medium. It is now Low.
- CS-002 did not mention the option without a contract change.

The corrected patches were tested again by the audit session, not by the agent.

**Workstreams E to H.** A fresh agent tried to disprove the two Medium cards, CS-007 and CS-012, using only the cards, the patches and the proofs. Neither was disproved. It found:

- CS-012 was rated Low for an isolated rehearsal database that the repository does not have. It is now Medium.
- The CS-012 patch counted openings before the Koios calls and inserted the row after them, so six openings sent at once all registered. The patch now counts and inserts in one statement, and a third test sends openings together.
- CS-007 gave the ceiling as about 20,000 epochs. It is about 20.8 million. The rating stays Medium, but it would be High if "documented dates" meant the general timing in the documentation. That is now an owner decision.

It also confirmed CS-007 through the Worker route, the compiled script and the campaign page. The audit session, not the agent, tested the corrected CS-012 patch again.

## Checks repeated

| Check on `d1a4609` | Result |
| --- | --- |
| Contract, budgets, both evaluation replays, recovery, type check, lint, build, browser | Passed |
| Focused tests | 74 passed |
| Full repository tests | 7,402 passed, 5 skipped |
| Local ledger, `--relaxed` | Passed. 2,055 test ADA repaid |
| `npm audit` | Not run then. Run on 21 December 2026, see the last section |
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

## Workstreams E to H patches together

CS-007 to CS-024 were applied in number order to a copy of `06f7126`, one commit each, from the files in [patches](patches/). Checks on 21 December 2026:

| Check | Result |
| --- | --- |
| Contract | Passed. 25 properties. `plutus.json` is unchanged, so the template stays `4e799a24…` and the recorded public evaluations stay valid |
| Focused tests | 181 passed, in 18 files |
| Full repository tests | 7,509 passed, 5 skipped |
| Type check, lint | 0 errors. 32 lint warnings and 42 infos, as at `06f7126` |
| Budgets | Passed |
| Recovery | Passed. The kit's `recover.mjs` is now `bf370f3c3030d1b10eea709f7f4eccc98b858ee36d9f878f4b27add42fdfc155`, with 9 bundled packages |
| Build, chunk check, browser test | Passed |
| Local ledger | Passed. Three campaigns reconciled in 40.8 s, and 2,255 test ADA repaid |
| Code guard tool, every check | 126 checks: 122 caught and 4 with no effect, in 96 minutes with 2 workers. The first full run also counted a comment that CS-013 adds (`[id].ts:212`, "Reasons come from check()") and reported it as not caught. The tool now skips comments, and at `06f7126` it still selects the same 123 checks |
| `test:cosponsor:devnet -- --evidence` | **Not run.** It overwrites tracked evidence. It belongs to batch 2 in [FIX-ORDER.md](FIX-ORDER.md) |

The code guard tool's first run stopped at its control step. The test "does the same when opening a campaign" (CS-021) waited for the preview longer than the 1-second default of `findByText`, while the audit session was generating documents on the same machine. The same wait exists at `06f7126` (`src/components/cosponsor/Campaign.dom.test.tsx:182`). Two copies running the same tests at once then passed 181 of 181 each, and the tool was run again on an otherwise idle machine. A longer timeout on these waits would make the tool less sensitive to load.

## Checks that need the network

Run on 21 December 2026 at `e007abf`, with the owner's approval. `package-lock.json`, `scripts/cosponsor/install-tools.sh` and the workflows are the same as at `06f7126`.

| Check | Result |
| --- | --- |
| `npm audit --omit=dev --audit-level=high` | Passed: no High or Critical advisory. 8 Moderate in production dependencies, listed below. None reaches CoSponsor code or the recovery kit |
| `npm audit`, all dependencies | 17 Moderate, no High or Critical. The 9 not listed below come from `@effect/platform` under `@evolution-sdk/devnet` (GHSA-chp3-j5qr-2vfr, cookie attribute injection in `makeCookie()`), which only the local devnet tests load |
| Recovery kit | None of its 9 bundled packages has an advisory: `@evolution-sdk/evolution` 0.7.1, `@noble/hashes`, `@scure/base`, `bech32`, `blakejs`, `effect` 3.22.2, `fast-check`, `pure-rand`, `zod` |
| Tool checksums | All 8 pins in `install-tools.sh` match upstream. For cardano-node 11.2.4, Kupo v2.12 and Ogmios v7.0.0, each pin equals the SHA-256 digest GitHub records for that release file. Aiken v1.1.17's files predate those digests; both pins equal the `.sha256` files published with the release. cardano-node's pins also equal its published `cardano-node-11.2.4-sha256sums.txt`. Kupo and Ogmios publish no checksum file |
| GitHub Action SHAs | All 4 match their version tags: `actions/checkout` `3d3c42e5…` is v7.0.1, `actions/setup-node` `949feb24…` is v7.1.0, `actions/cache` `55cc8345…` is v6.1.0, `actions/upload-artifact` `cf430e03…` is v7.0.2. Each commit is in the history of the action's default branch, so none comes from a fork. `cosponsor.yml` has no version comments (H-08) |

The Moderate advisories in production dependencies:

| Package | Advisory | Reached? |
| --- | --- | --- |
| `css-what`, `css-select` and `svgo`, through `astro` 7.4.14 and `@astrojs/cloudflare` | GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942, GHSA-9j36-46c5-8qff | No. Astro loads `svgo` only when `svgOptimizer` is set, and `astro.config.mjs` does not set it. The fix npm offers is a downgrade of `astro` to 5.15.9 |
| `semver` 7.8.5 under `sharp` 0.35.5 | GHSA-rfgr-cjwv-66j6, slow parsing of a crafted range | No. `sharp` parses only its own `engines.node` range. `npm audit fix` updates it |
| `satori` 0.15.2, through `workers-og` 0.0.27 | GHSA-wx4j-mvgx-mqwp, text not escaped in the SVG it generates; fixed in 0.33.5 | Yes, outside CoSponsor. The social preview cards (`src/lib/og/templates.ts`) show governance action titles and DRep names, which anyone can set on chain. The SVG is converted to PNG and only the PNG is served, so no markup reaches a browser. The worst case found is a crafted title that changes what its own preview picture shows. `workers-og` 0.0.27 pins `satori` ^0.15.2, so the fix needs a newer `workers-og` or an npm `overrides` entry, then a check that the cards still render |

None of this changes a CoSponsor card or the fix order. The `satori` item is for the app's owner and is not a CoSponsor finding.

## Batch 2 on the branch

Applied on 21 December 2026 on `fix/cosponsor-audit-batch-2`, from `93a75db`. After the 18 card commits the tree was identical to the tested stack. The follow-up commits come from the owner decisions in [FIX-ORDER.md](FIX-ORDER.md#owner-decisions) and from the problems below.

| Check | Result |
| --- | --- |
| Each fix with a test, with and without it | The tests of CS-007 to CS-018 and CS-020 to CS-023 fail without the fix and pass with it. CS-019 and CS-024 close test gaps, so their tests pass either way |
| Contract tests, budgets, Preprod and Preview replays | Passed. The script hash is unchanged |
| Focused tests | 194 of 194. `evidence.mjs` now requires at least that many |
| Full repository suite | 7,522 passed, 5 skipped at `74d4cb9`. The one test added after that is in the focused tests |
| Type check and lint | 0 errors. The same 32 lint warnings as before |
| Recovery kit | Passed. `recover.mjs` is still `bf370f3c3030d1b10eea709f7f4eccc98b858ee36d9f878f4b27add42fdfc155` with 9 bundled packages, also with a symlinked `node_modules` |
| Build, chunk check, browser test | Passed at 390, 910 and 1180 |
| Migrations 0143 and 0144 on a database with rows | Rows kept, equal documents merged |
| Local ledger | Passed in 41.0 s, 2,255 test ADA repaid |
| `test:cosponsor:devnet -- --evidence` | Passed in 243.7 s, 2,255 test ADA repaid. Recorded in `d1737a2`, verification record in `c9c75f1` |
| Display changes (`display-mutants.mjs`) | 34 of 34 caught. Six are new, for the new preview rows |
| Code guard tool, every check | 126 checks: 122 caught and 4 with no effect, in 8 minutes with 3 workers. The full run reported `[id].ts:182` as not caught. With the test in `784877b` it is caught |

Problems found while applying the batch, all fixed on the branch:

- **CS-023 hid messages that CS-012 and CS-013 add.** The page shows only listed error texts, and three new ones were not on the list. A user saw "Preprod service is unavailable" instead of the reason. The combined run of the 18 patches missed this, because no test compared the two sides. Both now use `src/lib/cosponsor/errors.ts` (`1ae13ce`).
- **The sign-in check for opening a campaign had no test.** The code guard tool listed it as having no effect, which stopped being true with CS-013 (`81d70c7`).
- **The check for a preview slot ahead of the chain had lost its test.** `b7c2dd8` split the old check in two, and the existing test reached only the new half. The code guard tool found it (`784877b`).
- **The return account warning moved later rows into the wrong column.** The browser test now checks the columns of every list (`facf6d6`).
- **Some tests ran out of time on a busy machine.** They have longer limits (`e471efa`, `9cfccf1`).
- **The code guard tool also ran the long contract tests.** `--exclude` has no effect with this vitest setup. The tool now names its test files, runs the likeliest ones first, and no longer counts a timeout, or a failure without a named test, as caught.

Not tested on this branch: real wallets, real Preprod timing and the CI workflow itself, which runs only on a pull request or a push to `main`. The next steps are in [HANDOFF.md](HANDOFF.md).
