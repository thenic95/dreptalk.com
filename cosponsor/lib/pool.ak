use aiken/collection/list
use aiken/primitive/bytearray
use cardano/address.{Address, Inline, VerificationKey}
use cardano/assets
use cardano/transaction.{NoDatum, Output, OutputReference}

pub type Config {
  seed: OutputReference,
  commitment: ByteArray,
  cutoff: Int,
  earliest_return: Int,
  target: Int,
  reserve: Int,
  minimum: Int,
  url: ByteArray,
  anchor_hash: ByteArray,
}

pub type Credit {
  key: ByteArray,
  stake: ByteArray,
  amount: Int,
}

pub type Stage {
  Funding
  Submitted
  Returned
  Refunding
  Closed
}

pub type State {
  stage: Stage,
  credits: List<Credit>,
  excess: Int,
  integrity: ByteArray,
}

pub type Action {
  Pledge(Credit)
  Submit { ttl: Int, collateral: OutputReference, loss: Int, back: Int }
  Collect
  Pay(List<ByteArray>)
}

// Contributors per campaign. The state output lists every one of them, so this
// is bounded by the transaction size. See cosponsor/evidence/bounds.json.
pub const cap = 100

pub const initial =
  State { stage: Funding, credits: [], excess: 0, integrity: #"" }

pub fn total(credits: List<Credit>) -> Int {
  list.foldl(credits, 0, fn(c, n) { n + c.amount })
}

pub fn locked(state: State, reserve: Int) -> Int {
  reserve + state.excess + if state.stage == Submitted {
    0
  } else {
    total(state.credits)
  }
}

pub fn payout(c: Credit) -> Address {
  Address {
    payment_credential: VerificationKey(c.key),
    stake_credential: if c.stake == #"" {
      None
    } else {
      Some(Inline(VerificationKey(c.stake)))
    },
  }
}

fn add(credits: List<Credit>, c: Credit) -> List<Credit> {
  when credits is {
    [] -> [c]
    [x, ..xs] ->
      if x.key == c.key {
        expect x.stake == c.stake
        [Credit { ..x, amount: x.amount + c.amount }, ..xs]
      } else {
        [x, ..add(xs, c)]
      }
  }
}

pub fn pledge(
  before: State,
  c: Credit,
  config: Config,
  signers: List<ByteArray>,
) -> State {
  expect before.stage == Funding
  expect bytearray.length(c.key) == 28
  expect c.stake == #"" || bytearray.length(c.stake) == 28
  expect list.has(signers, c.key)
  expect c.amount >= config.minimum
  let credits = add(before.credits, c)
  let remaining = config.target - total(credits)
  let count = list.length(credits)
  expect count <= cap
  expect remaining == 0 || count < cap && remaining >= config.minimum
  // A new key takes a slot for good. It must cover an even share
  // of what is missing, so small pledges cannot use up the slots.
  expect
    count == list.length(before.credits) || c.amount * ( cap - count ) >= remaining
  State { ..before, credits: credits }
}

// The validator supplies only the contiguous payouts between the state and
// the fee payer's change. Consume them in credit order, exactly once.
fn paid_in_full(credits: List<Credit>, outputs: List<Output>) -> Bool {
  when credits is {
    [] -> outputs == []
    [c, ..cs] -> {
      expect [o, ..os] = outputs
      // Only external funds can supply additional minimum ADA.
      let coin = assets.lovelace_of(o.value)
      o.address == payout(c) && coin >= c.amount && o.value == assets.from_lovelace(
        coin,
      ) && o.datum == NoDatum && o.reference_script == None && paid_in_full(
        cs,
        os,
      )
    }
  }
}

pub fn pay(state: State, keys: List<ByteArray>, outputs: List<Output>) -> State {
  expect
    state.stage == Returned || state.stage == Funding || state.stage == Refunding
  expect keys != []
  let (paid, rest) =
    list.partition(state.credits, fn(c) { list.has(keys, c.key) })
  // Each key occurs once by construction. A second script input cannot
  // satisfy another campaign using any of these same outputs.
  expect list.length(keys) == list.length(paid)
  expect paid_in_full(paid, outputs)
  let stage =
    if rest == [] {
      Closed
    } else if state.stage == Returned {
      Returned
    } else {
      Refunding
    }
  State { ..state, stage: stage, credits: rest }
}
