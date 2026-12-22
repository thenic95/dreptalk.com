# Recovering a CoSponsor 0.2.0 Preprod pledge

Keep this file, the campaign export, your receipt export and a verified copy of `recover.mjs` together. All exports are public. Keep wallet secrets separate. The program accepts no signing keys or seed phrases. It prepares an unsigned transaction only.

A confirmed pledge credits one fixed address. Its payment key controls the payout. The public receipt names a campaign, pledge transaction, address and amount. Multiple pledges to the same payment key and stake credential aggregate. A single claim pays that key's full remaining balance. You can sponsor someone else's fees without controlling their key. You cannot pay a different address, replace a lost key or release a principal early.

## Get and verify the tool

Use the audited copy for the exact campaign version when one exists. This experimental build has no audit or public acceptance. Verify the SHA-256 against a manifest you obtained independently. A checksum supplied with a file only checks for accidental damage unless its source is trusted. From a matching checkout and lockfile, `npm ci` followed by `npm run build:cosponsor:recovery` creates `cosponsor/artifacts/`. The CI artifact also contains this directory. With Info-ZIP available, add `-- --zip` to the build command for a standalone archive. Copy the kit away from the site and repository. Unpack it and run the following in the directory containing `recover.mjs` with Node 24 or later.

```sh
shasum -a 256 -c SHA256SUMS
node recover.mjs --help
node recover.mjs verify --bundle receipt.json
```

`verify` is offline. It recomputes the frozen snapshot commitment, compiled script, campaign ID, script address, stake account and exact serialization. Compare the ID to the payment script on your confirmed Preprod pledge and compare the transaction hash with your wallet history. The name of a draft, a screenshot, a file name or an editable web address is insufficient. Offline verification cannot attest that a pledge confirmed.

## Read the current balance

Use an independent synced Preprod node (network magic 1). The program checks the Shelley genesis and tip, asks Ogmios for protocol parameters and evaluates the transaction against the node. Ogmios 7 omits the campaign's undelegated stake account from its summaries. Only collecting the ledger return reads that balance. For it, supply `--socket` pointing to the same node so `cardano-cli conway query stake-address-info` can verify the reward credential and balance. Refunds and claims do not need `--socket`. The default executable is `cardano-cli` on your path. Leave `CARDANO_CLI` unset unless pointing it to a trusted local executable.

For a receipt, Kupo must index the campaign policy from before opening and retain spent matches and inline datums. Use its `<campaign-hash>.*` pattern or a full history index. The tool checks the pledge delta and cross-checks the current output against Ogmios. Default local HTTP endpoints are Kupo port 1442 and Ogmios port 1337. Override with `--kupo` and `--ogmios`. Remote sources require HTTPS. A source can see your requested public references. Prefer nodes you control. A dishonest Kupo can make a false receipt look valid. It cannot change who is paid or how much.

```sh
node recover.mjs inspect --bundle receipt.json --socket /path/to/preprod.socket
```

If Kupo is unavailable, use **the campaign-only export** with `inspect`. It queries Ogmios by script address, locates the unique token, and verifies the value and inline datum. It does not verify a historical pledge. The displayed payment addresses are raw hex. For a payment supply `--address` with the original `addr_test…` address or raw address hex. The address must be in the current state. An invalid receipt is rejected when presented. Never change payout details in an export.

| Observed state | What to do |
| --- | --- |
| Funding or Funded | No early refund. If fully funded, anyone can pay for the frozen proposal transaction before the cutoff. |
| Refundable | The cutoff has passed without submission. Build an individual refund. No proposer, site session or hosted approval is needed. |
| Awaiting ledger return | Collection requires a credited registered account and the published earliest return time. A submitted action cannot be refunded by timeout. |
| Claimable | The collection confirmed. Build an individual claim. |
| Closed or key absent | No further payment to that key is available from the current state. Look up the payment in your wallet and confirm the history independently. |

## Supply fees without sharing keys

Use two distinct, unspent ADA-only wallet outputs. One covers fees, possible minimum ADA increases and change. The other supplies collateral. Do not select an output with tokens, a datum or reference script. Use your own testnet payment key change address. You may need to split outputs first in your test wallet. Identify both original transaction hashes and output indices from your wallet or synced node. Replace the three shell variables below with public values. This command queries the node for the addresses and amounts.

```sh
node recover.mjs wallet --funds "$FEE_TXID_INDEX" --collateral "$COLLATERAL_TXID_INDEX" \
  --change "$CHANGE_ADDRESS" --out wallet.json
```

The input format is `TXID#INDEX`. Alternatively write the file directly using raw address hex and decimal strings for lovelace. The placeholders below are deliberately invalid.

```json
{
  "change": "<raw testnet change address>",
  "funds": { "ref": "<64 hex digits>#0", "address": "<raw fee address>", "amount": "10000000" },
  "collateral": { "ref": "<64 hex digits>#1", "address": "<raw collateral address>", "amount": "5000000" }
}
```

## Build and review one payment

```sh
node recover.mjs recover --bundle receipt.json --wallet wallet.json \
  --socket /path/to/preprod.socket --out unsigned.tx > preview.json
```

With the campaign-only export and a known original address, use the following command instead.

```sh
node recover.mjs recover --bundle campaign.json --address "$ORIGINAL_PAYOUT_ADDRESS" \
  --wallet wallet.json --socket /path/to/preprod.socket --out unsigned.tx > preview.json
```

1. Read `preview.json`. All ADA fields are integer lovelace. Check network, campaign, operation, every fixed payment, change, UTxOs, fee, collateral at risk, permanent top-up, validity end and transaction ID. Inspect the actual unsigned Conway text envelope independently with `cardano-cli debug transaction view --tx-file unsigned.tx`. Compare its body hash using `cardano-cli conway transaction txid --tx-file unsigned.tx --output-text`. Stop on any mismatch.
2. Use a separate **Preprod-only** signing wallet that supports importing a Conway transaction and preserves its body, redeemers and V3 script. Sign only the reviewed body for the fee and collateral keys. Submit the signed transaction through a trusted Preprod node or wallet. An optional relay has no authority over the payout. This release has no CLI signing or submission command. It does not certify external wallet import support.
3. If the operation is `collect-return`, the outputs go to the script and fee payer's change. Once confirmed, run `inspect` again, select fresh inputs, then run `recover` with new output names to build the actual claim. The first caller pays the collection fee. A subsequent claimant only pays for their payment. Claims and refunds are full principal plus any necessary externally funded minimum-ADA top-up.
4. Save the preview and transaction ID. Wait for chain confirmation and check the fixed address received its payment. A competing claim can consume the state. If a batch fails, refresh and build one payment for an outstanding key. Output files created by the CLI cannot overwrite an existing file.

## Outages, timeouts and rollbacks

- **Site or D1 unavailable.** Use the exported bundle and the standalone program. No session, database row, proprietary provider token, proposer action or operator signature is needed. If only the receipt is saved, its public `snapshot` and script also describe the campaign. Obtain a full Kupo history to check it.
- **Indexer stale or inconsistent.** Wait for sync or switch to an independent node. Verify the genesis, current UTxO and registration again. For a campaign-only export no Kupo connection is necessary.
- **Wallet or relay failed.** Check the exact preview hash in the node history. If the body may have been relayed, keep the pending ID and wait through its validity interval. Never pay again based on a timeout. Verify both the state and the wallet inputs before a fresh preview. A rollback can remove a previously observed transaction.
- **Fee payer unavailable.** Another Preprod wallet can build from its own fee inputs. This cannot redirect the payout. Losing the recorded payment key can make the returned ADA unspendable.
- **Unexpected version, hash, budget, outcome or amount.** Stop signing. Preserve the public bundle, transaction IDs and observations. Compare with independently verified source and node data. There is no operator override. Do not send funds or secrets to anyone offering a manual refund.
