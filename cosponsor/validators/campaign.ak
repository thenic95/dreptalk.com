use aiken/collection/list
use aiken/fuzz
use aiken/interval.{Finite}
use aiken/primitive/bytearray.{from_int_big_endian, length}
use body
use cardano/address.{Credential, Script}
use cardano/assets.{PolicyId}
use cardano/certificate.{RegisterCredential}
use cardano/governance.{NicePoll, ProposalProcedure}
use cardano/script_context.{ScriptContext}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use pool.{
  Action, Collect, Config, Funding, Pay, Pledge, Returned, State, Submit,
  Submitted,
}

fn output_state(tx: Transaction, id: PolicyId, cfg: Config) -> State {
  expect [o] = transaction.find_script_outputs(tx.outputs, id)
  expect o.address == address.from_script(id)
  expect o.reference_script == None
  expect InlineDatum(d) = o.datum
  expect state: State = d
  expect
    o.value == assets.merge(
      assets.from_asset(id, #"", 1),
      assets.from_lovelace(pool.locked(state, cfg.reserve)),
    )
  state
}

fn before(tx: Transaction, t: Int) -> Bool {
  let upper = tx.validity_range.upper_bound
  expect Finite(n) = upper.bound_type
  n < t || n == t && !upper.is_inclusive
}

fn from(tx: Transaction, t: Int) -> Bool {
  expect Finite(n) = tx.validity_range.lower_bound.bound_type
  n >= t
}

fn only_script(tx: Transaction, ref: OutputReference) -> PolicyId {
  expect [input] =
    list.filter(
      tx.inputs,
      fn(i) {
        when i.output.address.payment_credential is {
          Script(_) -> True
          _ -> False
        }
      },
    )
  expect Script(id) = input.output.address.payment_credential
  expect input.output_reference == ref
  expect assets.quantity_of(input.output.value, id, #"") == 1
  id
}

validator campaign(cfg: Config) {
  mint(_redeemer: Data, id: PolicyId, tx: Transaction) {
    expect tx.mint == assets.from_asset(id, #"", 1)
    expect tx.proposal_procedures == [] && tx.withdrawals == []
    expect list.any(tx.inputs, fn(i) { i.output_reference == cfg.seed })
    expect [RegisterCredential { credential, .. }] = tx.certificates
    expect credential == Script(id)
    expect cfg.target >= cfg.minimum && cfg.minimum > 0 && cfg.reserve > 0
    expect cfg.earliest_return > cfg.cutoff
    expect length(cfg.commitment) == 32 && length(cfg.anchor_hash) == 32
    expect length(cfg.url) >= 24 && length(cfg.url) <= 128
    expect before(tx, cfg.cutoff)
    output_state(tx, id, cfg) == pool.initial
  }

  spend(
    datum: Option<State>,
    action: Action,
    ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(old) = datum
    let id = only_script(tx, ref)
    let next = output_state(tx, id, cfg)
    expect assets.is_zero(tx.mint) && tx.certificates == []
    expect action == Collect || tx.withdrawals == []
    expect tx.proposal_procedures == [] || old.stage == Funding
    when action is {
      Pledge(c) -> {
        expect tx.proposal_procedures == [] && before(tx, cfg.cutoff)
        next == pool.pledge(old, c, cfg, tx.extra_signatories)
      }
      Submit { ttl, collateral, loss, back } -> {
        expect before(tx, cfg.cutoff)
        expect old.stage == Funding && pool.total(old.credits) == cfg.target
        expect
          next == State { ..old, stage: Submitted, integrity: next.integrity }
        expect
          tx.proposal_procedures == [
            ProposalProcedure {
              deposit: cfg.target,
              return_address: Script(id),
              governance_action: NicePoll,
            },
          ]
        body.matches(tx, id, cfg, next, ttl, collateral, loss, back)
      }
      Collect -> {
        expect old.stage == Submitted && from(tx, cfg.earliest_return)
        expect [Pair(account, balance)] = tx.withdrawals
        expect account == Script(id) && balance >= cfg.target
        expect next.excess >= balance - cfg.target
        next == State { ..old, stage: Returned, excess: next.excess }
      }
      Pay(keys) -> {
        expect tx.proposal_procedures == []
        expect old.stage == Returned || from(tx, cfg.cutoff)
        expect next.excess >= old.excess
        expect [head, ..outputs] = tx.outputs
        expect head.address == address.from_script(id)
        let count = list.length(keys)
        // The last output is change. Never count it toward principal, even
        // if the fee payer is one of the credited keys.
        expect list.length(outputs) == count + 1
        next == pool.pay(
          State { ..old, excess: next.excess },
          keys,
          list.take(outputs, count),
        )
      }
    }
  }

  withdraw(_redeemer: Data, credential: Credential, tx: Transaction) {
    expect Script(id) = credential
    // Spending the unique authenticated state also runs spend. Only Collect
    // permits a withdrawal; the entire balance must remain at the script.
    list.any(
      tx.inputs,
      fn(i) {
        i.output.address == address.from_script(id) && assets.quantity_of(
          i.output.value,
          id,
          #"",
        ) == 1
      },
    )
  }

  else(_: ScriptContext) {
    fail
  }
}

// Two different state tokens must never count the same payout twice.
fn state_input(i: Int) -> Input {
  let id = from_int_big_endian(i, 28)
  Input {
    output_reference: OutputReference {
      transaction_id: from_int_big_endian(i, 32),
      output_index: 0,
    },
    output: Output {
      address: address.from_script(id),
      value: assets.from_asset(id, #"", 1),
      datum: InlineDatum(pool.initial),
      reference_script: None,
    },
  }
}

test campaign_id_is_input_policy(i via fuzz.int_between(0, 4294967295)) {
  let a = state_input(i)
  only_script(
    Transaction { ..transaction.placeholder, inputs: [a] },
    a.output_reference,
  ) == from_int_big_endian(i, 28)
}

test mixed_campaigns_rejected(i via fuzz.int_between(0, 4294967295)) fail {
  let a = state_input(i)
  let b = state_input(i + 1)
  only_script(
    Transaction { ..transaction.placeholder, inputs: [a, b] },
    a.output_reference,
  ) == from_int_big_endian(i, 28)
}

test unthreaded_spend_rejected(i via fuzz.int_between(0, 4294967295)) fail {
  let a = state_input(i)
  let b = state_input(i + 1)
  let forged =
    Input { ..a, output: Output { ..a.output, value: b.output.value } }
  only_script(
    Transaction { ..transaction.placeholder, inputs: [forged] },
    a.output_reference,
  ) == from_int_big_endian(i, 28)
}

test validity_boundaries(t via fuzz.int_between(1, 4000000000000)) {
  let tx = transaction.placeholder
  and {
    before(Transaction { ..tx, validity_range: interval.entirely_before(t) }, t),
    !before(Transaction { ..tx, validity_range: interval.before(t) }, t),
    !before(
      Transaction { ..tx, validity_range: interval.entirely_before(t + 1) },
      t,
    ),
    from(Transaction { ..tx, validity_range: interval.after(t) }, t),
    !from(Transaction { ..tx, validity_range: interval.after(t - 1) }, t),
  }
}
