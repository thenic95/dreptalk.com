# Hand-off for the next session

Written on 21 December 2026. It needs only this repository. Check the state below before relying on it.

## Where things stand

- The audit (workstreams A to H) is finished. It found 24 problems, CS-001 to CS-024, and all are fixed. None was Critical or High.
- The fixes for CS-001 to CS-006 are on `feat/cosponsor-local-ledger`. The fixes for CS-007 to CS-024 are on `fix/cosponsor-audit-batch-2`, which starts from that branch's last commit, `93a75db`. Do not apply any patch again.
- Both branches are on the owner's public fork. No pull request has been opened, and `main` does not have CoSponsor yet.
- The script template is `4e799a24ef5df94634f2b891638febd109e9f00421b169770a603671`. Batch 2 did not change it.
- The recovery kit did change. `recover.mjs` is `bf370f3c3030d1b10eea709f7f4eccc98b858ee36d9f878f4b27add42fdfc155`. It has not been published.
- Every local check passes. The results are in the last section of [REGISTER.md](REGISTER.md).
- Not tested: real wallets, real Preprod timing and the CoSponsor CI workflow, which has never run. It starts only on a pull request or a push to `main`.

```sh
git switch fix/cosponsor-audit-batch-2 && git status --short   # expect no output
git log --oneline 93a75db..HEAD                                # the batch 2 commits
```

## Read first

1. [cosponsor/AGENTS.md](../AGENTS.md): how the parts fit together and the rules that protect principal.
2. [REGISTER.md](REGISTER.md): every finding and lead, with its status.
3. [FIX-ORDER.md](FIX-ORDER.md#owner-decisions): the outcome of each owner decision. The owner did not choose between the options. The recommendations were followed, and each change is a separate commit.

## Questions for the owner

Ask these first. The work in the right column waits for the answer.

| Question | What follows from the answer |
| --- | --- |
| Which deployment hosts the pilot, and does its forum have other users? (CS-012) | If it shares a database with real users, consider the per-user limit and deleting unopened rows. Both are described in [CS-012](findings/CS-012.md) |
| Where will the kit be published, and where will its SHA-256 appear independently? (G-09) | Name that second place in `cosponsor/RECOVERY.md:9` |
| Is the MIT licence in `cosponsor/aiken.toml` intended? The repository is Apache-2.0 | `cosponsor/ASSESSMENT.md:21` has the background: upstream ships MIT licence files, but its Aiken manifest says Apache-2.0, and the authors should clarify that. Keep the MIT notice in any case |
| Should a pull request be opened, and against which `main`: the fork's or the original repository's? | Either one runs the CoSponsor workflow for the first time |

## Next work, in order

1. **Run CI**, once the owner agrees to a pull request. Then check that the CI kit's `manifest.json` lists 9 packages and the hash above, and tick the last box in [CS-014](findings/CS-014.md).
2. **Publish the recovery kit before the website change goes live.** Tell users of the old kit to download the new one. This closes the last box in [CS-003](findings/CS-003.md) and in FIX-ORDER.md.
3. **Reduce the Koios requests per campaign read** (H-04, together with L-06). See the next section.
4. **Run the public Preprod trial** in [ASSESSMENT.md](../ASSESSMENT.md#public-preprod-runbook). It needs the owner's explicit approval, dedicated test wallets, and a person to sign. No agent should sign.
5. **Optional:** the extra preview check (E-08) and deleting unopened rows (CS-012, item 4).

Outside CoSponsor, `satori` in the social preview cards has a Moderate advisory. The section "Checks that need the network" in REGISTER.md explains it.

### Koios requests per read

- `readChain()` (`src/lib/cosponsor/chain.ts:457`) replays the whole history on each call: at least 6 requests, and more as the history grows. Three places call it: the campaign `GET`, `evaluate`, and `refresh()` in `src/lib/cosponsor/store.ts`, which the sync uses.
- The page reads every 45 seconds, every 12 seconds while a transaction is pending, and whenever the window gets focus.
- A lower limit for anonymous readers was tried and dropped. With 15 reads a minute, the browser test ran out, because several wallets behind one address share the limit. The limit is still 40.
- Two steps are recommended: keep a `GET` result for a few seconds per campaign, then store parsed transactions so that later reads fetch only new ones. Plan for rollbacks: a stored transaction can disappear from the chain. `evaluate` should keep reading the current state.
- A related weakness: any failed read closes an open signing preview (`src/components/cosponsor/Campaign.tsx`, the `catch` in `refresh`). Before keeping the preview open after a temporary failure, confirm that signing still checks the current chain state.

## Rules that still apply

- Ask the owner before each push, pull request, publication or public network call. Earlier approvals covered only those steps.
- Preprod only. No mainnet, no real funds, no deployment.
- Never commit keys, signed transactions, service tokens or local databases.
- One commit per change, so that the owner can revert each one alone.

## Running the checks

```sh
npm ci && npm run cosponsor:setup
export NODE_OPTIONS=--no-experimental-webstorage   # needed on Node 26
export PATH="$(paste -sd: - < node_modules/.cache/cosponsor-tools/paths):$PWD/node_modules/.bin:$PATH"
npm run test:cosponsor          # 194 tests, about 30 s
npm run test:cosponsor:local    # about 45 s, run it alone
```

The full sequence is in [README.md](../README.md#reproducing-the-assurance-run).

- **Run ledger tests alone.** They fail on a busy machine.
- **Do not use `npx` in a copy without installed modules.** It downloads unrelated packages.
- **After changing a CoSponsor source file,** run the full sequence, commit, then run `node scripts/cosponsor/evidence.mjs --record-verification` and commit the record. The files it covers are listed in `scripts/cosponsor/evidence.mjs`. This audit folder is not one of them.
- **After adding tests,** raise the minimum of 194 in `scripts/cosponsor/evidence.mjs`.
- **After changing a `check()`,** run `node cosponsor/audit/proofs/code-guards.mjs`, about 8 minutes for all 126, or name single checks as `file:line`. In batch 2 it found an untested check that every other test run missed.
- **After changing the signing preview,** run `display-mutants.mjs` as described in [proofs/README.md](proofs/README.md). It edits the source files in place while it runs, so use a scratch copy.
- **After adding an error to the API,** put its text in `src/lib/cosponsor/errors.ts`. The page shows only the texts listed there.
- **Vitest ignores `--exclude` here.** Name the test files instead.
