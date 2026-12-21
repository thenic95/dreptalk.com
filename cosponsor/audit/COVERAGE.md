# CoSponsor audit coverage

What was tested at `d1a4609` (workstreams A to D) and at `06f7126` (E to H), and what was not. See [REGISTER.md](REGISTER.md) for the findings.

## Plan checks

| Workstream | Result |
| --- | --- |
| A. Reproduce the claims | Done, except the two commands named in the register |
| B. Attack each contract action | Done. 280 cases against the compiled script. 275 were refused as they should be, and all 5 harmless ones were accepted. In 120 random campaigns, 731 valid steps agreed with the model and 8,694 altered transactions produced no harmful acceptance |
| C. Remove every guard | Done. 105 contract changes and 117 website and server checks |
| D. Compare the two encoders | Done. 220 submissions agreed. `cardano-cli` read 8 of them, and all 192 compared fields matched. Each of 721 bytes was changed once: only bytes of the change amount and the fee may vary, and the ledger's balance rule fixes those two |
| E. Signing and chain data | Done at `06f7126`. 42 proof tests: 37 checks, each with a control, the L-06 measurement and the 4 tests to add. 4 confirmed: CS-007 (Medium), CS-008, CS-009 and CS-010 (Low). 3 owner decisions: E-04, E-06, E-07. 7 refuted, including L-06. Ledger-level refusals and real wallets were not run |
| F. What the user sees | Done. Every preview row matched the signed bytes, and the summary matched the ledger. 4 Low findings and 1 test gap (CS-020 to CS-024), 9 leads refuted, 4 owner decisions. Chromium at 390, 910 and 1180 |
| G. Recovery without DRepTalk | Done. The published kit was built, verified and used from clean folders, following RECOVERY.md step by step. On a relaxed local ledger, two nonce campaigns closed: 1 collection, then 1,760 tADA repaid in 10 payments. 4 followed RECOVERY.md (2 with a receipt, 2 campaign-only with a separate fee payer), and 6 used the CS-005 payout forms. Kupo and Ogmios failures were tested through proxies. Needed the test-only local mode: network magic 42 with no freshness check, the local clock, a local export parser, a 60-slot validity window, `cardano-cli` signing, and phase display. Each replaced part also ran on the byte-identical published kit with Preprod fixtures. Not tested: an external wallet signing the transaction, and real Preprod timing |
| H. Server, sync and supply chain | Done at `06f7126`. All 30 assigned files read, in full or as the diff against `main`. Nine proof test files with 38 tests and two scripts, each refusal with a control. Three findings (CS-011 to CS-013), five owner decisions, two leads refuted. `npm audit`, the tool checksum comparison and the action SHAs were run afterwards, at `e007abf`, with the owner's approval. Results in the last section of the register |

**Limits of this method.** Offline runs skip ledger rules such as balance and signatures, so the questions that depend on them were put to the local ledger: account registration, full slots, a stray proposal and unusual encodings. The other attack cases were run offline only. The random model would not notice if the surplus rule in `campaign.ak:112` were missing. The fixed attack cases do. Passing tests do not prove that no other attack exists, and an independent Cardano review is still required.

## Contract rules

| Result | Changes |
| --- | ---: |
| Caught by existing tests | 30 |
| Caught only by the new tests (CS-001) | 61 |
| No effect | 14 |

The number is the one `proofs/contract-guards.mjs` accepts. The last column names the first test that failed.

| No. | Place | Rule | Changed to | Result |
| ---: | --- | --- | --- | --- |
| 0 | `campaign.ak:20` | `expect [o] =` | `expect [o, ..] =` | new: open \| extra output at script address |
| 1 | `campaign.ak:21` | `expect o.address == address.from_script(id)` | removed | new: open \| state at address with stake key |
| 2 | `campaign.ak:22` | `expect o.reference_script == None` | removed | new: open \| state with reference script |
| 3 | `campaign.ak:25` | `expect o.value == assets.merge( assets.from_asset(id, #"", 1), assets.from_lovelace(poo...` | removed | new: open \| state holds 1 lovelace less |
| 4 | `campaign.ak:36` | `n < t \|\| n == t && !upper.is_inclusive` | `n <= t` | existing: validity_boundaries |
| 5 | `campaign.ak:36` | `n < t \|\| n == t && !upper.is_inclusive` | `n < t` | existing: validity_boundaries |
| 6 | `campaign.ak:36` | `n < t \|\| n == t && !upper.is_inclusive` | `True` | existing: validity_boundaries |
| 7 | `campaign.ak:41` | `n >= t` | `n > t` | existing: validity_boundaries |
| 8 | `campaign.ak:41` | `n >= t` | `True` | existing: validity_boundaries |
| 9 | `campaign.ak:41` | `n >= t` | `n >= t - 1000` | existing: validity_boundaries |
| 10 | `campaign.ak:45` | `expect [input] =` | `expect [input, ..] =` | existing: mixed_campaigns_rejected |
| 11 | `campaign.ak:56` | `expect input.output_reference == ref` | removed | no effect. Only one script input is allowed, so it is always this one |
| 12 | `campaign.ak:57` | `expect assets.quantity_of(input.output.value, id, #"") == 1` | removed | existing: unthreaded_spend_rejected |
| 13 | `campaign.ak:63` | `expect tx.mint == assets.from_asset(id, #"", 1)` | removed | new: open \| mint a second name |
| 14 | `campaign.ak:64` | `tx.proposal_procedures == [] && tx.withdrawals == []` | `tx.withdrawals == []` | new: open \| open with a proposal |
| 15 | `campaign.ak:64` | `tx.proposal_procedures == [] && tx.withdrawals == []` | `tx.proposal_procedures == []` | new: open \| open with a withdrawal |
| 16 | `campaign.ak:65` | `expect list.any(tx.inputs, fn(i) { i.output_reference == cfg.seed })` | removed | new: open \| skip the seed |
| 17 | `campaign.ak:66` | `expect [RegisterCredential { credential, .. }] =` | `expect [RegisterCredential { credential, .. }, ..] =` | new: open \| register plus a second certificate |
| 18 | `campaign.ak:67` | `expect credential == Script(id)` | removed | new: open \| register another script |
| 19 | `campaign.ak:68` | `cfg.target >= cfg.minimum && cfg.minimum > 0 && cfg.reserve > 0` | `cfg.minimum > 0 && cfg.reserve > 0` | new: open settings \| target below minimum |
| 20 | `campaign.ak:68` | `cfg.minimum > 0 && cfg.reserve > 0` | `cfg.reserve > 0` | new: open settings \| zero minimum |
| 21 | `campaign.ak:68` | `cfg.minimum > 0 && cfg.reserve > 0` | `cfg.minimum > 0` | new: open settings \| zero reserve |
| 22 | `campaign.ak:69` | `expect cfg.earliest_return > cfg.cutoff` | removed | new: open settings \| return at cutoff |
| 23 | `campaign.ak:69` | `cfg.earliest_return > cfg.cutoff` | `cfg.earliest_return >= cfg.cutoff` | new: open settings \| return at cutoff |
| 24 | `campaign.ak:70` | `length(cfg.commitment) == 32 && length(cfg.anchor_hash) == 32` | `length(cfg.anchor_hash) == 32` | new: open settings \| short commitment |
| 25 | `campaign.ak:70` | `length(cfg.commitment) == 32 && length(cfg.anchor_hash) == 32` | `length(cfg.commitment) == 32` | new: open settings \| short anchor hash |
| 26 | `campaign.ak:71` | `length(cfg.url) >= 24 && length(cfg.url) <= 128` | `length(cfg.url) <= 128` | new: open settings \| url of 23 bytes |
| 27 | `campaign.ak:71` | `length(cfg.url) >= 24 && length(cfg.url) <= 128` | `length(cfg.url) >= 24` | new: open settings \| url of 129 bytes |
| 28 | `campaign.ak:72` | `expect before(tx, cfg.cutoff)` | removed | new: open \| open at cutoff + 1 |
| 29 | `campaign.ak:73` | `output_state(tx, id, cfg) == pool.initial` | `output_state(tx, id, cfg).stage == Funding` | new: open \| start with a credit, unfunded |
| 30 | `campaign.ak:85` | `assets.is_zero(tx.mint) && tx.certificates == []` | `tx.certificates == []` | new: pledge \| mint a second state token |
| 31 | `campaign.ak:85` | `assets.is_zero(tx.mint) && tx.certificates == []` | `assets.is_zero(tx.mint)` | new: pledge \| adds a stake certificate |
| 32 | `campaign.ak:86` | `expect action == Collect \|\| tx.withdrawals == []` | removed | new: pledge \| with a withdrawal |
| 33 | `campaign.ak:87` | `expect tx.proposal_procedures == [] \|\| old.stage == Funding` | removed | new: collect \| with a proposal |
| 34 | `campaign.ak:90` | `tx.proposal_procedures == [] && before(tx, cfg.cutoff)` | `before(tx, cfg.cutoff)` | new: pledge \| with a proposal |
| 35 | `campaign.ak:90` | `tx.proposal_procedures == [] && before(tx, cfg.cutoff)` | `tx.proposal_procedures == []` | new: pledge \| late by one slot |
| 36 | `campaign.ak:91` | `next == pool.pledge(old, c, cfg, tx.extra_signatories)` | `pool.pledge(old, c, cfg, tx.extra_signatories).stage == next.stage` | new: pledge \| state shows more than redeemer |
| 37 | `campaign.ak:94` | `expect before(tx, cfg.cutoff)` | removed | new: submit \| late with matching redeemer |
| 38 | `campaign.ak:95` | `old.stage == Funding && pool.total(old.credits) == cfg.target` | `pool.total(old.credits) == cfg.target` | no effect. Line 87 and the required proposal already force the funding stage |
| 39 | `campaign.ak:95` | `old.stage == Funding && pool.total(old.credits) == cfg.target` | `old.stage == Funding` | new: submit \| below target |
| 40 | `campaign.ak:96` | `expect next == State { ..old, stage: Submitted, integrity: next.integrity }` | removed | new: submit \| credits changed |
| 41 | `campaign.ak:98` | `expect tx.proposal_procedures == [ ProposalProcedure { deposit: cfg.target, return_addr...` | removed | no effect. The rebuilt body in `body.ak` fixes the proposal |
| 42 | `campaign.ak:106` | `body.matches(tx, id, cfg, next, ttl, collateral, loss, back)` | `True` | existing: rejects altered anchor URL at phase two |
| 43 | `campaign.ak:109` | `old.stage == Submitted && from(tx, cfg.earliest_return)` | `from(tx, cfg.earliest_return)` | new: collect \| from funding |
| 44 | `campaign.ak:109` | `old.stage == Submitted && from(tx, cfg.earliest_return)` | `old.stage == Submitted` | new: collect \| one slot early |
| 45 | `campaign.ak:110` | `expect [Pair(account, balance)] =` | `expect [Pair(account, balance), ..] =` | new: collect \| second withdrawal |
| 46 | `campaign.ak:111` | `account == Script(id) && balance >= cfg.target` | `balance >= cfg.target` | new: collect \| other account |
| 47 | `campaign.ak:111` | `account == Script(id) && balance >= cfg.target` | `account == Script(id)` | new: collect \| balance below target |
| 48 | `campaign.ak:112` | `expect next.excess >= balance - cfg.target` | removed | new: collect \| keep the surplus |
| 49 | `campaign.ak:113` | `next == State { ..old, stage: Returned, excess: next.excess }` | `next.stage == Returned` | new: collect \| credits changed |
| 50 | `campaign.ak:116` | `expect tx.proposal_procedures == []` | removed | new: refund one \| with a proposal |
| 51 | `campaign.ak:117` | `expect old.stage == Returned \|\| from(tx, cfg.cutoff)` | removed | existing: prevents early refunds and late funding for both partial and complete rounds |
| 52 | `campaign.ak:117` | `old.stage == Returned \|\| from(tx, cfg.cutoff)` | `from(tx, cfg.cutoff)` | existing: creates, pledges, submits, withdraws, claims and refunds |
| 53 | `campaign.ak:118` | `expect next.excess >= old.excess` | removed | new: claim one \| lower excess |
| 54 | `campaign.ak:120` | `expect head.address == address.from_script(id)` | removed | new: claim one \| state last, change first |
| 55 | `campaign.ak:124` | `expect list.length(outputs) == count + 1` | removed | new: claim one \| payout removed, change counts |
| 56 | `campaign.ak:124` | `list.length(outputs) == count + 1` | `list.length(outputs) >= count + 1` | new: claim one \| extra output last |
| 57 | `campaign.ak:124` | `list.length(outputs) == count + 1` | `list.length(outputs) >= count` | new: claim one \| payout removed, change counts |
| 58 | `campaign.ak:125` | `next == pool.pay(` | `next.stage != Funding && next != pool.pay(` | existing: creates, pledges, submits, withdraws, claims and refunds |
| 59 | `campaign.ak:138` | `list.any( tx.inputs, fn(i) { i.output.address == address.from_script(id) && assets.quan...` | `True` | new: collect \| withdraw without spending the state |
| 60 | `campaign.ak:141` | `i.output.address == address.from_script(id) && assets.quantity_of(` | `assets.quantity_of(` | no effect. The token only ever sits at the script address, and the spend check covers the rest |
| 61 | `campaign.ak:141` | `i.output.address == address.from_script(id) && assets.quantity_of( i.output.value, id, ...` | `i.output.address == address.from_script(id)` | no effect. Same as above |
| 62 | `campaign.ak:151` | `fail` | `True` | new: other purpose \| unregister the return account |
| 63 | `pool.ak:55` | `reserve + state.excess + if` | `reserve + if` | existing: conservation |
| 64 | `pool.ak:55` | `if state.stage == Submitted {` | `if state.stage == Submitted \|\| state.stage == Returned {` | existing: conservation |
| 65 | `pool.ak:78` | `expect x.stake == c.stake` | removed | existing: different_stake_on_top_up_rejected |
| 66 | `pool.ak:79` | `amount: x.amount + c.amount` | `amount: c.amount` | existing: top_up_aggregates_only_same_key |
| 67 | `pool.ak:92` | `expect before.stage == Funding` | removed | new: pledge \| into Refunding |
| 68 | `pool.ak:93` | `expect bytearray.length(c.key) == 28` | removed | no effect. The ledger only passes key hashes of 28 bytes |
| 69 | `pool.ak:94` | `expect c.stake == #"" \|\| bytearray.length(c.stake) == 28` | removed | new: pledge \| new key with short stake key |
| 70 | `pool.ak:95` | `expect list.has(signers, c.key)` | removed | existing: unsigned_credit_rejected |
| 71 | `pool.ak:96` | `expect c.amount >= config.minimum` | removed | new: pledge \| below minimum |
| 72 | `pool.ak:96` | `c.amount >= config.minimum` | `c.amount >= 0` | new: pledge \| below minimum |
| 73 | `pool.ak:100` | `expect count <= 8` | removed | new: eighth pledge \| ninth key |
| 74 | `pool.ak:101` | `expect remaining == 0 \|\| count < 8 && remaining >= config.minimum` | removed | existing: excess_rejected |
| 75 | `pool.ak:101` | `remaining == 0 \|\| count < 8 && remaining >= config.minimum` | `remaining == 0 \|\| count < 8` | existing: excess_rejected |
| 76 | `pool.ak:101` | `remaining == 0 \|\| count < 8 && remaining >= config.minimum` | `remaining == 0 \|\| remaining >= config.minimum` | existing: final_key_must_complete_target |
| 77 | `pool.ak:101` | `remaining == 0 \|\| count < 8` | `remaining == 0 \|\| count <= 8` | existing: final_key_must_complete_target |
| 78 | `pool.ak:109` | `[] -> outputs == []` | `[] -> True` | no effect. Line 124 fixes the number of payouts |
| 79 | `pool.ak:114` | `o.address == payout(c) && coin >= c.amount` | `coin >= c.amount` | existing: payout_redirect_rejected |
| 80 | `pool.ak:114` | `o.address == payout(c) &&` | `o.address.payment_credential == payout(c).payment_credential &&` | new: claim one \| redirect stake part |
| 81 | `pool.ak:114` | `coin >= c.amount &&` | `True &&` | existing: short_payment_rejected |
| 82 | `pool.ak:114` | `coin >= c.amount` | `coin + 1 >= c.amount` | existing: short_payment_rejected |
| 83 | `pool.ak:114` | `o.value == assets.from_lovelace( coin, )` | `True` | new: claim one \| token attached to payout |
| 84 | `pool.ak:116` | `o.datum == NoDatum` | `True` | new: claim one \| datum attached to payout |
| 85 | `pool.ak:116` | `o.reference_script == None` | `True` | new: claim one \| reference script attached to payout |
| 86 | `pool.ak:116` | `paid_in_full( cs, os, )` | `True` | new: claim batch \| all to first |
| 87 | `pool.ak:125` | `expect state.stage == Returned \|\| state.stage == Funding \|\| state.stage == Refunding` | removed | existing: locked_deposit_rejected |
| 88 | `pool.ak:127` | `expect keys != []` | removed | new: claim one \| pay nobody |
| 89 | `pool.ak:132` | `expect list.length(keys) == list.length(paid)` | removed | existing: duplicate_batch_entry_rejected |
| 90 | `pool.ak:133` | `expect paid_in_full(paid, outputs)` | removed | existing: payout_redirect_rejected |
| 91 | `pool.ak:135` | `if rest == [] {` | `if state.stage != Returned {` | existing: conservation |
| 92 | `pool.ak:137` | `else if state.stage == Returned {` | `else if state.stage != Returned {` | existing: top_up_aggregates_only_same_key |
| 93 | `body.ak:14` | `length(r.transaction_id) == 32 && r.output_index >= 0` | `r.output_index >= 0` | new: overlong_collateral_id_rejected |
| 94 | `body.ak:14` | `length(r.transaction_id) == 32 && r.output_index >= 0` | `length(r.transaction_id) == 32` | no effect. The ledger refuses negative or zero values |
| 95 | `body.ak:30` | `expect n >= 24` | removed | no effect. The state data is always longer than 24 bytes |
| 96 | `body.ak:31` | `if n < 256 {` | `if n <= 256 {` | new: submit sizes \| state data of 256 bytes |
| 97 | `body.ak:31` | `if n < 256 {` | `if n < 255 {` | new: submit sizes \| state data of 255 bytes |
| 98 | `body.ak:48` | `expect [a, b] = tx.inputs` | `expect [a, b, ..] = tx.inputs` | no effect. The rebuilt body has exactly two inputs and two outputs |
| 99 | `body.ak:49` | `expect [_, change] = tx.outputs` | `expect [_, change, ..] = tx.outputs` | no effect. Same as above |
| 100 | `body.ak:50` | `ttl > 0 &&` | removed | no effect. The ledger refuses negative or zero values |
| 101 | `body.ak:50` | `loss > 0 &&` | removed | no effect. Same as above |
| 102 | `body.ak:50` | `back > 0 &&` | removed | no effect. Same as above |
| 103 | `body.ak:50` | `&& length(next.integrity) == 32` | removed | new: overlong_integrity_rejected |
| 104 | `body.ak:97` | `blake2b_256(body) == tx.id` | `blake2b_256(body) != #""` | existing: rejects altered anchor URL at phase two |

## Website and server checks

Counted without `store.ts`: 35 caught by existing tests, 76 only by the new tests (CS-006), 6 without effect.

| Place | Message | Result |
| --- | --- | --- |
| `wallet.ts:57` | Select Preprod in your wallet. Mainnet is disabled. | existing: fails before a signing prompt on mainnet, Preview or a switched wallet |
| `wallet.ts:59` | Select Preprod in your wallet. | existing: fails before a signing prompt on mainnet, Preview or a switched wallet |
| `wallet.ts:61` | A Preprod payment key address is required. | new: connects only to a supported wallet with a Preprod key address |
| `wallet.ts:74` | Install or unlock the selected wallet. | new: connects only to a supported wallet with a Preprod key address |
| `wallet.ts:77` | Wallet did not enable network verification. | new: connects only to a supported wallet with a Preprod key address |
| `wallet.ts:86` | Keep two plain ADA outputs in the wallet, including at least 5 tADA for separate collateral. | existing: can pay a recovery fee when the only large input must be collateral |
| `wallet.ts:94` | `check( change === wallet.change && [wallet.funds, wallet.collateral].e` | existing: fails before a signing prompt on mainnet, Preview or a switched wallet |
| `wallet.ts:104` | Invalid transaction preview. | new: accepts exactly the expected signatures over the previewed body |
| `wallet.ts:109` | A payment-key witness set is required. | new: accepts exactly the expected signatures over the previewed body |
| `wallet.ts:113` | Unexpected or missing payment signatures. | new: accepts exactly the expected signatures over the previewed body |
| `wallet.ts:118` | Invalid witness. | new: accepts exactly the expected signatures over the previewed body |
| `wallet.ts:120` | `check( pub instanceof Uint8Array && pub.length === 32 && sig instanceo` | new: accepts exactly the expected signatures over the previewed body |
| `wallet.ts:132` | Signed body or size changed. | new: accepts exactly the expected signatures over the previewed body |
| `wallet.ts:156` | Unreadable pending record. Check your wallet history first. | new: refuses an expired preview, an unreadable pending record and a wrong relay answer |
| `wallet.ts:224` | Transaction expired. Refresh the campaign. | new: refuses an expired preview, an unreadable pending record and a wrong relay answer |
| `wallet.ts:225` | A previous transaction is still pending. Check its status before retrying. | existing: checks the eternl witness, relays one exact transaction and reconciles after reload |
| `wallet.ts:229` | `check( tx.body.get(15n) === 0n && tx.requiredKeys.includes(keyOf(walle` | existing: blocks stale previews and malformed or refused signatures |
| `wallet.ts:241` | Preprod evaluation did not match this transaction. | existing: fails before a signing prompt on mainnet, Preview or a switched wallet |
| `wallet.ts:252` | Unexpected relay response. | new: refuses an expired preview, an unreadable pending record and a wrong relay answer |
| `client.ts:80` | Expected exactly one confirmed submission. | new: refuses a view whose parts disagree |
| `client.ts:82` | `check( proof.state.stage === 'Submitted' && proof.ref === submitted[0]` | new: refuses a view whose parts disagree |
| `client.ts:90` | Missing the confirmed proposal transaction. | existing: finds the unique live output from reversed events, reconciles top-ups and removes rolled-back events |
| `client.ts:95` | Invalid transaction history. | new: refuses a view whose parts disagree |
| `client.ts:102` | Invalid credit. | new: refuses a view whose parts disagree |
| `client.ts:107` | Invalid repayment. | new: refuses a view whose parts disagree |
| `client.ts:111` | `check( events.at(-1)?.ref === view.current.ref && events.at(-1)?.stage` | existing: refuses substituted snapshots and incomplete receipt accounting in the browser |
| `client.ts:119` | Inconsistent chain tip. | new: refuses a view whose parts disagree |
| `client.ts:128` | Invalid campaign identifier. | new: refuses a view whose parts disagree |
| `client.ts:138` | Published script or metadata does not match the campaign. | existing: refuses substituted snapshots and incomplete receipt accounting in the browser |
| `client.ts:220` | `check( body.title && body.abstract && body.motivation && body.rational` | new: Complete the Info Action and author fields first. (0) |
| `client.ts:229` | Choose a future cutoff in this Preprod epoch. | new: Choose a future cutoff in this Preprod epoch. (2) |
| `client.ts:236` | Cannot verify this wallet on Preprod. | new: Cannot verify this wallet on Preprod. (3) |
| `client.ts:244` | Expected a Preprod staking key and metadata hash. | new: Expected a Preprod staking key and metadata hash. (4) |
| `client.ts:256` | Invalid metadata hash. | new: Invalid metadata hash. (5) |
| `client.ts:264` | New funding is paused. | new: New funding is paused. (6) |
| `client.ts:267` | Cutoff must be within this Preprod epoch. | new: Cutoff must be within this Preprod epoch. (7) |
| `client.ts:272` | The published metadata changed. | new: The published metadata changed. (8) |
| `client.ts:307` | New funding is paused. | new: stops at the signature when funding is paused after the review |
| `chain.ts:61` | Confirmed transaction hash mismatch. | existing: finds the unique live output from reversed events, reconciles top-ups and removes rolled-back events |
| `chain.ts:64` | Invalid transaction. | new: refuses a transaction marked as failed |
| `chain.ts:69` | Missing transaction outputs. | new: Missing transaction outputs. (0) |
| `chain.ts:83` | Invalid campaign NFT. | new: Invalid campaign NFT. (1) |
| `chain.ts:91` | Missing inline datum. | new: Missing inline datum. (2) |
| `chain.ts:93` | Unreconciled script value. | new: Unreconciled script value. (3) |
| `chain.ts:96` | Missing or ambiguous campaign state. | new: Missing or ambiguous campaign state. (4) |
| `chain.ts:100` | `check( proposals?.tag === 258 && proposals.value.length === 1 && hex(e` | new: Confirmed proposal does not match the funded action. (5) |
| `chain.ts:106` | Unexpected proposal. | new: Unexpected proposal. (6) |
| `chain.ts:111` | Wrong transaction network. | new: Wrong transaction network. (7) |
| `chain.ts:115` | Missing or late campaign deadline. | new: Missing or late campaign deadline. (8) |
| `chain.ts:124` | Missing campaign stake registration. | new: Missing campaign stake registration. (10) |
| `chain.ts:134` | Script integrity mismatch. | new: Script integrity mismatch. (11) |
| `chain.ts:142` | Unexpected withdrawal. | new: Unexpected withdrawal. (12) |
| `chain.ts:144` | Invalid deposit collection. | existing: verifies collection credentials and the actual dedicated payout outputs |
| `chain.ts:154` | Missing network fee. | new: Missing network fee. (13) |
| `chain.ts:160` | Duplicate indexed event. | existing: does not use a pending or failed transaction to infer a pledge |
| `chain.ts:167` | Ambiguous transaction lineage. | new: Ambiguous transaction lineage. |
| `chain.ts:171` | `check( first && !byRef.size && first.refs.includes(c.s.seed) && first.` | existing: does not use a pending or failed transaction to infer a pledge |
| `chain.ts:187` | Missing dedicated payout. | new: Missing dedicated payout. |
| `chain.ts:207` | Ambiguous pledge. | new: Ambiguous pledge. |
| `chain.ts:226` | Invalid payout layout. | new: Invalid payout layout. |
| `chain.ts:229` | Confirmed payout does not cover the recorded address and amount. | existing: verifies collection credentials and the actual dedicated payout outputs |
| `chain.ts:235` | Inconsistent confirmed campaign accounting. | new: Inconsistent confirmed campaign accounting. |
| `chain.ts:322` | `check( c.id === b.campaignId && c.address === b.address && c.reward ==` | existing: does not use a pending or failed transaction to infer a pledge |
| `chain.ts:357` | Preprod index is stale or the network is wrong. Refresh before signing. | existing: rejects stale, mismatched and unavailable sources |
| `chain.ts:365` | Preprod only. | existing: rejects stale, mismatched and unavailable sources |
| `chain.ts:382` | `check(res.ok, 'Preprod chain data unavailable (${res.status}).'); retu` | existing: blocks redirects in the Worker without forwarding credentials |
| `chain.ts:390` | Inconsistent epoch data. | new: Inconsistent epoch data. |
| `chain.ts:415` | `check( row && !row.is_spent && !row.asset_list?.length && !row.datum_h` | existing: checks UTxO ownership, absence of assets and availability on Preprod |
| `chain.ts:454` | Current script mismatch. | new: Current script mismatch. |
| `chain.ts:479` | History exceeds hosted limit. Use standalone recovery. | new: route test |
| `chain.ts:490` | Unexpected indexed transaction. | new: Unexpected indexed transaction. |
| `chain.ts:499` | UTxO value mismatch. | new: UTxO value mismatch. |
| `builder.ts:144` | Invalid chain context. | new: Invalid chain context. |
| `builder.ts:149` | Registration or campaign state mismatch. | new: Registration or campaign state mismatch. |
| `builder.ts:153` | `check( ADDRESS.test(change) && ADDRESS.test(funds.address) && ADDRESS.` | new: Invalid fee inputs or collateral. |
| `builder.ts:160` | Expected pure ADA fee inputs. | new: Expected pure ADA fee inputs. |
| `builder.ts:162` | `check( p.gov_action_deposit === s.target && p.gov_action_lifetime === ` | existing: rejects an incomplete, already submitted or repriced campaign |
| `builder.ts:168` | `check( BigInt(s.reserve) >= minReserve(c, p) && BigInt(s.minimum) >= m` | new: Campaign reserve or minimum pledge too small. |
| `builder.ts:225` | `check( budget.length === (collect ? 2 : 1) && budget.every( b => Numbe` | new: Invalid budgets |
| `builder.ts:235` | Execution budget exceeded. | new: Execution budget exceeded. |
| `builder.ts:244` | Insufficient ADA for fees, change or collateral return. | new: Insufficient ADA for fees, change or collateral return. |
| `builder.ts:266` | Change or collateral return below minimum ADA. | new: Change or collateral return below minimum ADA. |
| `builder.ts:270` | State or payout below minimum ADA. | no effect. Repeats sums the builder has just made |
| `builder.ts:306` | Transaction exceeds ledger limit. Use an individual claim. | existing: permits an individual claim after a batch exceeds a lowered size limit |
| `builder.ts:341` | Incomplete evaluation. | new: Incomplete evaluation. |
| `builder.ts:344` | `check( execution && Number.isSafeInteger(execution.mem) && Number.isSa` | new: Script purpose or execution budget mismatch. |
| `campaign.ts:24` | Enter a positive ADA amount with up to six decimal places. | existing: rejects +1 |
| `campaign.ts:30` | Amount must be positive. | existing: rejects 0 |
| `campaign.ts:41` | Invalid output reference | new: Invalid output reference |
| `campaign.ts:73` | `check( s.cutoffSlot > epochStart(s.epoch) && s.cutoffSlot <= epochStar` | existing: fails closed on version, network, magic, cutoff or script mismatch |
| `campaign.ts:99` | `check( artifact.version === s.version && BigInt(s.target) >= BigInt(s.` | new: Invalid campaign version or amounts |
| `campaign.ts:123` | Invalid campaign blueprint | no effect. Checks the script file shipped with the code. The contract command checks the same |
| `campaign.ts:129` | Bad script encoding | no effect. Same file, same reason |
| `campaign.ts:165` | Choose a testnet key address. | new: Choose a testnet key address. |
| `campaign.ts:181` | Missing campaign datum | new: Missing campaign datum |
| `campaign.ts:183` | `check( stage instanceof Data.Constr && stages[Number(stage.index)] && ` | new: Unknown campaign state |
| `campaign.ts:194` | Invalid credit | new: Invalid credit |
| `campaign.ts:196` | Invalid credit value | new: Invalid credit value |
| `campaign.ts:211` | `check( // A ledger-valid datum may use definite or indefinite CBOR con` | existing: accepts equivalent Plutus CBOR containers but rejects an invalid stage or setup cost |
| `campaign.ts:246` | Campaign already opened or past cutoff | new: Campaign already opened or past cutoff |
| `campaign.ts:251` | Pledge outside funding window or amount bounds. | existing: never rounds or credits fees, collateral, reserve or stake registration |
| `campaign.ts:256` | Top up using the original payout address. | existing: reserves the final slot for an exact contribution and rejects changed payout stake |
| `campaign.ts:260` | `check( credits.length <= CAP && (need === c.amount \|\| (credits.lengt` | existing: never rounds or credits fees, collateral, reserve or stake registration |
| `campaign.ts:268` | Only a fully funded campaign may submit before cutoff. | existing: prevents early refunds and late funding for both partial and complete rounds |
| `campaign.ts:271` | Waiting for the ledger return. | existing: won’t collect before return or pay from a locked state |
| `campaign.ts:278` | No payment available. | existing: prevents early refunds and late funding for both partial and complete rounds |
| `campaign.ts:285` | Unknown, repeated or settled receipt. | existing: releases only the verified credit in either claim order after a expired return fixture |
| `[id].ts:129` | Sign in to publish metadata. | new: route test |
| `[id].ts:140` | Sign in to open a campaign. | no effect. The next line needs the user and fails without one |
| `[id].ts:142` | Select your open draft. | existing: only registers an owned, published draft after independently rebuilding the exact preview |
| `[id].ts:152` | Missing draft reference. | new: route test |
| `[id].ts:159` | Unknown campaign. | new: route test |
| `[id].ts:164` | Stale preview. | new: route test |
| `[id].ts:167` | Unexpected payout address. | new: route test |
| `[id].ts:169` | Unknown payout address. | no effect. `transition()` refuses an unknown key right after |
| `[id].ts:181` | Preview no longer current. | existing: only registers an owned, published draft after independently rebuilding the exact preview |
| `[id].ts:190` | Evaluation failed. | no effect. The next line cannot read a failed result |
| `store.ts:6` | Metadata integrity failure. | existing: keeps canonical metadata immutable and marks missing sources stale |
| `store.ts:21` | Published snapshot mismatch. | existing: keeps canonical metadata immutable and marks missing sources stale |

## Checks added or changed by CS-007 to CS-010

Line numbers are after CS-007 to CS-010, without the later patches.

| Place | Message | Result |
| --- | --- | --- |
| `client.ts:175` | Unexpected Preprod governance parameters. Do not open or fund this campaign. | new: refuses a longer lifetime before anything is signed (CS-007) |
| `wallet.ts:158` | Unreadable pending record. Check your wallet history first. | existing; its new `spends` part: says a transaction may have confirmed when the campaign moved on without it (CS-009) |
| `wallet.ts:246` | An earlier opening is still pending. Wait a few minutes before retrying. | existing: locks a second opening from the same wallet output until the first has expired; new: the two CS-008 tests |
| `chain.ts:367` | Preprod index is stale, the network is wrong or this device’s clock is off. Check the clock, then refresh. | existing: rejects stale, mismatched and unavailable sources; new: names the device clock when the chain time and the clock disagree (CS-010) |

Workstream E removed each of these rules alone and ran the affected test files: 11 changes, all caught.

With all 18 patches applied, the code guard tool removed each of the 126 checks in turn. 122 were caught. The other 4 have no effect, for the reasons in the tool's list: `builder.ts:270`, `campaign.ts:129`, `campaign.ts:135` and `[id].ts:177` in that stack. The four checks above are at `client.ts:197`, `wallet.ts:158`, `wallet.ts:246` and `chain.ts:371` there, and each was caught by the test named above. CS-020 adds three checks to `pledgeRange` (`campaign.ts:290`, `:294` and `:298` in that stack), and its tests catch each one.

On `fix/cosponsor-audit-batch-2`, with the follow-up commits, the tool selects 126 checks: 122 caught and 4 with no effect (`builder.ts:270`, `campaign.ts:129`, `campaign.ts:135` and `[id].ts:187` on the branch). "Sign in to open a campaign." is no longer in the tool's list of checks without effect, because a test now covers it.

## Changed files

| File | Status |
| --- | --- |
| `.dev.vars.example` | Reviewed, H. The pilot variables are commented out, so the default is off |
| `.github/workflows/cosponsor.yml` | Reviewed, H. Read-only, no secrets, `pull_request`, actions pinned to the `ci.yml` SHAs, which match their version tags on 21 December 2026. Notes in H-08 |
| `AGENTS.md` | Reviewed, H. Claims hold, checked against the gate tests |
| `README.md` | Reviewed, H. Claims hold |
| `cosponsor/.gitignore` | Reviewed, H. Covers build output, artifacts and keys. No issue |
| `cosponsor/AGENTS.md` | Commands and contract claims checked, A to D |
| `cosponsor/ASSESSMENT.md` | Commands and contract claims checked, A to D |
| `cosponsor/LICENSE` | Reviewed, H. Standard MIT text, bundled into the kit |
| `cosponsor/README.md` | Commands and contract claims checked, A to D. "Costs and stray value" (lines 18-22) and the participant list (lines 9-16) checked against the page, F. Consistent |
| `cosponsor/RECOVERY.md` | Reviewed in full. Every command run, G. Claims at `:17`, `:21`, `:29`, `:62`, `:75` in CS-015 to CS-018. Text changed by CS-018 |
| `cosponsor/aiken.lock` | Reviewed, H. Matches `aiken.toml`. CI fails on any change |
| `cosponsor/aiken.toml` | Reviewed, H. Tags can move, but CI checks the source hashes and the script hash. The MIT licence is an owner item |
| `cosponsor/evidence/bounds.json` | Replayed or compared by the scripts, A. Contents not reviewed by hand |
| `cosponsor/evidence/dependencies.json` | Replayed or compared by the scripts, A. Contents not reviewed by hand |
| `cosponsor/evidence/local.json` | Replayed or compared by the scripts, A. Contents not reviewed by hand |
| `cosponsor/evidence/preprod-evaluation.json` | Replayed or compared by the scripts, A. Contents not reviewed by hand |
| `cosponsor/evidence/preprod.json` | Replayed or compared by the scripts, A. Contents not reviewed by hand |
| `cosponsor/evidence/preview-evaluation.json` | Replayed or compared by the scripts, A. Contents not reviewed by hand |
| `cosponsor/evidence/preview-history.json` | Replayed or compared by the scripts, A. Contents not reviewed by hand |
| `cosponsor/evidence/preview.json` | Replayed or compared by the scripts, A. Contents not reviewed by hand |
| `cosponsor/evidence/tip.json` | Replayed or compared by the scripts, A. Contents not reviewed by hand |
| `cosponsor/evidence/upstream.json` | Replayed or compared by the scripts, A. Contents not reviewed by hand |
| `cosponsor/evidence/verification.json` | Replayed or compared by the scripts, A. Contents not reviewed by hand |
| `cosponsor/lib/body.ak` | Tested, B to D |
| `cosponsor/lib/body.test.ak` | Tested, B to D |
| `cosponsor/lib/pool.ak` | Tested, B to D |
| `cosponsor/lib/pool.test.ak` | Tested, B to D |
| `cosponsor/validators/campaign.ak` | Tested, B to D |
| `migrations/0143_cosponsor.sql` | Tested, H. Applies to fresh and existing databases, and `DROP` restores 0142. `checked_at DEFAULT 0` is part of CS-011 |
| `package.json` | Reviewed, H. Only scripts changed. `package-lock.json` is identical to `main` |
| `scripts/cosponsor/blueprint.mjs` | Run, A. Not reviewed line by line |
| `scripts/cosponsor/browser.mjs` | Run, A. Not reviewed line by line |
| `scripts/cosponsor/check-ledger.mjs` | Run, A. Lines 1-25 read, G. Rest not reviewed line by line |
| `scripts/cosponsor/cli.mjs` | Run, A. Reviewed in full, G |
| `scripts/cosponsor/commands.mjs` | Run, A. Reviewed in full, G. CS-016, CS-019. `create`, `pledge` and `submit` reviewed only |
| `scripts/cosponsor/devnet.mjs` | Run, A. Reviewed in full, G. CS-019 |
| `scripts/cosponsor/evidence.mjs` | Run, A. Not reviewed line by line |
| `scripts/cosponsor/independent.mjs` | Run, A. Reviewed in full, every check exercised, G. CS-017, CS-018 |
| `scripts/cosponsor/install-tools.sh` | Reviewed, H. HTTPS only, sha256 checked before extraction. Digests recorded nowhere else (H-08). All 8 match upstream on 21 December 2026 |
| `scripts/cosponsor/local-budget.mjs` | Run, A. Not reviewed line by line |
| `scripts/cosponsor/measure.mjs` | Run, A. Not reviewed line by line |
| `scripts/cosponsor/mutation.mjs` | Run, A. Not reviewed line by line |
| `scripts/cosponsor/package.mjs` | Run, A. Reviewed in full, run in 3 layouts, G. CS-014 |
| `scripts/cosponsor/preprod-evaluation.mjs` | Reviewed, H. CI runs only the offline replay. No issue |
| `scripts/cosponsor/preview-evaluation.mjs` | Reviewed, H. Path allowlist, `redirect: 'error'`, genesis check. No issue |
| `scripts/cosponsor/properties.mjs` | Run, A. Not reviewed line by line |
| `scripts/cosponsor/public-evidence.mjs` | Reviewed, H. The token goes only to preprod Koios. No issue |
| `scripts/cosponsor/run-local.mjs` | Run, A. Read, G |
| `scripts/cosponsor/standalone-test.mjs` | Run, A. Reviewed in full, G. CS-019 |
| `scripts/cosponsor/synthetic-evaluation.mjs` | Reviewed, H. The replay recomputes budgets independently. No issue |
| `scripts/cosponsor/upstream-install.mjs` | Reviewed, H. Integrity-checked extraction, no lifecycle scripts. No issue |
| `scripts/cosponsor/upstream-report.mjs` | Reviewed, H. No issue |
| `scripts/cosponsor/upstream.sh` | Reviewed, H. Manual only, runs in temporary folders. No issue |
| `src/components/SubmitGovAction.tsx` | Tested, H. Ordinary submission unchanged with the feature off, on and unticked, for other types and on mainnet. 6 new and 118 existing tests pass |
| `src/components/cosponsor/Campaign.dom.test.tsx` | Run and tested by display mutation, F. It caught 2 of 28 changes. CS-024 |
| `src/components/cosponsor/Campaign.tsx` | Reviewed in full and run in Chromium at 390, 910 and 1180, F. CS-020, CS-021, CS-023, CS-024 |
| `src/components/cosponsor/Open.tsx` | Reviewed in full, F. Run in Chromium at 390 only. CS-021 |
| `src/components/cosponsor/Shared.tsx` | Reviewed in full and run in Chromium, F. CS-020, CS-021, CS-022, CS-024 |
| `src/components/cosponsor/cosponsor.css` | Reviewed in full and measured in Chromium at 390, 910 and 1180, F. No finding |
| `src/env.d.ts` | Reviewed, H. No issue |
| `src/lib/cosponsor/__tests__/example.ts` | Reviewed in full, E (test double used by every proof) |
| `src/lib/cosponsor/__tests__/wallet.ts` | Reviewed in full, E (test double used by every proof) |
| `src/lib/cosponsor/acceptance.test.ts` | Run, A. Read where used |
| `src/lib/cosponsor/acceptance.ts` | Reviewed, H. Offline reviewer tool. No issue for H |
| `src/lib/cosponsor/builder.ts` | Tested, B to D and CS-006. Reviewed in full, E |
| `src/lib/cosponsor/campaign.test.ts` | Run, A. Offline evaluator helper read and reused, E |
| `src/lib/cosponsor/campaign.ts` | Tested, B to D and CS-006. Reviewed in full, E |
| `src/lib/cosponsor/chain.test.ts` | Reviewed in full, E |
| `src/lib/cosponsor/chain.ts` | Checks tested one by one, CS-006. Reviewed in full, E |
| `src/lib/cosponsor/client.ts` | Checks tested one by one, CS-006. Reviewed in full, E |
| `src/lib/cosponsor/contract/attacks.test.ts` | Run, A. Read where used |
| `src/lib/cosponsor/contract/helpers.ts` | Added by CS-001. Test helper for the attack and round tests, run in A to C |
| `src/lib/cosponsor/contract/rounds.test.ts` | Run, A. Read where used |
| `src/lib/cosponsor/gate.ts` | Tested, H. Off on mainnet, with the network unset and with any other pilot value, in the API and in gov-sync |
| `src/lib/cosponsor/guards.test.ts` | Reviewed in full, E. Added by the fixes |
| `src/lib/cosponsor/localLedger.test.ts` | Run, A. Read where used |
| `src/lib/cosponsor/opening.test.ts` | Reviewed in full, E. Added by the fixes |
| `src/lib/cosponsor/script.json` | Reproduced from source, A |
| `src/lib/cosponsor/store.ts` | Reviewed and tested, H. CS-011, CS-012, H-05. Racing refreshes are safe, and a weakened cursor guard is caught |
| `src/lib/cosponsor/store.workers.test.ts` | Run, A. Read where used |
| `src/lib/cosponsor/wallet.test.ts` | Reviewed in full, E |
| `src/lib/cosponsor/wallet.ts` | Checks tested one by one, CS-006. Reviewed in full, E |
| `src/lib/db/requestDb.ts` | Reviewed, H. CoSponsor routes read the primary. No issue |
| `src/lib/sync/phases/governance.ts` | Reviewed, H. Gated on the token and preprod. Feeds CS-011 |
| `src/lib/sync/phases/registries.test.ts` | Run, A. Read where used |
| `src/pages/api/cosponsor/[id].ts` | Reviewed and tested, H. Gate, limits, same-origin check, sign-in and draft ownership hold. CS-012, CS-013, H-04, H-06 |
| `src/pages/api/cosponsor/__tests__/routes.workers.test.ts` | Run, A. Read where used |
| `src/pages/cosponsor/[id].astro` | Reviewed in full, F. No finding. The pilot gate belongs to H |
| `src/pages/ga/new.astro` | Reviewed, H. The toggle follows `pilot()` and the pause |
| `src/pages/t/[slug].astro` | Reviewed, H. Runs only under `pilot()`, lists only campaigns with a projection. No issue |
| `tsconfig.json` | Reviewed, H. No issue. Type check: 0 errors |
| `workers/gov-sync/src/index.ts` | Tested, H. Same gate as the app, through the real `scheduled()` |
