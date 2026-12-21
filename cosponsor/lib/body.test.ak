// The fixed pieces below were written by builder.ts, not by body.ak, so these
// properties keep the two encoders in agreement.
use aiken/cbor.{serialise}
use aiken/crypto.{blake2b_256}
use aiken/fuzz
use aiken/primitive/bytearray.{concat, from_int_big_endian, length}
use body
use cardano/address.{Address, Inline, VerificationKey}
use cardano/assets
use cardano/transaction.{Input, NoDatum, Output, OutputReference, Transaction}
use pool.{Config, Credit, State, Submitted}

const integrity =
  #"31b4c7fbdc05f46ab80b0c768528fa5a37a011c014369ce88a9b9a3b18e83233"

const collateral_id =
  #"efefefefefefefefefefefefefefefefefefefefefefefefefefefefefefefef"

fn next(sealed: ByteArray) -> State {
  State {
    stage: Submitted,
    credits: [
      Credit {
        key: #"01010101010101010101010101010101010101010101010101010101",
        stake: #"88888888888888888888888888888888888888888888888888888888",
        amount: 400000000,
      },
      Credit {
        key: #"02020202020202020202020202020202020202020202020202020202",
        stake: #"88888888888888888888888888888888888888888888888888888888",
        amount: 600000000,
      },
    ],
    excess: 0,
    integrity: sealed,
  }
}

fn raw(fee: Int, sealed: ByteArray, collateral: ByteArray) -> ByteArray {
  let datum = serialise(next(sealed))
  #"aa00d90102828258201212121212121212121212121212121212121212121212121212121212121212008258209999999999999999999999999999999999999999999999999999999999999999010182a300581d70d8beca8a09b5a88b94f192bb8dfa93d64e1a5ff32b0e284e1ef4a0b601821a005b8d80a1581cd8beca8a09b5a88b94f192bb8dfa93d64e1a5ff32b0e284e1ef4a0b6a14001028201d818"
    |> concat(#"58")
    |> concat(from_int_big_endian(length(datum), 1))
    |> concat(datum)
    |> concat(
        #"8258390001010101010101010101010101010101010101010101010101010101888888888888888888888888888888888888888888888888888888881b000000025403685602",
      )
    |> concat(serialise(fee))
    |> concat(#"031a087372940b5820")
    |> concat(sealed)
    |> concat(#"0dd9010281825820")
    |> concat(collateral)
    |> concat(
        #"000f00108258390001010101010101010101010101010101010101010101010101010101888888888888888888888888888888888888888888888888888888881a008bdd01111a000cb97f14d9010281841a3b9aca00581df0d8beca8a09b5a88b94f192bb8dfa93d64e1a5ff32b0e284e1ef4a0b68106827842697066733a2f2f6261666b726569646762657a3367706b683379627a73347077696563627075327a6e346f6661796d6565797332616b7034327a676e34777a63633458208dd64b0190ca6550cc681f4a1043187c64663c6f658d8939c22326132eeec285",
      )
}

fn output(n: Int) -> Output {
  Output {
    address: Address {
      payment_credential: VerificationKey(
        #"01010101010101010101010101010101010101010101010101010101",
      ),
      stake_credential: Some(
        Inline(
          VerificationKey(
            #"88888888888888888888888888888888888888888888888888888888",
          ),
        ),
      ),
    },
    value: assets.from_lovelace(n),
    datum: NoDatum,
    reference_script: None,
  }
}

fn check(fee: Int, sealed: ByteArray, collateral: ByteArray) -> Bool {
  let cfg =
    Config {
      seed: OutputReference {
        transaction_id: #"1212121212121212121212121212121212121212121212121212121212121212",
        output_index: 0,
      },
      commitment: #"b7e43708e215ee9789c07baf28b36c382e09c450ef1d59d6da643db0dacd7fcf",
      cutoff: 1797467200000,
      earliest_return: 1800921600000,
      target: 1000000000,
      reserve: 6000000,
      minimum: 2000000,
      url: "ipfs://bafkreidgbez3gpkh3ybzs4pwiecbpu2zn4ofaymeeys2akp42zgn4wzcc4",
      anchor_hash: #"8dd64b0190ca6550cc681f4a1043187c64663c6f658d8939c22326132eeec285",
    }
  let tx =
    Transaction {
      ..transaction.placeholder,
      id: blake2b_256(raw(fee, sealed, collateral)),
      inputs: [
        Input {
          output_reference: OutputReference {
            transaction_id: #"1212121212121212121212121212121212121212121212121212121212121212",
            output_index: 0,
          },
          output: output(1),
        },
        Input {
          output_reference: OutputReference {
            transaction_id: #"9999999999999999999999999999999999999999999999999999999999999999",
            output_index: 1,
          },
          output: output(1),
        },
      ],
      outputs: [output(1), output(9999444054)],
      fee: fee,
    }
  body.matches(
    tx,
    #"d8beca8a09b5a88b94f192bb8dfa93d64e1a5ff32b0e284e1ef4a0b6",
    cfg,
    next(sealed),
    141783700,
    OutputReference { transaction_id: collateral, output_index: 0 },
    833919,
    9166081,
  )
}

test builder_bytes_match(fee via fuzz.int_between(1, 1099511627776)) {
  check(fee, integrity, collateral_id)
}

// The caller chooses the collateral reference and the integrity value. Extra
// bytes in either would otherwise become part of the rebuilt body.
test overlong_collateral_id_rejected(
  extra via fuzz.bytearray_between(1, 40),
) fail {
  check(555946, integrity, concat(collateral_id, extra))
}

test overlong_integrity_rejected(extra via fuzz.bytearray_between(1, 8)) fail {
  check(555946, concat(integrity, extra), collateral_id)
}

test short_integrity_rejected(short via fuzz.bytearray_between(0, 31)) fail {
  check(555946, short, collateral_id)
}
