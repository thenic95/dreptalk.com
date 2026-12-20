// Restricted Conway CDDL, independent of wallet serializers. V3 does not
// expose the anchor. Rebuild the ENTIRE body, with no free CBOR fragments.
// Field 11 is mirrored in the continuing inline datum, not the redeemer
// (redeemers themselves are an input to the ledger script integrity hash).
use aiken/cbor.{serialise}
use aiken/crypto.{blake2b_256}
use aiken/primitive/bytearray.{concat, from_int_big_endian, length}
use cardano/address.{Address, Inline, VerificationKey}
use cardano/assets
use cardano/transaction.{OutputReference, Transaction}
use pool.{Config, State}

fn ref(r: OutputReference) -> ByteArray {
  expect length(r.transaction_id) == 32 && r.output_index >= 0
  #"825820" |> concat(r.transaction_id) |> concat(serialise(r.output_index))
}

fn key_address(a: Address) -> ByteArray {
  expect VerificationKey(key) = a.payment_credential
  when a.stake_credential is {
    None -> concat(#"581d60", key)
    Some(Inline(VerificationKey(stake))) ->
      #"583900" |> concat(key) |> concat(stake)
    _ -> fail
  }
}

fn bytes(b: ByteArray) -> ByteArray {
  let n = length(b)
  expect n >= 24
  if n < 256 {
    #"58" |> concat(from_int_big_endian(n, 1)) |> concat(b)
  } else {
    #"59" |> concat(from_int_big_endian(n, 2)) |> concat(b)
  }
}

pub fn matches(
  tx: Transaction,
  id: ByteArray,
  config: Config,
  next: State,
  ttl: Int,
  collateral: OutputReference,
  loss: Int,
  back: Int,
) -> Bool {
  expect [a, b] = tx.inputs
  expect [_, change] = tx.outputs
  expect ttl > 0 && loss > 0 && back > 0 && length(next.integrity) == 32
  let addr = key_address(change.address)
  let state_output =
    #"a300581d70"
      |> concat(id)
      |> concat(#"0182")
      |> concat(serialise(config.reserve))
      |> concat(#"a1581c")
      |> concat(id)
      |> concat(#"a14001")
      |> concat(#"028201d818")
      |> concat(bytes(serialise(next)))
  let proposal =
    #"84"
      |> concat(serialise(config.target))
      |> concat(#"581df0")
      |> concat(id)
      |> concat(#"81068278")
      |> concat(from_int_big_endian(length(config.url), 1))
      |> concat(config.url)
      |> concat(#"5820")
      |> concat(config.anchor_hash)
  let body =
    #"aa00d9010282"
      |> concat(ref(a.output_reference))
      |> concat(ref(b.output_reference))
      |> concat(#"0182")
      |> concat(state_output)
      |> concat(#"82")
      |> concat(addr)
      |> concat(serialise(assets.lovelace_of(change.value)))
      |> concat(#"02")
      |> concat(serialise(tx.fee))
      |> concat(#"03")
      |> concat(serialise(ttl))
      |> concat(#"0b5820")
      |> concat(next.integrity)
      |> concat(#"0dd9010281")
      |> concat(ref(collateral))
      |> concat(#"0f00")
      |> concat(#"1082")
      |> concat(addr)
      |> concat(serialise(back))
      |> concat(#"11")
      |> concat(serialise(loss))
      |> concat(#"14d9010281")
      |> concat(proposal)
  blake2b_256(body) == tx.id
}
