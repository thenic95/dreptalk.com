# Fix order

**Status, 21 December 2026:** both batches are applied. Continue with [HANDOFF.md](HANDOFF.md).

Instructions for the session that applies the fixes. It needs this folder and the repository, nothing else. Each patch was tested in this order.

## Before you start

1. `git status` must show only `cosponsor/audit/`. Work on a new branch from `d1a4609`, or from a later commit of `feat/cosponsor-local-ledger`.
2. If the code has moved on, apply patches with `git apply --3way` and compare the result with the card.
3. On Node 26, set `NODE_OPTIONS=--no-experimental-webstorage` for the tests.
4. Run the local ledger on its own. It is sensitive to load.

## 1. Owner decisions

| Decision | Card | Status |
| --- | --- | --- |
| How to stop small pledges from using up the slots | CS-002 | **Decided on 21 December 2026: option A**, the even-share rule. The first pledge of a 1,000 tADA campaign rises to 125 tADA |
| Whether this folder may be pushed | none | **Decided on 21 December 2026:** pushed together with the fixes on `feat/cosponsor-local-ledger` |

## 2. Tests only

```sh
git apply cosponsor/audit/patches/CS-001.patch
git apply cosponsor/audit/patches/CS-006.patch
npm run test:cosponsor:contract   # 21 properties
npm run test:cosponsor            # 140 tests
```

Commit each card separately.

## 3. Contract

The owner chose option A. Needs CS-001.

```sh
git apply cosponsor/audit/patches/CS-002.patch
npm run test:cosponsor:contract   # 25 properties
npm run test:cosponsor:local      # 2,255 test ADA repaid
npm run test:cosponsor:recovery
```

The patch already contains the new `script.json`. Until the evidence is made again, one focused test fails, "reconciles all three recorded campaigns".

## 4. Website and tools

```sh
git apply cosponsor/audit/patches/CS-005.patch
git apply cosponsor/audit/patches/CS-004.patch
git apply cosponsor/audit/patches/CS-003.patch
npm run typecheck && npm run lint
npm run test:cosponsor:recovery
```

These also apply without CS-002, and in any order. Publish the new recovery kit before the website change from CS-003 goes live.

## 5. Documentation

Nothing separate. Each patch carries its own text changes.

## After the contract batch

Skip steps 2 and 3 if CS-002 was not applied.

1. In `scripts/cosponsor/evidence.mjs:204`, raise the minimum of 74 to the number of focused tests that now pass.
2. `npm run test:cosponsor:bounds -- --record`, then review the difference in `evidence/bounds.json`. Fees should rise by about 2,200 lovelace.
3. **Ask the owner first.** Then run `npm run cosponsor:preprod-evaluation -- --synthetic --record` and `npm run cosponsor:preview-evaluation -- --synthetic --record`. They send unsigned test transactions to public Koios servers. If a record is refused with "Review updated protocol parameters", the network has moved to a new epoch since the pinned parameters were saved. `evidence.mjs` requires both to share an epoch. For Preview, save the current response of `epoch_params?limit=1` as `evidence/preview.json`, check that only `epoch_no`, `nonce` and `block_hash` changed, record again, and update the Preview date and table row in `ASSESSMENT.md`.
4. `node scripts/cosponsor/evidence.mjs --record-dependencies`.
5. Run the full sequence in [README.md](../README.md#reproducing-the-assurance-run). It includes `test:cosponsor:devnet -- --evidence`.
6. `node scripts/cosponsor/evidence.mjs --record-verification`.
7. With CS-002, update `ASSESSMENT.md`: the hash in line 44, and 255 tADA instead of 55 tADA in line 50.

## Finished when

Applied on 21 December 2026 on `feat/cosponsor-local-ledger`, commits `38186a4` to `fcfed1c`, and pushed with this folder. Node 26.15.1 was used, because Node 24 was not installed. Both guard tools were run on the result. The code guard tool found two tests that CS-003 and CS-005 had made too loose. `6603f1c` tightens them. A new run of the patches needs that commit as well.

- [x] `npm run test:cosponsor` passes without exceptions: 145 of 145 at `6818305` and at `6603f1c`.
- [x] `npm run test:cosponsor:local` passes: 2,255 test ADA repaid. The release run `test:cosponsor:devnet -- --evidence` also passed.
- [x] The evidence files and `ASSESSMENT.md` show the same script hash, `4e799a24…`.
- [x] The status of each card in [REGISTER.md](REGISTER.md) is updated.
- [x] Workstreams E to H are done. Their cards are in batch 2 below.

## Batch 2: workstreams E to H

Cards CS-007 to CS-024 were found at `06f7126`, after the first six fixes. None of them changes the script hash, so the recorded public evaluations stay valid and no Koios step is needed. Work on a new branch from `06f7126` or later.

### Owner decisions

On 21 December 2026 the owner asked for the problems in this file to be fixed, without choosing between options. So the recommendations were followed. Each change is a commit of its own and can be reverted alone. Rows marked **Open** still need the owner.

| Decision | Recommendation | Result |
| --- | --- | --- |
| CS-007 bound: A: 1 to 15 epochs. B: exactly the Preprod value, 6 | A, which is in the patch. It follows the constitutional range (as recalled; not checked online) and survives a legitimate change. B stops new openings after any change | Done: A, in `c9699e0` |
| CS-007 severity: Medium if the dates are those shown on the campaign page. High if they are the general timing in `cosponsor/ASSESSMENT.md:78-83` | Medium. The independent check confirmed it on that reading | Medium |
| CS-007 review display: Show the earliest collection date in the pledge review (`Shared.tsx`, `TransactionReview`), not only in the Terms text | Not in any patch, and not tried. Workstream F did not take it up | Done in `abee4b4` |
| CS-007: Worker check | Make the same lifetime check in the evaluate route for `create` and `pledge`, so that a modified page cannot pass it either. Not tried | Done in `b7c2dd8`, for `submit` as well |
| CS-008 residual: After the TTL, a retry is allowed even if the first opening confirmed. The Open page does not list a draft's existing campaigns | Accept for the Preprod pilot. Later, list the draft's existing campaigns on the Open page | Accepted for the pilot |
| E-04: Keep the lock for every relay error, or tell a definite refusal apart | Keep the lock: a wallet error does not reliably show that the transaction never reached a node, so a refusal cannot be told safely from a lost response. Add the wallet's own message to the notice, as plain text cut to about 200 characters. Not tried | Done in `27633a1` |
| E-06: Accept by design, check the submission against a second source, or change the label | Change the label "Confirmed transaction matches the frozen Info Action" (`Campaign.tsx:202`) to say the submission was reported by DRepTalk. Point to the recovery tool for an independent check. Workstream F | Done in `abee4b4` |
| E-07: Accept the CS-004 limits, or tighten them | Accept. The fee goes to the network, is shown before signing, and cannot exceed 3 tADA | Accepted |
| E-08 hardening: Re-derive the shown fee, collateral, change and TTL from the body in `checkPreview` | Optional and low priority. No attacker path was found | Not done, optional |
| L-06 on mainnet: About 43,760 transactions are possible for a 100,000 ADA target. Each page poll replays the whole history | Before mainnet, cache parsed events per transaction so that reads are incremental. Linear extrapolation, not measured | **Open** until mainnet is planned |
| F-15: Should the page warn, next to "Deposit return", that the return account must not be used for other proposals or transfers? L-07 showed that a stranger's deposit sent there stays locked. Contributors are not affected | **Yes.** Add one sentence under "Deposit return" in `Shared.tsx`, for example "This account belongs to the campaign. Do not use it for other proposals or send ADA to it. Such ADA stays locked." Text only | Done in `abee4b4`, layout in `facf6d6` |
| F-16: Should the collection preview show the amount withdrawn and the part above the target that stays locked? In the test, 1,005 tADA was withdrawn and 5 tADA stayed locked, and no row said so | **Yes.** Add a "Collected" row with the withdrawal from the transaction body, and "of which X tADA stays locked" when it is above the target. Extend the `collect-return` test in CS-024 | Done in `abee4b4` |
| F-17: Should the pledge preview say whether the pledge tops up an existing credit or takes a new payout key? A new key uses one of eight slots for good | **Yes.** Add "Top-up: new total X tADA" or "New payout key: slot N of 8". The builder already knows which case it is. Extend the `pledge` test in CS-024 | Done in `abee4b4` |
| F-18: Should the preview say how long the user has to sign? "Valid until" is the real TTL of five minutes, but the server refuses after 90 slots with a generic message | **Keep the TTL row,** because it matches the bytes and CS-024 tests it. Add "Sign within about a minute and a half, or review again." Optionally make the server message say that the preview is too old | Done in `abee4b4`, server message in `b7c2dd8` |
| G-08: Should a receipt need a second history source, or is "Prefer nodes you control" (RECOVERY.md:23) enough? A forging Kupo can only make a false receipt pass. It cannot change who is paid or how much, because both come from the state that Ogmios confirms | Keep the design. Add one sentence to RECOVERY.md:23: "A dishonest Kupo can make a false receipt look valid. It cannot change who is paid or how much." | Done in `5cb954c` |
| G-09: Where does a user get the "manifest you obtained independently" (RECOVERY.md:9)? Today only `shasum -c SHA256SUMS` is shown, and it passes a kit whose files and sums were all rewritten | Publish the `recover.mjs` SHA-256 in a second place that the kit's host cannot change, for example the signed release notes or the website footer, and name that place in RECOVERY.md:9. Keep saying that `SHA256SUMS` only detects damage | **Open.** The owner chooses the second place |
| G-10: Should the kit ship test-only code? `effect` re-exports fast-check, which esbuild keeps | Check whether a narrower import (for example `effect/Schema` paths) or esbuild's `sideEffects` handling drops it. Workstream H did not check this. Accept it if not: it is licensed and recorded in the manifest | Checked and accepted. `effect` itself uses fast-check, so no import drops it |
| CS-012: pending openings per draft | Keep the patch default of 3 per 24 hours. Raise it if rehearsal authors hit it, since each review makes a new nonce | Done: 3, in `b3b986e` |
| CS-012: per-user bound | Not now. It needs a migration, and the document budget of 5 per IP a day already limits drafts | Not done, as recommended |
| CS-012: store each document once | Do it before the Preprod pilot, which shares one D1 with the forum. Use a `cosponsor_metadata` table keyed by the anchor hash, not `gov_action_metadata`, whose rows the pin collector deletes | Done in `8525a93`, with migration 0144 |
| CS-012: delete unopened rows | Optional. Only after Koios shows that the seed was spent by another transaction or that the opening's validity has passed | Not done, optional |
| CS-012: deployment | Say which deployment hosts the pilot, and whether its forum has other users | **Open.** Only the owner knows this |
| CS-013: return `check()` reasons to the client | Not now. Keep them in the log, as the patch does. Return them if the rehearsal shows users stuck on the 409 | Not done, as recommended |
| H-02: template changes | Add a deployment rule to `cosponsor/README.md`: a new template ends the website view of older campaigns, so publish the old kit and point contributors to it. CS-011 already keeps such rows from blocking the sync | Done in `5cb954c` |
| H-04: Koios cost per read | Cache the chain read per campaign for a few seconds, or give anonymous reads a lower limit. Keep the rehearsal Koios token separate from production | **Open.** A lower limit was tried and dropped, see H-04 in [REGISTER.md](REGISTER.md). Separate token: README, in `5cb954c` |
| H-05: `cosponsor_events` | Drop the table and its writes unless a reader is planned. That removes two of the three statements in each refresh | Done in `8525a93`. The projection holds the same history |
| H-06: pin grace | Refresh `last_served_at` in `head` and `create`, and keep a campaign's document at least until its cutoff plus the return window | Done in `6a0e25e` |
| H-08: CI | Record the tool digests in `cosponsor/evidence/dependencies.json`, which CI already compares. Add version comments to the action SHAs in `cosponsor.yml` (`# v7.0.1`, `# v7.1.0`, `# v7.0.2`, checked against the tags on 21 December 2026) and a `paths:` filter. Accept the Playwright download for a read-only job | Done in `bf5ec04` |
| `cosponsor/aiken.toml` says MIT, the repository is Apache-2.0 | Noted only. Confirm that this is intended | **Open** |

### Apply

The patches were tested as one stack, in number order:

```sh
for n in 007 008 009 010 011 012 013 014 015 016 017 018 019 020 021 022 023 024; do
  git apply cosponsor/audit/patches/CS-$n.patch
done
npm run test:cosponsor:contract   # 25 properties, script unchanged
npm run test:cosponsor            # 181 tests
npm run typecheck && npm run lint
npm run test:cosponsor:bounds
npm run test:cosponsor:recovery
npm run build && npm run test:cosponsor:browser
npm run test:cosponsor:local
```

Commit each card separately. Each card's own Verify section names its tests.

### After the batch

1. In `scripts/cosponsor/evidence.mjs`, raise the minimum of 145 focused tests to 181. Done: 194, with the tests of the follow-up commits.
2. CS-014 to CS-018 change the recovery kit, so its hash changes. CS-019 changes the local rehearsal in `scripts/cosponsor/devnet.mjs`. Run the full sequence in [README.md](../README.md#reproducing-the-assurance-run), including `test:cosponsor:devnet -- --evidence`, then `node scripts/cosponsor/evidence.mjs --record-verification`.
3. Publish the new recovery kit, and tell users of the old kit to download it.
4. Run `node cosponsor/audit/proofs/code-guards.mjs`. It should end with "Every one is caught or has no effect."

### Batch 2 is finished when

- [x] Every card's Verify section gives its stated result. Results are in the last section of [REGISTER.md](REGISTER.md).
- [ ] The owner's answers to the decisions above are recorded in the cards. Done except for the rows marked **Open**.
- [x] The status of each card in [REGISTER.md](REGISTER.md) is updated.
- [ ] The new recovery kit is published before the website change goes live.
