// Exercise the distributed, Preprod-only file outside this checkout. Only
// the chain transport and wall clock are replaced. No node or D1 required.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundle, json } from '../../src/lib/cosponsor/chain.ts';
import { preprodMs, datum, locked, keyOf } from '../../src/lib/cosponsor/campaign.ts';
import { build } from '../../src/lib/cosponsor/builder.ts';
import { bytesToHex as hex, hexToBytes as bytes } from '../../src/lib/crypto/hex.ts';
import { encodeBech32 } from '../../src/lib/crypto/bech32.ts';
import {
  wallet,
  params as p,
  c,
  s,
  addr,
  cutoffSlot,
  readySlot,
  ledger,
  pledge,
  target,
} from '../../src/lib/cosponsor/__tests__/example.ts';

const dir = mkdtempSync(join(tmpdir(), 'cosponsor-standalone-'));
const write = (name, value) => writeFileSync(join(dir, name), json(value));
const feeWallet = { ...wallet, funds: { ...wallet.funds, ref: `${'44'.repeat(32)}#0` } };
const rpcParams = {
  governanceActionDeposit: { ada: { lovelace: Number(p.gov_action_deposit) } },
  governanceActionLifetime: p.gov_action_lifetime,
  stakeCredentialDeposit: { ada: { lovelace: Number(p.key_deposit) } },
  minFeeCoefficient: p.min_fee_a,
  minFeeConstant: { ada: { lovelace: p.min_fee_b } },
  maxTransactionSize: { bytes: p.max_tx_size },
  minUtxoDepositCoefficient: Number(p.coins_per_utxo_size),
  scriptExecutionPrices: { memory: '577/10000', cpu: '721/10000000' },
  collateralPercentage: p.collateral_percent,
  maxExecutionUnitsPerTransaction: { memory: p.max_tx_ex_mem, cpu: p.max_tx_ex_steps },
  plutusCostModels: { 'plutus:v3': p.cost_models.PlutusV3 },
};
function exercise(outcome) {
  const chain = ledger();
  chain.next({ kind: 'create' });
  const credit = chain.next(pledge(1, 125000000n));
  chain.next(pledge(2, target - 125000000n));
  chain.h.slot = cutoffSlot;
  if (outcome === 'claim') {
    chain.h.slot = cutoffSlot - 1;
    chain.next({ kind: 'submit' });
    chain.h.slot = readySlot;
    chain.h.rewards = target;
    chain.next({ kind: 'collect-return' });
    chain.h.rewards = 0n;
  }
  const receipt = { campaignId: c.id, address: addr(1), txId: credit.txId, amount: '125000000' };
  const exported = bundle(c, receipt);
  const expected = build(c, chain.context(), feeWallet, {
    kind: outcome,
    keys: [keyOf(receipt.address)],
  });
  const rows = chain.txs.map((tx, i) => ({
    transaction_id: tx.txId,
    output_index: 0,
    address: c.address,
    datum_type: 'inline',
    datum: hex(datum(tx.next)),
    value: { coins: Number(locked(s, tx.next)), assets: { [c.id]: 1 } },
    spent_at: chain.txs[i + 1] ? { transaction_id: chain.txs[i + 1].txId } : null,
  }));
  const live = rows.at(-1);
  const outputs = [
    {
      transaction: { id: live.transaction_id },
      index: 0,
      address: c.address,
      value: { ada: { lovelace: live.value.coins }, [c.id]: { '': 1 } },
      datum: live.datum,
    },
    ...[feeWallet.funds, feeWallet.collateral].map(x => ({
      transaction: { id: x.ref.slice(0, 64) },
      index: 0,
      address: encodeBech32('addr_test', bytes(x.address)),
      value: { ada: { lovelace: Number(x.amount) } },
    })),
  ];
  const fixture = {
    now: preprodMs(chain.h.slot),
    rows,
    outputs,
    'queryNetwork/genesisConfiguration': { networkMagic: 1, network: 'testnet' },
    'queryLedgerState/tip': { slot: chain.h.slot },
    'queryLedgerState/epoch': chain.context().params.epoch_no,
    'queryLedgerState/protocolParameters': rpcParams,
    'queryLedgerState/rewardAccountSummaries': [
      { from: 'script', credential: c.id, rewards: { ada: { lovelace: 0 } } },
    ],
    evaluateTransaction: [
      {
        validator: { purpose: 'spend', index: expected.purposes[0].index },
        budget: { memory: 300000, cpu: 100000000 },
      },
    ],
  };
  write('fixture.json', fixture);
  write('receipt.json', exported);
  write('campaign.json', bundle(c));
  write('wallet.json', feeWallet);
  const spawn = args =>
    spawnSync(process.execPath, ['--import', './transport.mjs', 'recover.mjs', ...args], {
      cwd: dir,
      env: { HOME: dir },
      encoding: 'utf8',
      timeout: 15000,
    });
  const run = (args, success = true) => {
    const child = spawn(args);
    assert.equal(child.status, success ? 0 : 1, child.stderr.slice(-500));
    return success ? JSON.parse(child.stdout) : child.stderr;
  };
  const id = run(['verify', '--bundle', 'receipt.json']).id;
  assert.equal(id, c.id);
  // RECOVERY.md's table tells users what to do from the phase that inspect prints.
  const shown = outcome === 'claim' ? 'Claimable' : 'Refundable';
  assert.equal(run(['inspect', '--bundle', 'receipt.json']).phase, shown);
  const direct = run(['inspect', '--bundle', 'campaign.json', '--kupo', 'http://127.0.0.1:99']);
  assert.equal(direct.phase, shown);
  const walletFile = `${outcome}-wallet.json`;
  const restored = run([
    'wallet',
    '--funds',
    feeWallet.funds.ref,
    '--collateral',
    feeWallet.collateral.ref,
    '--change',
    encodeBech32('addr_test', bytes(feeWallet.change)),
    '--out',
    walletFile,
  ]);
  assert.deepEqual(restored, JSON.parse(json(feeWallet)));
  const nodeOnly = run([
    'recover',
    '--bundle',
    'campaign.json',
    '--address',
    encodeBech32('addr_test', bytes(addr(1))),
    '--wallet',
    walletFile,
    '--kupo',
    'http://127.0.0.1:99',
    '--out',
    `${outcome}-node.tx`,
  ]);
  assert.equal(nodeOnly.transaction, expected.txId);
  const args = [
    'recover',
    '--bundle',
    'receipt.json',
    '--wallet',
    'wallet.json',
    '--out',
    `${outcome}.tx`,
  ];
  const result = run(args);
  assert.equal(result.operation, outcome);
  assert.equal(result.transaction, expected.txId);
  assert.equal(
    JSON.parse(readFileSync(join(dir, `${outcome}.tx`), 'utf8')).cborHex,
    expected.unsigned,
  );
  // RECOVERY.md saves stdout as preview.json. A refused write must not print a preview.
  const repeated = spawn(args);
  assert.equal(repeated.status, 1);
  assert.match(repeated.stderr, /EEXIST/);
  assert.equal(repeated.stdout, '');
  // RECOVERY.md switches to the campaign-only export when Kupo fails. Name the failed source.
  for (const [flag, url, message] of [
    ['--kupo', 'http://127.0.0.1:2', /Cannot reach Kupo at http:\/\/127\.0\.0\.1:2 \(ECONNREFUSED/],
    ['--kupo', 'http://127.0.0.1:3', /Cannot read Kupo at http:\/\/127\.0\.0\.1:3: HTTP 503/],
    ['--ogmios', 'http://127.0.0.1:2', /Cannot reach Ogmios at http:\/\/127\.0\.0\.1:2/],
  ])
    assert.match(run(['inspect', '--bundle', 'receipt.json', flag, url], false), message);
  // Ogmios 7 omits an undelegated script account. Refunds and claims do not read it.
  write('fixture.json', { ...fixture, 'queryLedgerState/rewardAccountSummaries': [] });
  const unlisted = run([...args.slice(0, -1), `${outcome}-unlisted.tx`]);
  assert.equal(unlisted.transaction, expected.txId);
  if (outcome === 'claim') {
    // Collection does read it, so without a summary it still needs --socket.
    const [submit] = chain.txs.filter(tx => tx.next.stage === 'Submitted');
    const before = {
      ...outputs[0],
      transaction: { id: submit.txId },
      value: { ada: { lovelace: Number(locked(s, submit.next)) }, [c.id]: { '': 1 } },
      datum: hex(datum(submit.next)),
    };
    write('fixture.json', {
      ...fixture,
      'queryLedgerState/rewardAccountSummaries': [],
      outputs: [before, ...outputs.slice(1)],
    });
    const collect = ['recover', '--bundle', 'campaign.json', '--wallet', 'wallet.json'];
    assert.match(run([...collect, '--out', 'collect.tx'], false), /Supply --socket/);
  }
  write('fixture.json', fixture);
  write('receipt.json', { ...exported, receipt: { ...receipt, amount: '20000000' } });
  assert.match(run(args, false), /unrelated or invalid/);
  write('receipt.json', { ...exported, templateHash: '00'.repeat(28) });
  assert.match(run(args, false), /mismatch/);
  write('receipt.json', exported);
  for (const genesis of [
    { networkMagic: 2, network: 'testnet' },
    { networkMagic: 764824073, network: 'mainnet' },
  ]) {
    write('fixture.json', { ...fixture, 'queryNetwork/genesisConfiguration': genesis });
    assert.match(run(args, false), /Wrong Cardano network/);
  }
  console.log(
    'Offline fixture',
    outcome,
    'matched reviewed bytes and rejected invalid receipts, templates, Preview and mainnet',
  );
}
try {
  // A kit without its package records and notices still runs. Refuse it here.
  const release = JSON.parse(readFileSync('cosponsor/artifacts/manifest.json', 'utf8'));
  const kit = readFileSync('cosponsor/artifacts/recover.mjs', 'utf8');
  assert(release.dependencies.length > 0, 'The kit records no bundled packages.');
  for (const x of release.dependencies)
    assert(kit.includes(`${x.name} ${x.version} · ${x.license}`), `No notice for ${x.name}.`);
  copyFileSync('cosponsor/artifacts/recover.mjs', join(dir, 'recover.mjs'));
  writeFileSync(
    join(dir, 'transport.mjs'),
    `
    import {readFileSync} from 'node:fs';
    const f=JSON.parse(readFileSync('fixture.json','utf8'));
    Date.now=()=>f.now;
    globalThis.fetch=async (url,options)=>{
      const location=new URL(url);
      // Port 2 refuses connections, as undici reports them. Port 3 answers 503.
      if(location.port==='2')throw new TypeError('fetch failed',{cause:Object.assign(Error('connect ECONNREFUSED 127.0.0.1:2'),{code:'ECONNREFUSED'})});
      if(location.port==='3')return new Response('',{status:503});
      if(location.origin==='http://127.0.0.1:1442'&&location.pathname.startsWith('/matches/'))return Response.json(f.rows);
      if(location.origin!=='http://127.0.0.1:1337')throw Error('Unexpected service');
      const {method,params}=JSON.parse(options.body);
      if(method==='queryLedgerState/utxo'){
        if (params.addresses) return Response.json({result:f.outputs.filter(x=>params.addresses.includes(x.address))});
        const {transaction,index}=params.outputReferences[0];
        return Response.json({result:f.outputs.filter(x=>x.transaction.id===transaction.id&&x.index===index)});
      }
      if(!(method in f))throw Error('Unexpected RPC');
      return Response.json({result:f[method]});
    };
  `,
  );
  exercise('refund');
  exercise('claim');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
