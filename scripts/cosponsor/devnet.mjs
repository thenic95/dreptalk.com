// Native, loopback-only Conway ledger. Keys are generated inside this new
// test directory and can only be used on this throwaway network.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { checkLedger } from './check-ledger.mjs';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  renameSync,
  readFileSync,
  writeFileSync,
  openSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { bech32 } from 'bech32';
import { buildInfoActionMetadata } from '../../src/lib/governance/infoActionMetadata.ts';
import { CBOR, Transaction } from '@evolution-sdk/evolution';
import { z } from 'zod';
import { sources } from './independent.mjs';
import {
  CAP,
  RESERVE,
  minimumPledge,
  instantiate,
  digest,
  utf8,
  keyOf,
  encode,
  reference,
  readDatum,
  locked,
  snapshotSchema,
} from '../../src/lib/cosponsor/campaign.ts';
import { buildAt, set } from '../../src/lib/cosponsor/builder.ts';
import {
  bundle,
  json,
  newNonce,
  restore,
  event,
  historyView,
  reconcile,
} from '../../src/lib/cosponsor/chain.ts';
import { runCli } from './commands.mjs';
import { recoveryFiles, rehearse } from './hundred.mjs';
import { encodeBech32 } from '../../src/lib/crypto/bech32.ts';
import { bytesToHex as hex, hexToBytes as bytes } from '../../src/lib/crypto/hex.ts';

// Change only the disposable ledger clock. Both profiles must wait for the
// actual ledger credit and execute all of the same competing transactions.
const rapid = process.argv[2] === '--rapid';
if (rapid) process.argv.splice(2, 1);
// One hundred contributors need more room per epoch. See hundred.mjs.
const hundred = process.argv[2] === '--hundred';
if (hundred) process.argv.splice(2, 1);
const slotMs = rapid || hundred ? 50 : 100;
const epochSlots = rapid ? 200 : hundred ? 500 : 750;
// Keep the upper validity bound inside the node's forecast even just
// before an epoch transition. The rapid ledger only forecasts 30 slots
// at its shortest horizon. A 50-slot TTL can fail with PastHorizon there.
const validity = rapid ? 25 : 60;
const started = performance.now();
// The published bundle parser and snapshot schema, with the local genesis in
// place of Preprod's. Parsing also puts the keys in the committed order.
const localSnapshot = snapshotSchema.extend({
  network: z.literal('local'),
  magic: z.literal(42),
  epoch: z.number().int().nonnegative(),
});
const local = s => instantiate(localSnapshot.parse(s));

// The public CLI has no network switch. This test-only child process uses
// the same command with the disposable ledger's genesis and clock.
if (process.argv[2] === '--local-recovery') {
  process.argv.splice(2, 1);
  await runCli({
    connect: opts => sources(opts, true),
    parseBundle: b => restore(b, local),
    buildUnsigned: (c, ctx, w, a) =>
      buildAt(
        c,
        ctx,
        w,
        a,
        c.s.cutoffMs + (ctx.slot - c.s.cutoffSlot) * slotMs,
        undefined,
        validity,
      ),
  });
  process.exit(0);
}
assert(
  process.argv.length === 2 ||
    (!rapid && process.argv.length === 3 && process.argv[2] === '--evidence'),
  'Only the assurance command can replace release evidence.',
);
// Each run owns its loopback services. Avoid connecting to another test's
// indexer or a developer's existing node services on a well-known port.
async function ports() {
  const servers = [createServer(), createServer()];
  try {
    return await Promise.all(
      servers.map(async server => {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        return String(server.address().port);
      }),
    );
  } finally {
    for (const server of servers) server.close();
  }
}
const dir = mkdtempSync(join(tmpdir(), 'cos-'));
const cleanup = () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
// Also cover failures during genesis generation before the node is spawned.
process.once('exit', cleanup);
console.log('Local network', dir);
const env = {
  PATH: process.env.PATH,
  HOME: dir,
  TMPDIR: dir,
  LANG: 'en_US.UTF-8',
  CARDANO_CLI: process.env.CARDANO_CLI || 'cardano-cli',
  CARDANO_NODE: process.env.CARDANO_NODE || 'cardano-node',
  CARDANO_NODE_SOCKET_PATH: join(dir, 'node.socket'),
  CARDANO_NODE_NETWORK_ID: '42',
};
const run = (bin, ...args) =>
  execFileSync(bin, args, {
    cwd: dir,
    env,
    encoding: 'utf8',
    timeout: 60000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const cli = (...a) => run(env.CARDANO_CLI, 'conway', ...a);
const query = (...a) => JSON.parse(cli('query', ...a, '--testnet-magic', '42'));
const read = name => JSON.parse(readFileSync(join(dir, name), 'utf8'));
const write = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
const network = join(dir, 'local');
run(
  'cardano-testnet',
  'create-env',
  '--num-pool-nodes',
  '1',
  '--epoch-length',
  String(epochSlots),
  '--slot-length',
  String(slotMs / 1000),
  '--active-slots-coeff',
  rapid ? '0.5' : '0.2',
  '--testnet-magic',
  '42',
  '--output',
  network,
);
const config = read('local/configuration.yaml');
const genesis = read('local/shelley-genesis.json');
const byron = read('local/byron-genesis.json');
const conway = read('local/conway-genesis.json');
assert.equal(genesis.networkMagic, 42);
assert.equal(genesis.slotLength * 1000, slotMs);
assert.equal(genesis.epochLength, epochSlots);
const stabilityWindow = Math.ceil((3 * genesis.securityParam) / genesis.activeSlotsCoeff);
assert(validity < stabilityWindow, 'Local validity must fit within the ledger forecast.');
const start = Math.ceil(Date.now() / 1000) + (rapid ? 2 : 5);
genesis.systemStart = new Date(start * 1000).toISOString().replace('.000Z', 'Z');
byron.startTime = start;
Object.assign(genesis.protocolParams, {
  protocolVersion: { major: 11, minor: 0 },
  minFeeA: 44,
  minFeeB: 155381,
  keyDeposit: 2000000,
});
conway.govActionDeposit = 1000000000;
// A three-epoch window needs a return after its cutoff, so two epochs at least.
conway.govActionLifetime = hundred ? 2 : 1;
config.Configuration.Testing.ExperimentalHardForksEnabled = false;
for (const key of Object.keys(config.Configuration.Testing))
  if (key.includes('Dijkstra')) delete config.Configuration.Testing[key];
write('local/shelley-genesis.json', genesis);
write('local/byron-genesis.json', byron);
write('local/conway-genesis.json', conway);
config.Configuration.Protocol.ByronGenesisHash = run(
  env.CARDANO_CLI,
  'byron',
  'genesis',
  'print-genesis-hash',
  '--genesis-json',
  'local/byron-genesis.json',
);
for (const key of ['Shelley', 'Conway'])
  config.Configuration.Protocol[`${key}GenesisHash`] = digest(
    readFileSync(join(network, `${key.toLowerCase()}-genesis.json`)),
  );
write('local/configuration.yaml', config);
const log = openSync(join(dir, 'node.log'), 'w');
const node = spawn(
  env.CARDANO_NODE,
  [
    'run',
    '--config',
    'configuration.yaml',
    '--topology',
    'node-data/node1/topology.json',
    '--database-path',
    'db',
    '--socket-path',
    env.CARDANO_NODE_SOCKET_PATH,
    '--host-addr',
    '127.0.0.1',
    '--port',
    readFileSync(join(network, 'node-data/node1/port'), 'utf8').trim(),
    '--shelley-kes-key',
    'pools-keys/pool1/kes.skey',
    '--shelley-vrf-key',
    'pools-keys/pool1/vrf.skey',
    '--shelley-operational-certificate',
    'pools-keys/pool1/opcert.cert',
  ],
  { env, cwd: network, stdio: ['ignore', log, log] },
);
const children = [node];
function stop() {
  for (const child of children.toReversed()) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  }
}
process.once('exit', stop);
const cancelled = new AbortController();
function cancel(signal) {
  process.exitCode = signal === 'SIGINT' ? 130 : 143;
  cancelled.abort();
  stop();
}
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);
const profile = rapid ? ['--rapid'] : hundred ? ['--hundred'] : [];
const wait = ms => delay(ms, undefined, { signal: cancelled.signal });
async function until(fn, seconds = 35) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    cancelled.signal.throwIfAborted();
    for (const [i, child] of children.entries()) {
      if (child.exitCode !== null || child.signalCode !== null) {
        const name = ['node', 'kupo', 'ogmios'][i];
        throw Error(
          `${name} stopped. ${readFileSync(join(dir, `${name}.log`), 'utf8').slice(-1700)}`,
        );
      }
    }
    const val = await fn();
    if (val) return val;
    await wait(rapid || hundred ? 80 : 500);
  }
  throw Error(`Timed out waiting for ${fn}`);
}
// Sign and relay without waiting for a block. Returns the signed transaction.
function relay(unsigned, signers, id) {
  write('tx.json', { type: 'Tx ConwayEra', description: 'local ledger test', cborHex: unsigned });
  cli(
    'transaction',
    'sign',
    '--tx-file',
    'tx.json',
    ...signers.flatMap(i => ['--signing-key-file', `local/utxo-keys/utxo${i}/utxo.skey`]),
    '--testnet-magic',
    '42',
    '--out-file',
    'signed.json',
  );
  assert.equal(cli('transaction', 'txid', '--tx-file', 'signed.json', '--output-text'), id);
  cli('transaction', 'submit', '--tx-file', 'signed.json', '--testnet-magic', '42');
  return read('signed.json').cborHex;
}
function submit(unsigned, signers, id) {
  relay(unsigned, signers, id);
  return until(() => query('utxo', '--tx-in', `${id}#0`)[`${id}#0`]);
}

function save(evidence, artifact) {
  const durationMs = Math.round(performance.now() - started);
  const output = process.argv.includes('--evidence')
    ? `cosponsor/evidence/${evidence}.json`
    : `cosponsor/artifacts/${artifact}.json`;
  mkdirSync('cosponsor/artifacts', { recursive: true });
  const tmp = `${output}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...record, durationMs }, null, 2)}\n`);
  renameSync(tmp, output);
  console.log('Results', output, `after ${(durationMs / 1000).toFixed(1)} s`);
}
let record;
// biome-ignore lint/suspicious/noConfusingLabels: ends the run early but keeps the cleanup in finally
ledger: try {
  await until(
    () =>
      existsSync(env.CARDANO_NODE_SOCKET_PATH) &&
      Date.now() > start * 1000 + (rapid ? 200 : 1200) &&
      query('tip').block > 0,
  );
  const pp = query('protocol-parameters');
  record = {
    network: 'local',
    networkMagic: 42,
    slotLength: genesis.slotLength,
    epochLength: genesis.epochLength,
    start: genesis.systemStart,
    protocol: pp.protocolVersion,
    lifetime: pp.govActionLifetime,
    deposit: pp.govActionDeposit,
    node: run(env.CARDANO_NODE, '--version').split('\n')[0],
    cli: run(env.CARDANO_CLI, '--version').split('\n')[0],
    kupo: run('kupo', '--version').split('\n')[0],
    ogmios: run('ogmios', '--version').split('\n')[0],
    registrationDeposit: pp.stakeAddressDeposit,
    parametersDigest: digest(utf8(JSON.stringify(pp))),
    campaigns: [],
  };
  write('local/indexer.json', { ...config.Configuration.Protocol, Protocol: 'Cardano' });
  const args = [
    '--host',
    '127.0.0.1',
    '--node-socket',
    env.CARDANO_NODE_SOCKET_PATH,
    '--node-config',
    'indexer.json',
  ];
  const [kupoPort, ogmiosPort] = await ports();
  const kupo = `http://127.0.0.1:${kupoPort}`;
  const ogmios = `http://127.0.0.1:${ogmiosPort}`;
  for (const [bin, opts] of [
    ['kupo', ['--port', kupoPort, '--in-memory', '--since', 'origin', '--match', '*']],
    ['ogmios', ['--port', ogmiosPort]],
  ]) {
    const output = openSync(join(dir, `${bin}.log`), 'w');
    const service = spawn(bin, [...args, ...opts], {
      env,
      cwd: network,
      stdio: ['ignore', output, output],
    });
    children.push(service);
  }
  const independent = sources(
    {
      kupo,
      ogmios,
      socket: env.CARDANO_NODE_SOCKET_PATH,
    },
    true,
  );
  write('parameters.json', pp);
  console.log('Local Conway ledger ready. Epoch duration', (epochSlots * slotMs) / 1000, 's.');
  assert.equal(query('tip').era, 'Conway');
  const wallets = [];
  const initialOutputs = [];
  let initialRef;
  // One more than the cap competes for the last slot.
  const count = hundred ? CAP + 1 : 8;
  for (let i = 1; i <= count; i++) {
    const root = `local/utxo-keys/utxo${i}`;
    if (!existsSync(join(dir, root, 'utxo.vkey'))) {
      mkdirSync(join(dir, root), { recursive: true });
      run(
        env.CARDANO_CLI,
        'address',
        'key-gen',
        '--verification-key-file',
        `${root}/utxo.vkey`,
        '--signing-key-file',
        `${root}/utxo.skey`,
      );
    }
    const hash = run(
      env.CARDANO_CLI,
      'address',
      'key-hash',
      '--payment-verification-key-file',
      `local/utxo-keys/utxo${i}/utxo.vkey`,
    );
    const address = `00${hash}${hash}`;
    const collateral = 10000000n;
    const share = hundred ? 200000000n : 10000000000n;
    let funds = share;
    if (i === 1) {
      const [ref, out] = Object.entries(
        query('utxo', '--address', encodeBech32('addr_test', bytes(`60${hash}`))),
      )[0];
      initialRef = ref;
      funds =
        BigInt(out.value.lovelace) -
        BigInt(count) * collateral -
        BigInt(count - 1) * share -
        1000000n;
    }
    initialOutputs.push([bytes(address), funds], [bytes(address), collateral]);
    wallets.push({
      funds: { address, amount: funds },
      collateral: { address, amount: collateral },
      change: address,
    });
  }
  const initialBody = new Map([
    [0n, set([reference(initialRef)])],
    [1n, initialOutputs],
    [2n, 1000000n],
  ]);
  const initialId = digest(encode(initialBody));
  await submit(hex(encode([initialBody, new Map(), true, null])), [1], initialId);
  wallets.forEach((w, i) => {
    w.funds.ref = `${initialId}#${2 * i}`;
    w.collateral.ref = `${initialId}#${2 * i + 1}`;
  });

  await until(async () => {
    try {
      const health = await fetch(`${kupo}/health`, {
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      });
      if (!health.ok) return false;
      const h = await independent.head();
      return h.params.gov_action_deposit === String(pp.govActionDeposit);
    } catch (error) {
      // Only a refused local connection is a normal startup race.
      if (error.cause?.code === 'ECONNREFUSED') return false;
      throw error;
    }
  });
  const clock = slot => start * 1000 + slot * slotMs;
  // Sleep until the boundary is near, then require a block observed on the
  // ledger. Local wall time is never treated as proof of a state transition.
  async function waitForSlot(target) {
    const ms = clock(target) - Date.now();
    if (ms > 500) await wait(ms - 100);
    return until(() => query('tip').slot >= target);
  }
  const params = {
    epoch_no: 0,
    gov_action_deposit: String(pp.govActionDeposit),
    gov_action_lifetime: pp.govActionLifetime,
    key_deposit: String(pp.stakeAddressDeposit),
    min_fee_a: pp.txFeePerByte,
    min_fee_b: pp.txFeeFixed,
    max_tx_size: pp.maxTxSize,
    coins_per_utxo_size: String(pp.utxoCostPerByte),
    price_mem: pp.executionUnitPrices.priceMemory,
    price_step: pp.executionUnitPrices.priceSteps,
    collateral_percent: pp.collateralPercentage,
    max_tx_ex_mem: pp.maxTxExecutionUnits.memory,
    max_tx_ex_steps: pp.maxTxExecutionUnits.steps,
    cost_models: { PlutusV3: pp.costModels.PlutusV3 },
  };
  const metadata = buildInfoActionMetadata({
    authors: [],
    body: {
      title: 'Local CoSponsor rehearsal',
      abstract: 'An Info Action for the disposable Conway ledger.',
      motivation: 'Exercise registration, funding and return of the governance deposit.',
      rationale: 'Use generated test funds and verify each payout on the local node.',
      references: [
        {
          '@type': 'Other',
          label: 'Local draft',
          uri: 'https://example.invalid/t/local-rehearsal/',
        },
      ],
    },
  });
  // CIDv1 with the raw codec and SHA-256, encoded in lower-case base32.
  // Keep the content local. No publishing or pinning service is involved.
  const contentHash = createHash('sha256').update(metadata.body).digest();
  const words = bech32.toWords(Uint8Array.from([1, 0x55, 0x12, 32, ...contentHash]));
  const cid = `b${words.map(n => 'abcdefghijklmnopqrstuvwxyz234567'[n]).join('')}`;
  record.metadata = metadata.body;
  assert.equal(digest(utf8(metadata.body)), metadata.hash);
  function open(epochs) {
    const t = query('tip');
    const window = Math.min(
      t.slot + (rapid ? epochSlots : 410),
      (t.epoch + 1) * genesis.epochLength,
    );
    const cutoffSlot = epochs ? (t.epoch + epochs) * genesis.epochLength : window;
    const s = {
      version: '0.2.0',
      network: 'local',
      magic: 42,
      action: 'InfoAction',
      draft: 'local-rehearsal',
      seed: wallets[0].funds.ref,
      epoch: t.epoch,
      lifetime: params.gov_action_lifetime,
      cutoffSlot,
      cutoffMs: clock(cutoffSlot),
      earliestReturnMs: clock((t.epoch + params.gov_action_lifetime + 2) * genesis.epochLength),
      target: params.gov_action_deposit,
      minimum: String(minimumPledge(params.gov_action_deposit)),
      reserve: String(RESERVE),
      anchorUrl: `ipfs://${cid}`,
      anchorHash: metadata.hash,
      nonce: newNonce(),
    };
    const c = local(s);
    const evidence = {
      templateHash: c.templateHash,
      campaign: c.id,
      returnAccount: c.reward,
      snapshot: s,
      procedureHex: c.procedureHex,
      transactions: [],
    };
    record.campaigns.push(evidence);
    return { c, evidence, events: [] };
  }
  async function send(pool, action, i = 0, rewards = 0n) {
    const slot = query('tip').slot;
    const w = wallets[i];
    let context = {
      params: { ...params, epoch_no: Math.floor(slot / genesis.epochLength) },
      slot,
      current: pool.current,
      registered: !!pool.current,
      rewards,
    };
    const recovering = ['refund', 'claim', 'collect-return'].includes(action.kind);
    if (recovering) {
      await independent.verify(w);
      assert.deepEqual(await independent.walletInputs(w.funds.ref, w.collateral.ref, w.change), w);
      context = await independent.inspect(pool.c, pool.receipts[i]);
      assert.deepEqual(context.current, pool.current);
      const direct = await independent.inspect(pool.c);
      assert.deepEqual(direct.current, pool.current);
      assert.equal(context.rewards, rewards);
    }
    let independentTx;
    if (recovering && (!action.keys || action.keys.length === 1)) {
      const ref = pool.current.ref.split('#')[0];
      write('receipt.json', bundle(pool.c, pool.receipts[i]));
      write('campaign.json', bundle(pool.c));
      write('wallet.json', JSON.parse(json(w)));
      // Wallet 1 refunds and claims as RECOVERY.md says to without Kupo or a receipt.
      const exported =
        i === 0 && action.keys
          ? ['campaign.json', '--address', encodeBech32('addr_test', bytes(w.change))]
          : ['receipt.json'];
      const review = JSON.parse(
        run(
          process.execPath,
          process.argv[1],
          ...profile,
          '--local-recovery',
          'recover',
          '--kupo',
          kupo,
          '--ogmios',
          ogmios,
          '--socket',
          env.CARDANO_NODE_SOCKET_PATH,
          '--wallet',
          'wallet.json',
          '--bundle',
          ...exported,
          '--out',
          `${ref}.tx`,
        ),
      );
      assert.equal(review.operation, action.kind);
      context.slot = review.slot;
      independentTx = read(`${ref}.tx`).cborHex;
    }
    const tx = buildAt(pool.c, context, w, action, clock(context.slot), undefined, validity);
    if (independentTx) assert.equal(independentTx, tx.unsigned);
    const measured = await independent.evaluate(tx).catch(cause => {
      throw new Error(
        `Evaluation failed for ${action.kind} with local wallet ${i + 1} in campaign ${pool.c.id} at slot ${context.slot}.`,
        { cause },
      );
    });
    if (action.kind === 'pledge')
      pool.receipts[i] = {
        campaignId: pool.c.id,
        address: w.change,
        txId: tx.txId,
        amount: String(action.credit.amount),
      };
    const racing =
      action.kind === 'submit' || (action.kind === 'pledge' && i === 7) || action.kind === 'claim'
        ? buildAt(
            pool.c,
            context,
            wallets[6],
            action.kind === 'pledge'
              ? {
                  kind: 'pledge',
                  credit: { address: wallets[6].change, amount: action.credit.amount },
                }
              : action,
            clock(context.slot),
            undefined,
            validity,
          )
        : null;
    if (action.kind === 'claim' && pool.current.state.credits.length === 8) {
      const batch = buildAt(
        pool.c,
        context,
        w,
        { kind: 'claim', keys: wallets.map(x => keyOf(x.change)) },
        clock(context.slot),
        undefined,
        validity,
      );
      pool.evidence.batch = await independent.evaluate(batch);
      const invalid = CBOR.fromCBORHex(batch.unsigned);
      invalid[0].get(1n)[1][0] = bytes(wallets[1].change);
      const redirected = hex(encode(invalid));
      assert.throws(
        () => submit(redirected, [i + 1], digest(Transaction.extractBodyBytes(bytes(redirected)))),
        /ValidationTagMismatch|ScriptFailure|ValidationFailed/,
      );
      pool.evidence.redirectedBatchRejected = true;
    }
    if (action.kind === 'submit') {
      const changed = tx.unsigned.replace(pool.c.s.anchorHash, 'ab'.repeat(32));
      assert.notEqual(changed, tx.unsigned);
      assert.throws(
        () => submit(changed, [i + 1], digest(Transaction.extractBodyBytes(bytes(changed)))),
        /ValidationTagMismatch|ValidationTagMismatchDescription|ScriptFailure|ValidationFailed/,
      );
      console.log('Altered anchor rejected');
      pool.evidence.alteredAnchorRejected = true;
    }
    const out = await submit(independentTx ?? tx.unsigned, [i + 1], tx.txId);
    if (!rapid) console.log(action.kind, tx.txId, 'fee', String(tx.fee));
    const signed = read('signed.json').cborHex;
    const observed = event(pool.c, tx.txId, signed);
    assert.deepEqual(observed.state, tx.next);
    pool.events.push(observed);
    pool.evidence.transactions.push({
      kind: action.kind,
      hash: tx.txId,
      fee: Number(tx.fee),
      signedBytes: signed.length / 2,
      measured,
      standalone: !!independentTx,
      principal: Number(tx.contribution),
      creditedAddress: action.kind === 'pledge' ? action.credit.address : undefined,
      paid: tx.payouts.map(x => Number(x.amount)),
      payoutAddresses: tx.payouts.map(x => x.address),
      directNodeCheck: recovering,
      rewards: Number(rewards),
    });
    assert.equal(BigInt(out.value.lovelace), locked(pool.c.s, tx.next));
    assert.equal(out.value[pool.c.id][''], 1);
    pool.current = { ref: `${tx.txId}#0`, state: readDatum(bytes(out.inlineDatumRaw), pool.c.s) };
    assert.deepEqual(pool.current.state, tx.next);
    w.funds = { ...w.funds, ref: `${tx.txId}#${1 + tx.payouts.length}`, amount: tx.changeAmount };
    for (const [index, payout] of tx.payouts.entries()) {
      const ref = `${tx.txId}#${index + 1}`;
      const paid = query('utxo', '--tx-in', ref)[ref];
      assert.equal(paid.address, encodeBech32('addr_test', bytes(payout.address)));
      assert.equal(BigInt(paid.value.lovelace), payout.amount + payout.topUp);
    }
    if (racing) {
      assert.throws(
        () => submit(racing.unsigned, [7], racing.txId),
        /BadInputsUTxO|BadInputs|UnknownTxIns|unknown inputs/,
      );
      pool.evidence.transactions.at(-1).staleCompetitorRejected = true;
    }
    return tx;
  }
  async function fund(amounts) {
    const tip = query('tip');
    // Do not open the next campaign in the last few slots of an epoch.
    const minimumWindow =
      amounts.length === 8 ? Math.ceil(epochSlots * 0.8) : Math.ceil(epochSlots * 0.4);
    if ((tip.epoch + 1) * epochSlots - tip.slot < minimumWindow)
      await waitForSlot((tip.epoch + 1) * epochSlots);
    const pool = { ...open(), receipts: [] };
    await send(pool, { kind: 'create' });
    assert.equal(query('stake-address-info', '--address', pool.c.reward).length, 1);
    for (const [i, n] of amounts.entries())
      await send(
        pool,
        { kind: 'pledge', credit: { address: wallets[i].change, amount: n * 1000000n } },
        i,
      );
    return pool;
  }
  if (hundred) {
    await rehearse({
      wallets,
      open,
      relay,
      query,
      until,
      waitForSlot,
      clock,
      params,
      validity,
      independent,
      record,
      epochSlots,
      async inclusion(pool) {
        const rows = await until(async () => {
          const res = await fetch(`${kupo}/matches/${pool.c.id}.*`);
          const found = await res.json();
          return found.length === pool.events.length && found;
        });
        return new Map(rows.map(x => [x.transaction_id, x.created_at.slot_no]));
      },
      // The standalone tool builds from the receipt alone. The same inputs must
      // give the same bytes here.
      async recover(pool, kind, i) {
        await until(async () => {
          const rows = await (await fetch(`${kupo}/matches/${pool.c.id}.*`)).json();
          return rows.length === pool.events.length;
        });
        const w = wallets[i];
        for (const [name, data] of Object.entries(recoveryFiles(pool, i, w))) write(name, data);
        const out = `${kind}-${pool.c.id}.tx`;
        const review = JSON.parse(
          run(
            process.execPath,
            process.argv[1],
            ...profile,
            '--local-recovery',
            'recover',
            '--kupo',
            kupo,
            '--ogmios',
            ogmios,
            '--socket',
            env.CARDANO_NODE_SOCKET_PATH,
            '--wallet',
            'wallet.json',
            '--bundle',
            'receipt.json',
            '--out',
            out,
          ),
        );
        assert.equal(review.operation, kind);
        const context = { ...(await independent.inspect(pool.c)), slot: review.slot };
        const action = { kind, keys: [keyOf(w.change)] };
        const at = clock(review.slot);
        const tx = buildAt(pool.c, context, w, action, at, undefined, validity);
        assert.equal(read(out).cborHex, tx.unsigned);
        return tx;
      },
    });
    save('local-100', 'local-100');
    break ledger;
  }
  const round = await fund([350n, 250n, 200n, 90n, 45n, 30n, 24n, 11n]);
  const proposed = await send(round, { kind: 'submit' });
  const gov = query('gov-state');
  write('gov.json', gov);
  const confirmed = gov.proposals.find(p => p.actionId.txId === proposed.txId);
  round.evidence.confirmed = confirmed.proposalProcedure;
  assert.equal(confirmed.actionId.govActionIx, 0);
  assert.deepEqual(confirmed.proposalProcedure, {
    anchor: { url: round.c.s.anchorUrl, dataHash: round.c.s.anchorHash },
    deposit: Number(round.c.s.target),
    govAction: { tag: 'InfoAction' },
    returnAddr: { network: 'Testnet', credential: { scriptHash: round.c.id } },
  });
  console.log('Info Action confirmed with eight pledges.', `${proposed.txId}#0`);
  const timeout = await fund([350n, 650n]);
  await assert.rejects(
    independent.inspect(timeout.c, { ...timeout.receipts[0], amount: '1' }),
    /unrelated or invalid/,
  );
  await assert.rejects(independent.inspect(timeout.c, round.receipts[0]), /unrelated or invalid/);
  const short = await fund([130n, 125n]);
  await waitForSlot(timeout.c.s.cutoffSlot);
  for (const i of [0, 1])
    await send(timeout, { kind: 'refund', keys: [keyOf(wallets[i].change)] }, i);
  assert.equal(timeout.current.state.stage, 'Closed');
  await waitForSlot(short.c.s.cutoffSlot);
  for (const i of [1, 0])
    await send(short, { kind: 'refund', keys: [keyOf(wallets[i].change)] }, i);
  assert.equal(short.current.state.stage, 'Closed');
  console.log('Four individual refunds confirmed across the two unsubmitted campaigns.');
  const releaseSlot = (round.c.s.epoch + round.c.s.lifetime + 2) * epochSlots;
  console.log('Waiting for the local ledger return at slot', releaseSlot);
  await waitForSlot(releaseSlot);
  const returned = await until(() => {
    const balance = query('stake-address-info', '--address', round.c.reward)[0]
      .rewardAccountBalance;
    return balance && clock(query('tip').slot) >= round.c.s.earliestReturnMs ? BigInt(balance) : 0n;
  }, 320);
  assert.equal(returned, BigInt(round.c.s.target));
  await send(round, { kind: 'collect-return' }, 1, returned);
  console.log('Deposit credited and collected. Checking individual and batched claims.');
  for (const group of [[7], [0], [2, 5], [1, 3, 4, 6]])
    await send(round, { kind: 'claim', keys: group.map(i => keyOf(wallets[i].change)) }, group[0]);
  assert.equal(round.current.state.stage, 'Closed');
  for (const pool of [round, timeout, short]) {
    // Capture the inclusion slot from the block that created each state.
    // The node tip may have advanced past a cutoff by the time we read it.
    const txs = pool.evidence.transactions;
    const history = await until(async () => {
      const response = await fetch(`${kupo}/matches/${pool.c.id}.*?order=oldest_first`, {
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      });
      assert(response.ok, 'Cannot read local campaign history.');
      const rows = await response.json();
      return rows.some(row => row.transaction_id === txs.at(-1).hash) && rows;
    });
    assert.equal(history.length, txs.length);
    for (const [i, row] of history.entries()) {
      assert.equal(row.transaction_id, txs[i].hash);
      assert.equal(row.output_index, 0);
      assert.equal(row.address, pool.c.address);
      assert.equal(row.spent_at?.transaction_id, txs[i + 1]?.hash);
      txs[i].slot = row.created_at.slot_no;
    }
    const events = historyView(reconcile(pool.c, pool.events, pool.current.ref));
    const sum = field =>
      events.flatMap(e => e[field]).reduce((acc, r) => acc + Number(r.amount), 0);
    assert.equal(sum('credited'), pool === short ? 255000000 : pp.govActionDeposit);
    assert.equal(sum('paid'), sum('credited'));
    pool.evidence.settlement = {
      credited: sum('credited'),
      paid: sum('paid'),
      retainedReserve: Number(locked(pool.c.s, pool.current.state)),
      returnedToScript: events.reduce((a, e) => a + Number(e.withdrawn), 0),
      payoutTopUps: events.reduce((a, e) => a + Number(e.payoutTopUp), 0),
      separatelyPaidFees: events.reduce((a, e) => a + Number(e.fee), 0),
      stage: pool.current.state.stage,
    };
  }
  checkLedger(record, round.c.templateHash, pp.maxTxSize);
  save('local', 'local-run');
  const totals = record.campaigns.map(c => c.settlement);
  const sum = field => totals.reduce((n, row) => n + row[field], 0);
  console.log('Three local campaigns reconciled.');
  console.log(
    'Repaid',
    sum('paid') / 1e6,
    'test ADA. Fees paid separately',
    sum('separatelyPaidFees') / 1e6,
    'test ADA.',
  );
} catch (error) {
  if (!cancelled.signal.aborted) throw error;
  console.error('Local ledger test interrupted.');
} finally {
  const running = children.filter(x => x.pid && x.exitCode === null && x.signalCode === null);
  const closed = Promise.all(running.map(child => once(child, 'close')));
  stop();
  const fallback = setTimeout(() => {
    for (const child of running) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }, 10000);
  fallback.unref();
  await closed;
  clearTimeout(fallback);
  process.off('exit', stop);
  // Only the fresh mkdtemp directory owned by this invocation contains the
  // disposable keys. Leave evidence outside it, without any signing material.
  process.off('SIGINT', cancel);
  process.off('SIGTERM', cancel);
  process.off('exit', cleanup);
  cleanup();
}
