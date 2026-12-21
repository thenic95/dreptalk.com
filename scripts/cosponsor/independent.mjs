// Standalone recovery needs no DRepTalk API or index. Kupo discovers the
// thread token. Ogmios independently verifies the live UTxO and network.
import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import {
  ADDRESS,
  check,
  datum,
  locked,
  readDatum,
  reference,
} from '../../src/lib/cosponsor/campaign.ts';
import { assertFresh } from '../../src/lib/cosponsor/chain.ts';
import { paramsSchema, verifyEvaluation } from '../../src/lib/cosponsor/builder.ts';
import { hexToBytes as bytes, bytesToHex as hex } from '../../src/lib/crypto/hex.ts';
import { decodeBech32 } from '../../src/lib/crypto/bech32.ts';

export function rawAddress(address) {
  if (ADDRESS.test(address)) return address;
  const { prefix, data } = decodeBech32(address);
  const raw = hex(data);
  check(prefix === 'addr_test' && ADDRESS.test(raw), 'Expected a testnet key address.');
  return raw;
}
async function request(url, body, devnet = false, name = 'Ogmios') {
  const u = new URL(url);
  check(
    u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)),
    'Use HTTPS or a local node.',
  );
  // RECOVERY.md's fallback depends on which source failed. Name it.
  let res;
  try {
    res = await fetch(u, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    const reason = e.cause?.code ?? e.cause?.message ?? e.message;
    throw new Error(`Cannot reach ${name} at ${u.origin} (${reason}).`);
  }
  // Ogmios can return phase-two failures as HTTP 400. Include bounded
  // diagnostics only for the disposable ledger's own loopback endpoint.
  if (!res.ok && devnet && u.hostname === '127.0.0.1') {
    const failure = await res.json().catch(() => null);
    if (failure?.error) {
      const details = JSON.stringify(failure.error).slice(0, 1500);
      throw new Error(`Local Ogmios ${body.method} (HTTP ${res.status}) ${details}`);
    }
  }
  check(res.ok, `Cannot read ${name} at ${u.origin}: HTTP ${res.status}`);
  return res.json();
}
function price(s) {
  const [a, b] = s.split('/').map(Number);
  return a / b;
}
const integer = z.number().int().nonnegative();
export function sources({ kupo, ogmios, socket }, devnet = false) {
  const magic = devnet ? 42 : 1;
  async function rpc(method, params = {}) {
    const res = await request(ogmios, { jsonrpc: '2.0', method, params, id: 1 }, devnet);
    check(res.result !== undefined, res.error?.message ?? 'Missing Ogmios response');
    return res.result;
  }
  async function head() {
    const [genesis, tip, epoch, p] = await Promise.all([
      rpc('queryNetwork/genesisConfiguration', { era: 'shelley' }),
      rpc('queryLedgerState/tip'),
      rpc('queryLedgerState/epoch'),
      rpc('queryLedgerState/protocolParameters'),
    ]);
    check(
      genesis.networkMagic === magic && genesis.network === 'testnet',
      'Wrong Cardano network.',
    );
    if (!devnet) assertFresh(integer.parse(tip.slot));
    const params = paramsSchema.parse({
      epoch_no: epoch,
      gov_action_deposit: String(p.governanceActionDeposit.ada.lovelace),
      gov_action_lifetime: p.governanceActionLifetime,
      key_deposit: String(p.stakeCredentialDeposit.ada.lovelace),
      min_fee_a: p.minFeeCoefficient,
      min_fee_b: p.minFeeConstant.ada.lovelace,
      max_tx_size: p.maxTransactionSize.bytes,
      coins_per_utxo_size: String(p.minUtxoDepositCoefficient),
      price_mem: price(p.scriptExecutionPrices.memory),
      price_step: price(p.scriptExecutionPrices.cpu),
      collateral_percent: p.collateralPercentage,
      max_tx_ex_mem: p.maxExecutionUnitsPerTransaction.memory,
      max_tx_ex_steps: p.maxExecutionUnitsPerTransaction.cpu,
      cost_models: { PlutusV3: p.plutusCostModels['plutus:v3'] },
    });
    return { slot: tip.slot, params };
  }
  async function unspent(ref) {
    const [, i] = reference(ref);
    const id = ref.slice(0, 64);
    const outputs = await rpc('queryLedgerState/utxo', {
      outputReferences: [{ transaction: { id }, index: Number(i) }],
    });
    check(
      outputs.length === 1 && outputs[0].transaction.id === id && outputs[0].index === Number(i),
      'Output already spent or missing on node.',
    );
    return outputs[0];
  }
  async function getCoin(ref) {
    const o = await unspent(ref);
    check(
      Object.keys(o.value).length === 1 && !o.datum && !o.datumHash && !o.script,
      'Expected a plain ADA wallet input.',
    );
    return {
      ref,
      address: rawAddress(o.address),
      amount: BigInt(integer.positive().parse(o.value.ada.lovelace)),
    };
  }
  async function walletInputs(fundsRef, collateralRef, change) {
    check(
      fundsRef && collateralRef && fundsRef !== collateralRef && change,
      'Use two distinct inputs and a testnet change address.',
    );
    await head();
    const [funds, collateral] = await Promise.all([getCoin(fundsRef), getCoin(collateralRef)]);
    return { funds, collateral, change: rawAddress(change) };
  }
  async function verify(wallet) {
    for (const coin of [wallet.funds, wallet.collateral]) {
      const live = await getCoin(coin.ref);
      check(
        live.address === coin.address && live.amount === coin.amount,
        'Wallet input does not match the live node.',
      );
    }
  }
  // Only collection reads the balance. Ogmios 7 omits an undelegated account,
  // so other actions must not need --socket for it.
  async function account(c, needed) {
    const rows = await rpc('queryLedgerState/rewardAccountSummaries', { scripts: [c.id] });
    const row = rows.find(x => x.from === 'script' && x.credential === c.id);
    if (row) return BigInt(integer.parse(row.rewards.ada.lovelace));
    if (!needed && !socket) return 0n;
    check(
      socket,
      'Missing script account summary. Supply --socket for the cardano-cli node lookup.',
    );
    const [entry] = JSON.parse(
      execFileSync(
        process.env.CARDANO_CLI || 'cardano-cli',
        [
          'conway',
          'query',
          'stake-address-info',
          '--address',
          c.reward,
          '--socket-path',
          socket,
          '--testnet-magic',
          String(magic),
        ],
        { encoding: 'utf8', timeout: 15000 },
      ),
    );
    check(
      entry?.address === c.reward && entry.stakeRegistrationDeposit != null,
      'Script reward account is not registered.',
    );
    return BigInt(integer.parse(entry.rewardAccountBalance));
  }
  async function inspect(c, receipt) {
    const h = await head();
    // The unique token authenticates today's outstanding amount without a
    // history provider. An explicit receipt always requires its actual delta.
    if (!receipt) {
      const live = await rpc('queryLedgerState/utxo', { addresses: [c.address] });
      const matches = live.filter(o => o.address === c.address && o.value[c.id]?.[''] === 1);
      check(matches.length === 1, 'Missing or ambiguous live campaign.');
      const [o] = matches;
      const state = readDatum(bytes(o.datum), c.s);
      const ref = `${o.transaction.id}#${o.index}`;
      reference(ref);
      check(
        Object.keys(o.value).length === 2 &&
          Object.keys(o.value[c.id]).length === 1 &&
          BigInt(integer.parse(o.value.ada.lovelace)) === locked(c.s, state),
        'Unreconciled principal.',
      );
      const rewards = await account(c, state.stage === 'Submitted');
      return { ...h, registered: true, rewards, current: { state, ref } };
    }
    const rows = await request(
      `${kupo}/matches/${c.id}.*?order=oldest_first&resolve_hashes`,
      undefined,
      false,
      'Kupo',
    );
    const history = rows.map(row => {
      check(
        row.address === c.address &&
          row.datum_type === 'inline' &&
          row.value.assets[c.id] === 1 &&
          Object.keys(row.value.assets).length === 1,
        'Unexpected campaign UTxO.',
      );
      const state = readDatum(bytes(row.datum), c.s);
      check(
        BigInt(integer.parse(row.value.coins)) === locked(c.s, state),
        'Unreconciled principal.',
      );
      return {
        state,
        ref: `${row.transaction_id}#${row.output_index}`,
        hash: row.transaction_id,
        spent: row.spent_at?.transaction_id,
      };
    });
    const live = history.filter(x => !x.spent);
    check(live.length === 1, 'Missing or ambiguous live campaign.');
    const current = live[0];
    const out = await unspent(current.ref);
    check(
      out.address === c.address &&
        hex(datum(readDatum(bytes(out.datum), c.s))) === hex(datum(current.state)) &&
        out.value[c.id]?.[''] === 1 &&
        Object.keys(out.value).length === 2 &&
        BigInt(integer.parse(out.value.ada.lovelace)) === locked(c.s, current.state),
      'Kupo and Ogmios disagree.',
    );
    // Resolve predecessor links even when several transactions share a block.
    const previous = new Map(history.filter(x => x.spent).map(x => [x.spent, x]));
    const seen = new Set();
    let first = current;
    while (previous.has(first.hash)) {
      check(!seen.has(first.hash), 'Cyclic campaign history.');
      seen.add(first.hash);
      first = previous.get(first.hash);
    }
    check(
      seen.size + 1 === history.length &&
        first.state.stage === 'Funding' &&
        first.state.credits.length === 0,
      'Incomplete Kupo history. Use a provider that retains spent outputs.',
    );
    const after = history.find(x => x.hash === receipt.txId);
    const before = previous.get(receipt.txId);
    const amount = x =>
      x.state.credits.find(item => item.address === receipt.address)?.amount ?? 0n;
    check(
      receipt.campaignId === c.id &&
        before?.state.stage === 'Funding' &&
        after?.state.stage === 'Funding' &&
        BigInt(receipt.amount) >= BigInt(c.s.minimum) &&
        amount(after) - amount(before) === BigInt(receipt.amount),
      'Receipt is unrelated or invalid. Use a Kupo instance with full campaign history.',
    );
    const rewards = await account(c, current.state.stage === 'Submitted');
    return { ...h, registered: true, rewards, current: { state: current.state, ref: current.ref } };
  }
  async function evaluate(tx) {
    const result = await rpc('evaluateTransaction', {
      transaction: { cbor: tx.unsigned },
      additionalUtxo: [],
    });
    verifyEvaluation(
      tx,
      result.map(r => ({
        tag: r.validator.purpose === 'withdraw' ? 'reward' : r.validator.purpose,
        index: r.validator.index,
        mem: r.budget.memory,
        steps: r.budget.cpu,
      })),
    );
    return result;
  }
  return { head, inspect, verify, evaluate, walletInputs };
}
