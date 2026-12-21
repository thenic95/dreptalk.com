# Fix order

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
- [ ] Workstreams E to H are done, or the owner has accepted that they are open.
