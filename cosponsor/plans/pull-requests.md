# Plan: bringing CoSponsor to DRepTalk in small pull requests

The branch adds about 29,000 lines to `main`. Nobody can review that at once. About 13,000 of them are the audit folder and its patches, which the maintainer does not need in the repository. The rest is split so that each pull request does one thing, passes the checks alone and changes nothing for visitors.

No pull request or issue is opened without the owner's go-ahead.

## First: ask before sending code

Open one issue in `katomm/dreptalk.com`, with the explainer page and these questions. The answers can change or end the plan, so they come before any review work.

1. Does DRepTalk want this feature, first as a Preprod pilot that is off by default?
2. Who runs the pilot, and with which Koios token? A campaign page with 100 contributors needs about 14 requests per view without a cache.
3. Is a second language in the repository, Aiken for the contract, acceptable? The alternative is a separate repository for the contract, with only the compiled script here.
4. Who reviews the contract? A web maintainer should not have to approve it alone. An independent audit is needed before mainnet in any case.

## The pull requests

Sizes are lines without tests, then tests, from this branch. Each one starts from `main` after the previous one was merged.

| # | Title | Content | Size | Effect on the site |
| --- | --- | --- | ---: | --- |
| 1 | `feat: add the CoSponsor contract` | `cosponsor/validators`, `cosponsor/lib`, `script.json`, the tool installer, the contract checks and the README | 700 + 500 | None |
| 2 | `feat: build CoSponsor transactions` | `campaign.ts`, `builder.ts`, `chain.ts`, the size and cost measurements | 1,500 + 2,750 | None. Nothing imports it yet |
| 3 | `feat: recover CoSponsor pledges without the website` | The recovery tool, `RECOVERY.md` and its test | 750 + 260 | None |
| 4 | `test: rehearse CoSponsor on a local ledger` | `devnet.mjs`, `hundred.mjs`, the independent checker, the CI job and the test kit | 0 + 1,400 | None |
| 5 | `feat: index CoSponsor campaigns` | Two migrations, the store, the sync phase, the API and the switch | 500 + 760 | Two empty tables. The API answers 404 while the pilot is off |
| 6 | `perf: cache CoSponsor campaign reads` | A short shared cache for the campaign API. **Not written yet** | About 150 + 150 | None while off |
| 7 | `feat: open and fund CoSponsor campaigns` | The pages, wallet code and the link in the submission form, with the browser test | 1,800 + 2,550 | None while off |

The contract comes first because everything else depends on its rules, and because it is short: 460 lines carry all the money. If the maintainer has time for one careful review, it should be that one.

Pull request 7 is the largest. If it is too much, split the campaign page (pledge, claim, refund) from the opening form. The page is of no use without the form, but both are off by default.

## What each description says

- What it does in three or four sentences, and what it does not do.
- That it is off by default and works on Preprod only.
- Which files to read first, and which are generated: `script.json`, `cosponsor/evidence`.
- The commands to check it and their result, from [the test kit](../TESTKIT.md).
- A link to the issue and to the next pull request in the series.

## What stays in the fork

- `cosponsor/audit`, about 13,000 lines. Link to it from the first pull request.
- The scripts and records that reproduce the original CoSponsor contract, `upstream*`.
- The Preview timing experiment.
- The history of 50 commits. The pull requests show the final state with 100 contributors, not the way from 8 to 100.

## Before the first pull request

1. The evaluation on public Preprod and Preview servers is repeated if the contract or the network limits changed. It was last done on 22 December 2026.
2. Someone other than the author reviews the change from 8 to 100 contributors in the contract.
3. The branch is updated to the current `main` of `katomm/dreptalk.com`. The migrations are numbered 0143 and 0144 today and may need new numbers.
4. The audit points that are still open are listed in the issue, not left for the maintainer to find.

## Before the pilot is switched on

- Pull request 6 is merged.
- The [public runbook](../ASSESSMENT.md#public-preprod-runbook) is done with real wallets: one returned campaign and one refunded one.
- The team knows its duties: keep the page and the recovery tool available until every campaign is closed, which can be about 50 days after the opening, and never replace the contract while campaigns are open.
