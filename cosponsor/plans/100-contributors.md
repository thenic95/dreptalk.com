# Plan: 100 contributors, a strict minimum and a longer funding window

Written on 22 December 2026 on `feat/cosponsor-100-contributors`, which starts from `74bdf52`.

## Decisions

The owner decided these on 22 December 2026.

| Topic | Before | After |
| --- | --- | --- |
| Contributors | 8 payout keys | 100 payout keys |
| Smallest pledge | An even share for a new key, 2 ADA for a top-up | One hundredth of the deposit, for every pledge and top-up. That is 1,000 ADA for a 100,000 ADA deposit, and 10 tADA for the 1,000 tADA deposit on Preprod |
| Funding window | The epoch of the opening, at most 5 days | The epoch of the opening and the next two, at most 15 days |
| Early withdrawal | Not possible | Still not possible. Money returns after the cutoff without a submission, or after the action has ended |

Preprod only, off by default and no operator key: none of that changes.

## Why the contract design can stay

A campaign keeps one state output with the list of contributors. With 100 contributors, a scratch build measured at most 13.7 KB per single step of the 16.4 KB limit, and at most 17% of the script memory. Forty repayments fit in one transaction. The numbers have to be measured again on this branch.

Two other designs were considered. Receipt tokens allow any number of contributors, but the right to the money could then be sold or stolen with the token. A Merkle tree also allows any number, but needs a new contract and a new audit. Neither is needed for 100.

## Changes

### 1. Contract, `cosponsor/lib/pool.ak`

- The limit becomes one constant, `cap = 100`, in place of three literal eights.
- The smallest pledge is already a campaign parameter, so the contract needs no new rule. All 100 places are only used if everyone pledges exactly the minimum. The even-share rule stays. With the new minimum it only matters for a deposit that 100 does not divide.
- No other contract file changes. The script hash changes.

### 2. Campaign rules, `src/lib/cosponsor/`

- **`campaign.ts`:** `CAP = 100`. The minimum must equal the deposit divided by 100, rounded down, and be at least 2 ADA. The locked reserve rises from 6 to 33 ADA, because the state output needs up to 32.75 ADA while it lists 100 contributors and the deposit is with the ledger. The version becomes 0.2.0.
- **Window:** the cutoff may be up to the end of the second epoch after the opening. The funding and submission checks accept those three epochs, but still require the frozen deposit and lifetime.
- **`builder.ts`:** the script budget grows with the number of contributors and repayments. A fixed budget would be too small for 100, or too expensive for one.

**The earliest collection date stays "opening epoch + lifetime + 2".** This is the earliest date for any submission. A later submission returns later. The contract also requires that the full deposit has arrived, so nobody can collect too early. Freezing the latest date instead would make early submissions wait up to ten days for nothing.

One case is accepted: a stranger who names the campaign's account as the return address of their own proposal could cause an earlier collection with their own deposit. Contributors would be paid in full, and the stranger's loss is already documented in the audit as L-07.

### 3. Website and recovery kit

- The text names 100 contributors, the smallest pledge and the new window.
- Before a submission, the page shows the earliest and the latest expected collection date. After it, the page shows the date for the actual submission.
- The recovery kit uses the same code and is rebuilt.

### 4. Tests and evidence

- Update the existing tests to the new limits. Do not weaken a check to make it pass.
- Add tests for contributor 100 and 101, the strict minimum, each edge of the window and the budgets at 1, 50 and 100 contributors.
- Add a local ledger rehearsal with 100 contributors: a rush where several people pledge at once and all but one must retry, funding across epochs, submission in a later epoch, return, and repayment of all 100 in batches.
- Record the local evidence again.

### 5. Test kit

`cosponsor/TESTKIT.md` tells a fresh reviewer what to run, what must come out and how to report it. A separate agent runs it, without having seen the implementation.

## Not in this change

| Topic | Why it waits |
| --- | --- |
| A short cache for campaign reads (H-04) | A campaign with 100 contributors has about 200 transactions, so each page read costs about 14 Koios requests and 2 MB. With 100 pledges it also took 0.8 to 0.9 seconds of computing in a test on a Mac, which matters for the CPU limit of a Cloudflare Worker. **Required before anyone hosts this**, but independent of the contract, so it gets its own pull request |
| Batch repayment on the website | The contract allows it. The website pays one contributor per transaction |
| A way to find your own pledge on the page | The page lists all 100 pledges and repayments, in the order of the pledges. It works, and it renders fast, but people have to search for their address |
| Return of the 33 ADA reserve | Needs a new contract rule. The author loses it today |
| Public evaluation on Preprod and Preview | It sends unsigned test transactions to public servers and needs the owner's approval. Until then, `evidence.mjs` and the two `--replay` commands fail, because their records name the old script |
| Independent audit of the change | The earlier audit covered 8 contributors |

## Order

1. Contract and its properties.
2. Campaign rules, builder and their tests.
3. Website and recovery kit.
4. Ledger rehearsal with 100 contributors.
5. Evidence and documents.
6. Test kit, run by a separate agent. Fix what it finds.
7. A plan for separate pull requests to DRepTalk.
