use aiken/collection/list
use aiken/fuzz
use aiken/primitive/bytearray.{from_int_big_endian}
use aiken/primitive/int
use cardano/assets
use cardano/transaction.{NoDatum, Output, OutputReference}
use pool.{Closed, Config, Credit, Refunding, Returned, State, Submitted}

fn config(target: Int, seed: ByteArray) -> Config {
  Config {
    seed: OutputReference { transaction_id: seed, output_index: 0 },
    commitment: seed,
    cutoff: 100,
    earliest_return: 200,
    target,
    reserve: 6_000_000,
    minimum: 2_000_000,
    url: "ipfs://locally-frozen-proposal",
    anchor_hash: seed,
  }
}

fn credit(n: Int, amount: Int) -> Credit {
  Credit {
    key: from_int_big_endian(n, 28),
    stake: from_int_big_endian(n + 1, 28),
    amount,
  }
}

fn output(c: Credit) -> Output {
  Output {
    address: pool.payout(c),
    value: assets.from_lovelace(c.amount),
    datum: NoDatum,
    reference_script: None,
  }
}

fn deposit() -> Fuzzer<Int> {
  fuzz.int_between(2_000_000, 45_000_000_000)
}

fn paid_in_order(
  state: State,
  ordered: List<Credit>,
  paid: Int,
  principal: Int,
) -> Bool {
  when ordered is {
    [] -> paid == principal && state.stage == Closed && state.credits == []
    [c, ..xs] -> {
      let next = pool.pay(state, [c.key], [output(c)])
      let released = paid + c.amount
      and {
        next.excess == state.excess,
        pool.locked(state, 6_000_000) - pool.locked(next, 6_000_000) == c.amount,
        released <= principal,
        released + pool.total(next.credits) == principal,
        paid_in_order(next, xs, released, principal),
      }
    }
  }
}

test conservation(
  data via fuzz.tuple5(
    fuzz.bytearray_fixed(32),
    fuzz.list_between(deposit(), 1, 8),
    fuzz.bool(),
    fuzz.bool(),
    fuzz.int_between(0, 1000000000),
  ),
) {
  let (seed, unsorted, reverse, returned, extra) = data
  // Largest first always covers an even share of the open slots.
  let amounts = list.sort(unsorted, fn(a, b) { int.compare(b, a) })
  let principal = list.foldl(amounts, 0, fn(x, n) { x + n })
  let cfg = config(principal, seed)
  let credits = list.indexed_map(amounts, credit)
  let funded =
    list.foldl(
      credits,
      pool.initial,
      fn(c, s) { pool.pledge(s, c, cfg, [c.key]) },
    )
  let submitted = State { ..funded, stage: Submitted }
  let state =
    if returned {
      State { ..submitted, stage: Returned, excess: extra }
    } else {
      funded
    }
  let order =
    if reverse {
      list.reverse(credits)
    } else {
      credits
    }
  let batch =
    pool.pay(state, list.map(order, fn(c) { c.key }), list.map(credits, output))
  and {
    pool.locked(funded, cfg.reserve) == principal + cfg.reserve,
    pool.locked(submitted, cfg.reserve) == cfg.reserve,
    pool.total(state.credits) == principal,
    batch.stage == Closed,
    pool.locked(batch, cfg.reserve) == cfg.reserve + state.excess,
    paid_in_order(state, order, 0, principal),
  }
}

test top_up_aggregates_only_same_key(
  data via fuzz.tuple3(deposit(), deposit(), deposit()),
) {
  let (n, m, c) = data
  let b = m + c
  let a = n + b
  let cfg = config(a + b + c, #"")
  let x = credit(1, a)
  let y = credit(2, b)
  let first = pool.pledge(pool.initial, x, cfg, [x.key])
  let second = pool.pledge(first, y, cfg, [y.key])
  let filled = pool.pledge(second, credit(1, c), cfg, [x.key])
  let part = pool.pay(filled, [x.key], [output(credit(1, a + c))])
  filled.credits == [credit(1, a + c), y] && part.credits == [y] && part.stage == Refunding
}

test payout_redirect_rejected(n via deposit()) fail {
  let c = credit(1, n)
  let before = State { ..pool.initial, credits: [c] }
  pool.pay(before, [c.key], [output(credit(2, n))]).stage == Closed
}

test short_payment_rejected(n via deposit()) fail {
  let c = credit(1, n)
  let before = State { ..pool.initial, credits: [c] }
  pool.pay(before, [c.key], [output(credit(1, n - 1))]).stage == Closed
}

test replay_rejected(n via deposit()) fail {
  let c = credit(1, n)
  let before =
    State { ..pool.initial, credits: [c, credit(2, n)], stage: Returned }
  let paid = pool.pay(before, [c.key], [output(c)])
  pool.pay(paid, [c.key], [output(c)]).stage == Closed
}

test locked_deposit_rejected(n via deposit()) fail {
  let c = credit(1, n)
  let before = State { ..pool.initial, credits: [c], stage: Submitted }
  pool.pay(before, [c.key], [output(c)]).stage == Closed
}

test excess_rejected(n via deposit()) fail {
  let x = credit(1, n + 1)
  pool.pledge(pool.initial, x, config(n, #""), [x.key]).credits == [x]
}

test unsigned_credit_rejected(n via deposit()) fail {
  let x = credit(1, n)
  pool.pledge(pool.initial, x, config(n, #""), []).credits == [x]
}

// Vary the removal position at each step, including interleaved claims.
fn shuffled(credits: List<Credit>, n: Int) -> List<Credit> {
  when credits is {
    [] -> []
    _ -> {
      let size = list.length(credits)
      expect Some(c) = list.at(credits, n % size)
      [c, ..shuffled(list.delete(credits, c), n / size)]
    }
  }
}

test all_payment_positions(
  sample via fuzz.tuple(
    fuzz.list_between(deposit(), 1, 8),
    fuzz.int_between(0, 40319),
  ),
) {
  let (amounts, n) = sample
  let credits = list.indexed_map(amounts, credit)
  let state = State { ..pool.initial, credits: credits, stage: Returned }
  paid_in_order(state, shuffled(credits, n), 0, pool.total(credits))
}

test duplicate_batch_entry_rejected(n via deposit()) fail {
  let c = credit(1, n)
  let state =
    State { ..pool.initial, credits: [c, credit(2, n)], stage: Returned }
  pool.pay(state, [c.key, c.key], [output(c)]).stage == Returned
}

test different_stake_on_top_up_rejected(n via deposit()) fail {
  let c = credit(1, n)
  let other = Credit { ..c, stake: #"" }
  let state = State { ..pool.initial, credits: [c] }
  pool.total(pool.pledge(state, other, config(n * 2, #""), [c.key]).credits) == n * 2
}

test dust_remainder_rejected(
  sample via fuzz.tuple(deposit(), fuzz.int_between(1, 1999999)),
) fail {
  let (n, dust) = sample
  let c = credit(1, n)
  pool.pledge(pool.initial, c, config(n + dust, #""), [c.key]).credits == [c]
}

// The smallest amounts that new keys may pledge in turn. No pledge runs here.
fn smallest(target: Int, i: Int, count: Int) -> List<Credit> {
  if i > count {
    []
  } else {
    let free = pool.cap + 1 - i
    let amount = ( target + free - 1 ) / free
    [credit(i, amount), ..smallest(target - amount, i + 1, count)]
  }
}

// Keys that each pledge the smallest allowed amount fill any target. Each
// sample checks one position: the contract accepts that pledge, and only the
// last one completes the target. The ledger rehearsal makes all of them.
test smallest_first_pledges_fill_the_target(
  sample via fuzz.tuple3(
    deposit(),
    fuzz.int_between(0, 99),
    fuzz.int_between(1, 100),
  ),
) {
  let (n, extra, count) = sample
  let target = n * pool.cap + extra
  let after = smallest(target, 1, count)
  let before = State { ..pool.initial, credits: list.take(after, count - 1) }
  expect Some(c) = list.last(after)
  let next = pool.pledge(before, c, config(target, #""), [c.key])
  next.credits == after && pool.total(after) == target == ( count == pool.cap )
}

test first_pledge_below_even_share_rejected(
  n via fuzz.int_between(2_000_001, 45_000_000_000),
) fail {
  let c = credit(1, n - 1)
  pool.pledge(pool.initial, c, config(n * pool.cap, #""), [c.key]).credits == [
    c,
  ]
}

// The share counts only slots that are still free.
test late_small_key_rejected(
  n via fuzz.int_between(2_000_001, 45_000_000_000),
) fail {
  let state =
    State {
      ..pool.initial,
      credits: list.indexed_map(list.repeat(n, pool.cap - 2), credit),
    }
  let c = credit(pool.cap - 1, n - 1)
  list.length(pool.pledge(state, c, config(n * pool.cap, #""), [c.key]).credits) == pool.cap - 1
}

test small_top_up_allowed(n via deposit()) {
  let c = credit(1, n)
  let state = State { ..pool.initial, credits: [c] }
  let more = credit(1, 2_000_000)
  pool.pledge(state, more, config(n * pool.cap + 4_000_000, #""), [c.key]).credits == [
    credit(1, n + 2_000_000),
  ]
}

test final_key_must_complete_target(n via deposit()) fail {
  let credits = list.indexed_map(list.repeat(n, pool.cap - 1), credit)
  let state = State { ..pool.initial, credits: credits }
  let last = credit(pool.cap, n)
  pool.total(
    pool.pledge(state, last, config(n * ( pool.cap + 1 ), #""), [last.key]).credits,
  ) == n * pool.cap
}

// Written out, so that a changed pool.cap fails here.
test contributor_101_rejected(n via deposit()) fail {
  let credits = list.indexed_map(list.repeat(n, 100), credit)
  let state = State { ..pool.initial, credits: credits }
  let extra = credit(101, n)
  list.length(
    pool.pledge(state, extra, config(n * 101, #""), [extra.key]).credits,
  ) == 101
}

test contributor_100_accepted(n via deposit()) {
  let credits = list.indexed_map(list.repeat(n, 99), credit)
  let state = State { ..pool.initial, credits: credits }
  let last = credit(100, n)
  list.length(
    pool.pledge(state, last, config(n * 100, #""), [last.key]).credits,
  ) == 100
}

// The minimum is one hundredth of the deposit. It holds for top-ups as well.
test pledge_below_strict_minimum_rejected(
  sample via fuzz.tuple(deposit(), fuzz.bool()),
) fail {
  let (minimum, top_up) = sample
  let cfg = Config { ..config(minimum * pool.cap, #""), minimum: minimum }
  let old = credit(1, minimum)
  let state =
    State {
      ..pool.initial,
      credits: if top_up {
        [old]
      } else {
        []
      },
    }
  let c = credit(1, minimum - 1)
  pool.pledge(state, c, cfg, [c.key]).stage == pool.initial.stage
}

test strict_minimum_fills_the_target(
  sample via fuzz.tuple(deposit(), fuzz.int_between(1, 100)),
) {
  let (minimum, count) = sample
  let cfg = Config { ..config(minimum * pool.cap, #""), minimum: minimum }
  let credits = list.indexed_map(list.repeat(minimum, count - 1), credit)
  let c = credit(count, minimum)
  let next =
    pool.pledge(State { ..pool.initial, credits: credits }, c, cfg, [c.key])
  next.credits == list.concat(credits, [c]) && pool.total(next.credits) == cfg.target == (
    count == pool.cap
  )
}
