# CoSponsor audit plan

**Status, 21 December 2026:** workstreams A to H are done: A to D at `d1a4609`, E to H at `06f7126` after the first six fixes. The checks that need the network were run on 21 December 2026, with the owner's approval. See [REGISTER.md](REGISTER.md) for the results and [FIX-ORDER.md](FIX-ORDER.md) for the fixes. The text below is the plan as written before the work.

Scope is the branch `feat/cosponsor-local-ledger` at `d1a4609`, compared with `main` at `4b528d3` (86 files). Script template `b8dbecbb45f9ce57af136d63972edd89ba26ca4bb3712839fd9374ad`.

The audit session finds and proves problems. It does not fix them. Each finding becomes a fix card that a later session can carry out without this conversation. This audit does not replace the independent Cardano review required by [ASSESSMENT.md](../ASSESSMENT.md).

## 1. Rules for the audit session

1. Record `git rev-parse HEAD` and the template hash first. If either differs from the values above, recheck section 3 before using it.
2. Change nothing outside `cosponsor/audit/`. Build mutants and attack tests in a scratch copy made with `git archive HEAD`.
3. Use the local ledger and offline evaluation only. No public network calls, wallets or real keys.
4. Do not commit or push `cosponsor/audit/` until the owner decides. The branch lives on GitHub, and [CONTRIBUTING.md](../../CONTRIBUTING.md) asks for private vulnerability reports.
5. Docs and comments are claims to test, not evidence.
6. A negative test counts only if the same transaction passes before the one change under test. In `src/lib/cosponsor/*.test.ts`, 42 lines use a bare `toThrow()`, which accepts any error.

## 2. What counts as a finding

| Severity | Meaning |
| --- | --- |
| Critical | Someone else can take principal, or it can be lost for good without a mistake by its owner |
| High | Principal is locked past the documented dates, a user signs something materially different from the preview, or website and standalone recovery both fail |
| Medium | A campaign can be blocked cheaply, website recovery fails while the standalone tool works, or balances are wrong |
| Low | Limited effect, misleading text, or an operational weakness |
| Test gap | The rule is correct today, but no test fails if it is removed. Note the severity of the rule it protects |

Assume these attackers: an outside contributor, any fee payer, the campaign opener, someone watching unconfirmed transactions, a wrong or hostile chain data provider, a compromised DRepTalk API, and a wallet that returns unexpected data.

Every lead ends as **Confirmed**, **Refuted** (with the test or source that disproves it) or **Owner decision** (works as designed, but the owner must accept the risk). A lead is never dropped without a reason.

## 3. Starting point

Measured on 20 December 2026 on this commit, with the cached pinned tools and Node 26.15.1.

| Check | Result |
| --- | --- |
| `npm run test:cosponsor:contract` | Passed. 17 properties, and the pinned script reproduces from source |
| `NODE_OPTIONS=--no-experimental-webstorage npm run test:cosponsor` | 74 tests passed |
| `npm run test:cosponsor:local` | Three campaigns reconciled, 2,055 test ADA repaid, 40.9 s |
| Guard removal trial | Five of six removed guards went unnoticed by the Aiken properties and `campaign.test.ts`. See CS-001 |

Not run yet: budgets, evaluation replays, standalone recovery, the browser test, type check, lint and the full repository suite. Workstream A covers them.

### Leads to resolve

These come from reading the code. Only CS-001 is confirmed.

| ID | Lead | Where | How to settle it | If true |
| --- | --- | --- | --- | --- |
| L-01 | Seven 2 tADA pledges use seven of the eight slots. One last key must then supply the whole remainder. The attacker gets the 14 tADA back after cutoff | `cosponsor/lib/pool.ak:100` | Local ledger: fill seven slots, then try two ordinary pledges | Medium, owner decision |
| L-02 | The builder uses the registration certificate that needs no script witness (`builder.ts:288`), and opening requires that certificate. Anyone who sees the script hash first may register it and make the opening fail | `cosponsor/validators/campaign.ak:66` | Local ledger: register the script credential from another wallet, then submit the opening. Record who can learn the hash beforehand | Medium |
| L-03 | A valid transaction from another builder could use an encoding that `event()` or `payment()` refuses. One cheap pledge could then make the website treat the campaign as stale until it ends | `src/lib/cosponsor/chain.ts:58`, `:184` | Re-encode valid pledge and payout transactions (indefinite lengths, split byte strings, other set and output forms). Submit locally, then run `readChain` on each accepted one | Medium, or High if standalone recovery also fails |
| L-04 | Fee and collateral rates come from the chain data provider with no upper limit. The wallet step also picks the largest output as the fee input. A wrong response could inflate the fee, and only the preview would show it | `src/lib/cosponsor/builder.ts:28`, `wallet.ts:85` | Multiply each price field in a fixture and record the fee and collateral the user would be asked to sign | Medium or High |
| L-05 | Sync handles two campaigns per run and includes every unopened record from the last 24 hours. One signed-in author may be able to delay updates for real campaigns | `src/lib/cosponsor/store.ts:64`, `src/pages/api/cosponsor/[id].ts:200` | Workers test: insert many unopened campaigns and count the runs until a live one refreshes | Low or Medium |
| L-06 | Each campaign read replays the full history. Many small top-ups may exceed Worker limits. The read stops at 10,000 transactions | `src/lib/cosponsor/chain.ts:465` | Work out the largest history for a 1,000 tADA target, then measure requests, bytes and CPU time | Low on Preprod, recheck before mainnet |
| L-07 | Collection checks the amount in the return account, not where it came from. Another proposal returning to the same account could trigger an early payout and strand the real deposit | `cosponsor/validators/campaign.ak:108` | Model both orders. Confirm contributors are still paid in full and see who bears the loss | Probably Low. Partly documented |
| L-08 | The API replaces every evaluation error with one message and logs nothing | `src/pages/api/cosponsor/[id].ts:202` | Review with the owner | Low |
| L-09 | IPFS cleanup does not know about campaigns. Its seven-day grace period exceeds the longest five-day funding window, so a problem needs delayed sync as well | `src/lib/governance/pinCollector.ts:48` | Confirm that a submitted action is imported before the grace period ends, including after a sync outage | Probably refuted |

## 4. Workstreams

Do A first. B, C and D cover the contract and come before E to H. Add every new lead to the register as soon as it appears.

### A. Reproduce the claims

Run the full sequence in [README.md](../README.md#reproducing-the-assurance-run), except `test:cosponsor:devnet -- --evidence`, which overwrites tracked evidence. Use `npm run test:cosponsor:local -- --relaxed` instead. Then run `npm run typecheck`, `npm run lint` and the full test suite. Run the local ledger on its own because its fast clock is sensitive to load.

**Done when** every command has a recorded result and `git status` shows only `cosponsor/audit/`.

### B. Attack each contract action

Start from a valid transaction, change one thing, and evaluate it against the compiled script. Repeat the important cases on the local ledger, since offline evaluation skips ledger rules such as balance and witnesses.

| Action | Try to |
| --- | --- |
| Open | Skip the seed, mint two tokens or a second name, add another policy, start with credits or extra ADA, send the state elsewhere, use bad settings (target below minimum, return before cutoff), open after cutoff |
| Pledge | Credit a key that did not sign, credit more than was paid, change another contributor's credit, reorder credits, exceed the target, use a ninth key, pledge at or after cutoff, use an unbounded validity range |
| Submit | Change any proposal field, add a second proposal, submit below target or after cutoff, change credits, add outputs, inputs, certificates or withdrawals |
| Collect | Collect early, withdraw from another account, keep surplus, collect twice, change credits, add a second withdrawal |
| Claim and refund | Redirect, underpay, pay a key twice, pay from a submitted state, refund before cutoff, count the change output as a payout, attach a token, datum or script to a payout, lower the excess, reorder payouts |
| Any | Spend two campaigns together, spend an output without the token, use the publish, vote or propose purposes, attach a reference script to the state, send the token to a different stake address |

Also generate random sequences of actions and compare the contract with `transition()` in `campaign.ts`. After every step, check that principal paid in equals principal outstanding plus principal repaid.

**Done when** every cell has a named test with a passing control, and no sequence breaks the balance.

### C. Remove every guard

The three contract files hold 61 `expect` statements before their tests. Make one mutant per statement, one per `&&` or `||` operand, one per boundary (`<` to `<=`) and one per returned condition.

For each mutant, in a scratch copy:

1. Apply one exact text replacement and assert that it matched once.
2. Run `aiken check --seed 42001` **without `-D`**. With `-D`, an unused variable counts as a failure and looks like a caught mutant.
3. Run `aiken build`, then `node scripts/cosponsor/blueprint.mjs` to write the mutant into the copy's `script.json`.
4. Run `campaign.test.ts` and the new attack tests. Exclude tests that compare recorded evidence, since any script change breaks them.
5. Record which named test failed.

Always include an unmodified control. Link `node_modules`, copy `cosponsor/build/packages`, and run at most three mutants at once. The trial took 21 seconds for seven copies.

Do the same by hand for the `check()` calls that protect signing in `wallet.ts`, `client.ts` and `chain.ts`.

**Done when** every mutant is caught by a named test, recorded as a test gap with a test that catches it, or explained in writing as having no effect.

### D. Compare the two transaction encoders

`body.ak` rebuilds the submission byte for byte, so it must agree with `builder.ts`. A mismatch blocks submission.

- Test integer sizes around 23/24, 255/256, 65,535/65,536 and 2^32 for fee, change, collateral, deposit and output index.
- Test URL lengths 24, 127 and 128, state data around 255/256 bytes, and one to eight credits with and without stake keys.
- Test change addresses with and without a stake key, and both input orders.
- Decode each body with `cardano-cli` as an independent third reading.

**Done when** generated valid submissions all pass, and changing any single field or byte makes the script refuse.

### E. Signing and chain data

Use hostile fixtures for Koios, the DRepTalk API and the wallet.

- For each field in `View`, `Context`, `Snapshot` and `Parameters`, record what happens if it is false: refused, harmless failure, misleading display, or loss.
- Check that the unsigned bytes, transaction ID and preview all come from the same object, and that nothing can change between review and signature.
- Test replaced inputs, a switched account, extra or missing signatures, a changed body, a lost relay response, two open tabs, a wrong device clock, and a rollback after confirmation.
- Show that a stale or false state can never lead to a second pledge without a warning.

**Done when** the field table has no empty cells.

### F. What the user sees

Compare every amount, address, date and status in `Campaign.tsx`, `Open.tsx` and `Shared.tsx` with the decoded transaction or chain state. Check the cost text against `README.md`. Check hostile metadata text, the draft link and the downloaded recovery file. Check keyboard use and mobile layout of the signing step.

**Done when** each displayed value has a source and a test, or a card.

### G. Recovery without DRepTalk

From a clean folder, build and verify the kit, then follow [RECOVERY.md](../RECOVERY.md) literally with the website and database off. Cover campaign-only and receipt files, missing Kupo history, disagreement between Kupo and Ogmios, a wrong network, altered files and existing output files. Include the unusual encodings from L-03.

**Done when** a refund and a claim both succeed on the local ledger using only the documented steps. The published kit accepts Preprod only, so state which parts needed the test-only local mode.

### H. Server, sync and supply chain

- API: sign-in, ownership of the draft, same-origin check, rate limit, body size, error handling, use of the Koios token.
- Database: migration on a fresh and an existing database, racing refreshes, rollback, draft deletion.
- Gate: the feature stays off on mainnet and when either variable is missing, in the app and in the sync worker.
- Existing features: the ordinary governance submission still works with the feature off and on.
- CI and tools: pinned actions and checksums, permissions, the kit's bundled dependencies, and `npm audit --omit=dev --audit-level=high`.

**Done when** each changed file outside `cosponsor/` has been read in full against `main`.

## 5. Proving a finding

1. Reproduce it with a test or a local ledger run. Save the code in the card, not only in scratch.
2. Give Critical, High and Medium cards to a fresh agent with the repository and the card only. Ask it to disprove the finding and to repeat the proof.
3. If the agent has to ask a question, the card is incomplete. Fix the card.
4. Try the proposed fix in scratch. The new test must fail before it and pass after it, and the focused suite must still pass.
5. Mark anything not tried as **untested** in the card.

## 6. Output

```text
cosponsor/audit/
  PLAN.md          this file
  REGISTER.md      every lead and finding, one line each, with its status and card
  COVERAGE.md      every changed file, contract guard and plan check, with its result
  findings/CS-001.md and so on
  FIX-ORDER.md     the instructions for the fixing session
```

Related places with the same cause share one card. Different causes get separate cards, even in the same file.

### Fix card template

```markdown
# CS-000 Short statement of the problem

Severity · Status · Found at commit · Changes the script hash: yes/no

## Problem
What goes wrong, who can cause it, what it costs them, and who loses what.

## Where
File and line, with the current code quoted so it can be found if lines move.

## Proof
Complete test or commands, with the actual output.

## Cause
The missing or wrong rule.

## Fix
Numbered edits with exact before and after code. Say why this fix was chosen
and which tempting alternative is wrong.

## Tests to add
Complete code, the file it goes in, and proof that it fails without the fix.

## Also update
Docs, evidence files, hard-coded hashes and counts.

## Verify
Commands to run and the expected result of each.

## Needs from the owner
Decisions or permissions. Write "None" if there are none.

## Depends on
Cards that must come first or that touch the same code.

## Done when
A short list that can be checked.
```

A card is not finished if it says "consider", "improve" or "add validation" without the exact change. If there is a real choice, describe each option, recommend one and list it under "Needs from the owner".

### FIX-ORDER.md

Group the cards in this order:

1. **Owner decisions.** Settle these first, because they can change the contract.
2. **Tests only.** Land these before any contract change so they protect it.
3. **Contract changes.** Make all of them in one batch. Any edit that changes the compiled script changes its hash and invalidates the recorded evidence.
4. **Off-chain, server and UI fixes.**
5. **Documentation.**

After a contract batch, the fixing session must:

1. Run the Aiken checks, then `aiken build` in `cosponsor/`, then `node scripts/cosponsor/blueprint.mjs` from the root. The contract command fails at `--check` until this is done.
2. Run `npm run test:cosponsor:bounds -- --record` and review the difference.
3. Ask the owner, then run both `cosponsor:preprod-evaluation` and `cosponsor:preview-evaluation` with `-- --synthetic --record`. These send unsigned test transactions to public Koios servers.
4. Run `node scripts/cosponsor/evidence.mjs --record-dependencies`.
5. Run the rest of the README sequence, including `test:cosponsor:devnet -- --evidence`, then `evidence.mjs --record-verification`.
6. Replace the old hash in `ASSESSMENT.md`, and update the test counts in the docs and in `evidence.mjs`.

## 7. When the audit is complete

- Every changed file, guard and workstream check has a result in `COVERAGE.md`. Anything skipped has a reason.
- Every lead is Confirmed, Refuted or Owner decision.
- Every confirmed finding has a finished card, and every Critical, High and Medium card has survived step 2 of section 5.
- `FIX-ORDER.md` lists every card exactly once.
- The closing summary gives counts by severity, what was not tested, and whether anything blocks a Preprod trial.

## 8. First card

The draft that stood here is replaced by [CS-001](findings/CS-001.md), which covers every contract rule and not only five.

One correction to that draft: it said `tsc` reported nothing. `tsc` stops at a deprecated setting in `tsconfig.json` before it checks any code, so that proved nothing. Use `npm run typecheck`.
