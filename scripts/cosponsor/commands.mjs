import { parseArgs } from 'node:util';
import { readFileSync, writeFileSync } from 'node:fs';
import { rawAddress, sources } from './independent.mjs';
import { amount, check, keyOf, epochStart, total } from '../../src/lib/cosponsor/campaign.ts';
import {
  bundle,
  freeze,
  newNonce,
  restore,
  json,
  phase,
  walletSchema,
  receiptSchema,
} from '../../src/lib/cosponsor/chain.ts';
import { build } from '../../src/lib/cosponsor/builder.ts';

const flags = [
  'kupo',
  'ogmios',
  'socket',
  'wallet',
  'funds',
  'collateral',
  'change',
  'bundle',
  'metadata',
  'url',
  'draft',
  'cutoff',
  'amount',
  'address',
  'out',
  'receipt',
];
export async function runCli({
  parseBundle = restore,
  connect = sources,
  buildUnsigned = build,
} = {}) {
  if (process.argv.length === 2 || process.argv[2] === '--help') {
    console.log(`CoSponsor 0.2.0 · Preprod only · builds unsigned Conway transactions

node recover.mjs verify --bundle receipt.json
node recover.mjs inspect --bundle receipt.json
node recover.mjs wallet --funds TXID#INDEX --collateral TXID#INDEX --change addr_test… --out wallet.json
node recover.mjs recover --bundle receipt.json --wallet wallet.json --out unsigned.tx

verify checks the snapshot and script offline. inspect and recover use Kupo
(--kupo http://127.0.0.1:1442) and Ogmios (--ogmios http://127.0.0.1:1337).
Use --socket PATH to query a locally synced Preprod node with cardano-cli when
Ogmios omits an undelegated account. Use full history to verify a receipt.

The wallet file has "change" (raw address hex), "funds" and "collateral".
Each input has "ref" (txid#index), "address" (raw address hex), and "amount"
(a string of lovelace). Never supply keys or a seed phrase.

Recovery can first collect a ledger return. After confirmation refresh the
wallet file and run again to build the claim. With a campaign-only bundle,
specify --address with the original payout address in raw hex or addr_test form.
Campaign-only recovery reads the authenticated state directly from Ogmios.
Other commands include create, pledge, submit, collect-return, claim, refund
and export. Check cosponsor/README.md for the full rehearsal instructions.`);
    return;
  }
  const { positionals, values: v } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(flags.map(x => [x, { type: 'string' }])),
  });
  const [cmd] = positionals;
  const load = path => JSON.parse(readFileSync(path, 'utf8'));
  const save = (name, data) => writeFileSync(name, `${json(data)}\n`, { flag: 'wx', mode: 0o600 });

  check(
    positionals.length === 1 &&
      [
        'wallet',
        'create',
        'verify',
        'inspect',
        'pledge',
        'submit',
        'collect-return',
        'refund',
        'claim',
        'export',
        'recover',
      ].includes(cmd),
    'Use create, inspect, pledge, submit, collect-return, refund, claim, export or recover. See cosponsor/README.md.',
  );
  const chain = connect({
    kupo: v.kupo ?? 'http://127.0.0.1:1442',
    ogmios: v.ogmios ?? 'http://127.0.0.1:1337',
    socket: v.socket,
  });
  if (cmd === 'wallet') {
    check(v.out, 'Provide --out wallet.json.');
    const verified = await chain.walletInputs(v.funds, v.collateral, v.change);
    save(v.out, verified);
    return console.log(json(verified));
  }
  const wallet = v.wallet ? walletSchema.parse(load(v.wallet)) : null;
  let c, ctx, receipt, action;
  if (cmd === 'create') {
    check(
      wallet && v.metadata && v.url && v.draft && v.cutoff,
      'Specify wallet, CIP-108 metadata, IPFS URL, draft and cutoff slot.',
    );
    const { slot, params } = await chain.head();
    check(slot >= epochStart(params.epoch_no), 'Inconsistent parameters');
    const text = readFileSync(v.metadata, 'utf8');
    check(JSON.parse(text).body?.title, 'Invalid CIP-108 metadata');
    c = freeze(params, wallet.funds.ref, v.draft, v.url, text, Number(v.cutoff), newNonce());
    ctx = { slot, params, registered: false, rewards: 0n };
    action = { kind: cmd };
  } else {
    check(v.bundle, 'Provide --bundle with the exported campaign or receipt file.');
    ({ c, receipt } = parseBundle(load(v.bundle)));
    if (cmd === 'verify')
      return console.log(
        json({
          scope: 'offline snapshot only',
          network: c.s.network,
          id: c.id,
          templateHash: c.templateHash,
          procedureHex: c.procedureHex,
          returnAccount: c.reward,
          snapshot: c.s,
        }),
      );
    if (v.receipt) receipt = receiptSchema.parse(load(v.receipt));
    ctx = await chain.inspect(c, receipt);
    const state = ctx.current.state;
    if (cmd === 'inspect')
      return console.log(
        json({
          id: c.id,
          account: c.reward,
          phase: phase(c.s, state, ctx.slot),
          slot: ctx.slot,
          rewards: ctx.rewards,
          remaining: total(state),
          current: ctx.current,
        }),
      );
    if (cmd === 'export') {
      check(receipt && v.out, 'Provide a confirmed --receipt and --out file.');
      return save(v.out, bundle(c, receipt));
    }
    if (cmd === 'pledge') {
      check(wallet && v.amount, 'Provide --amount in test ADA and a fee wallet.');
      action = { kind: cmd, credit: { address: wallet.funds.address, amount: amount(v.amount) } };
    } else if (
      cmd === 'submit' ||
      cmd === 'collect-return' ||
      (cmd === 'recover' && state.stage === 'Submitted')
    ) {
      action = { kind: cmd === 'recover' ? 'collect-return' : cmd };
    } else {
      const address = receipt?.address ?? (v.address && rawAddress(v.address));
      check(
        address && state.credits.some(x => x.address === address),
        'No outstanding entitlement for this payout address.',
      );
      action = {
        kind: cmd === 'recover' ? (state.stage === 'Returned' ? 'claim' : 'refund') : cmd,
        keys: [keyOf(address)],
      };
    }
  }
  check(wallet && v.out, 'Provide a wallet UTxO file and --out for the unsigned transaction.');
  await chain.verify(wallet);
  const tx = buildUnsigned(c, ctx, wallet, action);
  const measured = await chain.evaluate(tx);
  const preview = {
    network: c.s.network,
    magic: c.s.magic,
    slot: ctx.slot,
    operation: action.kind,
    campaign: c.id,
    transaction: tx.txId,
    procedure: c.procedureHex,
    returnAccount: c.reward,
    cutoff: c.s.cutoffSlot,
    validUntil: tx.ttl,
    fee: tx.fee,
    setup: tx.setup,
    contribution: tx.contribution,
    collateralAtRisk: tx.collateral,
    inputs: [wallet.funds.ref, wallet.collateral.ref],
    collateralInput: tx.collateralInput,
    payouts: tx.payouts,
    minimumAdaTopUp: tx.topUp,
    permanentTopUp: tx.stateTopUp,
    change: tx.changeAmount,
    changeAddress: wallet.change,
    measured,
  };
  if (cmd === 'create') save(`${v.out}.campaign.json`, bundle(c));
  if (cmd === 'pledge')
    save(`${v.out}.pending.json`, {
      campaignId: c.id,
      address: wallet.funds.address,
      amount: tx.contribution,
      txId: tx.txId,
    });
  save(v.out, {
    type: 'Tx ConwayEra',
    description: `Unsigned CoSponsor ${c.s.network} transaction`,
    cborHex: tx.unsigned,
  });
  // Print only after every file is written, so a saved preview matches the file on disk.
  console.log(json(preview));
}
