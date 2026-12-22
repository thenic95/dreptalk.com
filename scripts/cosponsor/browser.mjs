// Browser-only QA. Isolated local Worker, synthetic Koios, no published
// addresses, wallet secrets, IPFS writes or chain submission.
import { attachWallet, expectSignedBy } from 'cip30-test-wallet/playwright';
import { chromium } from '@playwright/test';
import { CBOR, Transaction } from '@evolution-sdk/evolution';
import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  mkdtempSync,
  openSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  digest,
  datum,
  amount,
  epochStart,
  locked,
  preprodMs,
} from '../../src/lib/cosponsor/campaign.ts';
import { buildInfoActionMetadata } from '../../src/lib/governance/infoActionMetadata.ts';
import { freeze, event, json, restore } from '../../src/lib/cosponsor/chain.ts';
import { build } from '../../src/lib/cosponsor/builder.ts';
import { metadata, params, url, addr, wallet } from '../../src/lib/cosponsor/__tests__/example.ts';
import { hexToBytes as bytes, bytesToHex as hex } from '../../src/lib/crypto/hex.ts';

const dir = mkdtempSync(join(tmpdir(), 'cosponsor-browser-'));
console.log('Local browser test', dir);
const screenshots = 'cosponsor/artifacts/screenshots';
mkdirSync(screenshots, { recursive: true });
const config = JSON.parse(readFileSync('dist/server/wrangler.json', 'utf8'));
cpSync('dist/server', join(dir, 'server'), { recursive: true });
cpSync('dist/client', join(dir, 'client'), { recursive: true });
const bind = server =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
const reserve = createServer();
const port = await bind(reserve);
reserve.close();
const slot = 86400 + Math.floor((Date.now() - preprodMs(86400)) / 1000);
const epoch = 4 + Math.floor((slot - 86400) / 432000);
const p = { ...params, epoch_no: epoch };
const fields = JSON.parse(metadata).body;
const published = buildInfoActionMetadata({ body: fields, authors: [] });
let c;
const history = [];
const coins = [];
let evaluated = '';
let rewards = 0n;
// The app and wallets keep today's clock. Supply earlier confirmed histories
// for two independent payout exercises, then let the actual browser and
// Worker build, sign, relay to the test ledger and reconcile each payment.
function olderRound(submitted) {
  const openingEpoch = epoch - p.gov_action_lifetime - 3;
  const prior = { ...p, epoch_no: openingEpoch };
  const at = epochStart(openingEpoch) + 60;
  const seed = `${(submitted ? '13' : '14').repeat(32)}#0`;
  const pool = freeze(prior, seed, 'test', url, published.body, at + 600);
  const transactions = [];
  let previous;
  const step = action => {
    const current = previous && { ref: `${previous.txId}#0`, state: previous.next };
    const payer = {
      ...wallet,
      funds: {
        ...wallet.funds,
        address: previous ? hex(previous.body.get(1n)[1][0]) : addr(1),
        ref: previous ? `${previous.txId}#1` : seed,
        amount: previous?.changeAmount ?? wallet.funds.amount,
      },
      change: addr(transactions.length === 1 ? 2 : 1),
    };
    const tx = build(
      pool,
      { params: prior, current, slot: at, rewards: 0n, registered: !!current },
      payer,
      action,
    );
    transactions.push({ hash: tx.txId, cbor: tx.unsigned });
    previous = tx;
  };
  step({ kind: 'create' });
  step({ kind: 'pledge', credit: { address: addr(1), amount: amount('130.000001') } });
  step({ kind: 'pledge', credit: { address: addr(2), amount: amount('869.999999') } });
  if (submitted) step({ kind: 'submit' });
  return { pool, transactions };
}
const claimRound = olderRound(true);
const refundRound = olderRound(false);
const provider = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname.split('/').at(-1);
  let text = '';
  for await (const part of req) text += part;
  const args = text ? JSON.parse(text) : {};
  const last = history.at(-1);
  let result;
  switch (path) {
    case 'tip':
      result = [{ abs_slot: slot, epoch_no: epoch, hash: '55'.repeat(32), block_height: 123 }];
      break;
    case 'epoch_params':
      result = [p];
      break;
    case 'utxo_info':
      result = coins.filter(x => args._utxo_refs.includes(`${x.tx_hash}#${x.tx_index}`));
      break;
    case 'asset_utxos':
      result = !last
        ? []
        : [
            {
              address: c.address,
              tx_hash: last.hash,
              tx_index: 0,
              is_spent: false,
              value: String(locked(c.s, event(c, last.hash, last.cbor).state)),
            },
          ];
      break;
    case 'account_info':
      result = args._stake_addresses.map(stake_address => ({
        stake_address,
        status: 'registered',
        delegated_pool: null,
        delegated_drep: null,
        total_balance: String(rewards),
        rewards_available: String(rewards),
      }));
      break;
    case 'account_update_history':
    case 'drep_info':
    case 'proposal_list':
      result = [];
      break;
    case 'asset_txs':
      result = history.map(t => ({ tx_hash: t.hash }));
      break;
    case 'tx_cbor':
      result = history.map(t => ({ tx_hash: t.hash, cbor: t.cbor }));
      break;
    case 'ogmios': {
      assert.equal(args.method, 'evaluateTransaction');
      evaluated = args.params.transaction.cbor;
      const redeemers = CBOR.fromCBORHex(evaluated)[1].get(5n);
      // The script itself is checked in the Aiken and native ledger suites.
      result = {
        result: [...redeemers.keys()].map(([purpose, index]) => {
          assert([0n, 1n, 3n].includes(purpose));
          return {
            validator: {
              purpose: purpose === 1n ? 'mint' : purpose === 3n ? 'withdraw' : 'spend',
              index: Number(index),
            },
            budget:
              purpose === 3n
                ? { memory: 100000, cpu: 50000000 }
                : { memory: 280000, cpu: 100000000 },
          };
        }),
      };
      break;
    }
    default:
      res.writeHead(404);
      res.end();
      return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(result));
});
const chainPort = await bind(provider);
const worker = {
  name: 'cosponsor-browser',
  main: config.main,
  compatibility_date: config.compatibility_date,
  compatibility_flags: config.compatibility_flags,
  no_bundle: true,
  rules: config.rules,
  assets: config.assets,
  durable_objects: config.durable_objects,
  migrations: config.migrations,
  kv_namespaces: [{ binding: 'SESSIONS', id: 'local' }],
  d1_databases: [
    {
      binding: 'DB',
      database_name: 'cosponsor-browser-local',
      database_id: '00000000-0000-0000-0000-000000000042',
    },
  ],
  vars: {
    CARDANO_NETWORK: 'preprod',
    COSPONSOR_PILOT: 'rehearsal',
    KOIOS_BASE_URL: `http://127.0.0.1:${chainPort}/api/v1`,
  },
};
const cfg = join(dir, 'server/wrangler.json');
writeFileSync(cfg, json(worker));
const quote = s => `'${s.replaceAll("'", "''")}'`;
const sql = readdirSync('migrations')
  .filter(x => x.endsWith('.sql'))
  .sort()
  .map(x => readFileSync(join('migrations', x), 'utf8'))
  .join('\n');
writeFileSync(
  join(dir, 'db.sql'),
  `${sql}
CREATE TRIGGER test_draft AFTER INSERT ON users BEGIN
  INSERT INTO topics(id,category_slug,author_id,title,slug,last_post_at,created_at)
  VALUES ('draft','proposal-drafts',NEW.id,'Draft','test',unixepoch(),unixepoch());
END;
INSERT INTO gov_action_metadata(hash,cid,body,created_at) VALUES
  (${[published.hash, url.slice(7), published.body].map(quote).join(',')},unixepoch());
INSERT INTO cosponsor_metadata(anchor_hash,metadata) VALUES
  (${[published.hash, published.body].map(quote).join(',')});
INSERT INTO cosponsor_campaigns(id,draft_slug,anchor_hash,snapshot,created_at) VALUES
  ${[claimRound, refundRound].map(({ pool }) => `(${[pool.id, 'test', published.hash, json(pool.s)].map(quote).join(',')},unixepoch()*1000)`).join(',')};
`,
);
const wrangler = resolve('node_modules/.bin/wrangler');
const env = { HOME: dir, PATH: process.env.PATH, WRANGLER_SEND_METRICS: 'false' };
const flags = ['--config', cfg, '--local', '--persist-to', join(dir, 'state')];
const origin = `http://127.0.0.1:${port}`;
const log = openSync(join(dir, 'server.log'), 'w');
let browser, server;
try {
  execFileSync(wrangler, ['d1', 'execute', 'DB', ...flags, '--file', join(dir, 'db.sql')], {
    cwd: dir,
    env,
    stdio: ['ignore', log, log],
    timeout: 60000,
  });
  server = spawn(
    wrangler,
    ['dev', ...flags, '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0'],
    { cwd: dir, env, stdio: ['ignore', log, log] },
  );

  for (let n = 0; ; n++) {
    const response = await fetch(`${origin}/login/`).catch(() => null);
    if (response?.ok) break;
    assert(n < 100 && server.exitCode === null, `Worker startup failed ${response?.status}`);
    await delay(300);
  }
  browser = await chromium.launch();
  const out = [];
  const ledger = { checks: true, currentSlot: slot, protocolParams: { costModels: p.cost_models } };
  const addInputs = async handle => {
    coins.length = 0;
    for (const u of await handle.utxos())
      coins.push({
        tx_hash: u.txId,
        tx_index: u.index,
        address: handle.addresses.payment,
        value: String(u.lovelace),
        asset_list: [],
        reference_script: null,
        datum_hash: null,
        is_spent: false,
      });
  };
  const author = await browser.newPage({ baseURL: origin });
  author.setDefaultTimeout(15000);
  author.on('pageerror', err => console.error('Page error', err.message));
  await author.route('**/*', r =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  );
  // Separate test wallets have separate in-memory ledgers. Give the
  // opening ledger the contributors' public inputs and feed it the signed
  // pledges. It will later check the return credential on submission.
  const actors = [
    ['eternl', 1180, '130.000001'],
    ['lace', 390, '869.999999'],
  ];
  function account(name, width) {
    return {
      name,
      accountIndex: width,
      networkId: 0,
      ledger,
      // Synthetic outpoints depend on name and position. Leave positions
      // zero and one free on Eternl for the opening wallet.
      utxos: [
        { lovelace: 1200000n },
        { lovelace: 1200000n },
        { lovelace: 1100000000n },
        { lovelace: 10000000n },
      ],
    };
  }
  const foreignUtxos = [];
  for (const [name, width] of actors) {
    const fixture = await browser.newPage();
    const w = await attachWallet(fixture, { ...account(name, width), install: false });
    foreignUtxos.push(...(await w.utxos()).slice(2));
    await fixture.close();
  }
  const opener = await attachWallet(author, {
    name: 'eternl',
    accountIndex: 77,
    networkId: 0,
    utxos: [{ lovelace: 150000000n }, { lovelace: 10000000n }],
    ledger,
    foreignUtxos,
  });
  await addInputs(opener);
  c = freeze(
    p,
    `${coins[0].tx_hash}#${coins[0].tx_index}`,
    'test',
    url,
    published.body,
    epochStart(epoch + 1),
    '07'.repeat(16),
  );
  const route = `${origin}/cosponsor/${c.id}/`;
  // New campaigns carry a random nonce. Fix it so the expected ID is known.
  await author.addInitScript(() => {
    const random = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = a =>
      a instanceof Uint8Array && a.length === 16 ? a.fill(7) : random(a);
  });
  try {
    await author.route('**/api/gov-action/metadata', async r => {
      const submitted = r.request().postDataJSON();
      const { references, ...content } = fields;
      assert.deepEqual(submitted, {
        ...content,
        references: references.map(({ label, uri }) => ({ label, uri })),
      });
      await r.fulfill({ json: { anchorHash: published.hash, anchorUrl: url } });
    });
    const hydrated = () =>
      author.waitForFunction(() =>
        [...document.querySelectorAll('astro-island')].every(i => !i.hasAttribute('ssr')),
      );
    await author.goto('/login/?role=delegator');
    await hydrated();
    await author.getByRole('button', { name: 'Sign in with wallet' }).click();
    await author.waitForURL('**/home/', { waitUntil: 'commit' });
    await author.goto('/ga/new/');
    await hydrated();
    await author.getByRole('radio', { name: /Info action/ }).check();
    for (const field of ['title', 'abstract', 'motivation', 'rationale'])
      await author.getByLabel(field, { exact: false }).first().fill(fields[field]);
    await author.getByLabel('Link a Proposal Draft').selectOption('test');
    await author.getByLabel(/Sign as author/).uncheck();
    await author.getByLabel(/Fund the deposit with CoSponsor/).check();
    await author
      .getByLabel(/Funding and submission cutoff/)
      .fill(new Date(c.s.cutoffMs).toISOString().slice(0, 16));
    await author.getByRole('button', { name: 'Publish metadata and review' }).click();
    await author.getByText('Permanent reserve').waitFor();
    await author.getByRole('region', { name: 'Transaction preview' }).getByRole('checkbox').check();
    // The test wallet journal resets on navigation. Its checked ledger
    // survives and must show change from the exact evaluated body.
    await author.getByRole('button', { name: 'Sign with wallet' }).click();
    await author.waitForURL(route);
    const hash = digest(Transaction.extractBodyBytes(bytes(evaluated)));
    assert(
      (await opener.utxos()).some(u => u.txId === hash && u.index === 1),
      'Opening did not reach the wallet ledger',
    );
    history.push({ hash, cbor: evaluated });
    assert.equal(event(c, hash, evaluated).state.credits.length, 0);
    await author.getByRole('button', { name: 'Refresh from chain' }).click();
    await author.getByText('Make a pledge').waitFor();
    console.log('Opened an owned draft', hash);
  } catch (error) {
    console.error(author.url(), (await author.locator('body').innerText()).slice(-1800));
    throw error;
  }
  const opening = history[0].hash;
  const primaryId = c.id;
  const steps = [
    ...actors.map(([name, width, pledge]) => [name, width, 'pledge', pledge]),
    ['eternl', 910, 'submit'],
    ['lace', 390, 'collect-return', null, claimRound],
    ['eternl', 1180, 'claim'],
    ['lace', 390, 'claim'],
    ['lace', 390, 'refund', null, refundRound],
    ['eternl', 1180, 'refund'],
  ];
  for (const [name, width, operation, pledge, round] of steps) {
    if (round) {
      c = round.pool;
      history.splice(0, history.length, ...round.transactions);
      rewards = operation === 'collect-return' ? BigInt(c.s.target) : 0n;
    }
    const submitting = operation === 'submit';
    const button = `Review ${submitting ? 'submission' : operation === 'collect-return' ? 'collection' : operation}`;
    const page = submitting ? author : await browser.newPage({ viewport: { width, height: 880 } });
    if (submitting) await page.setViewportSize({ width, height: 880 });
    page.setDefaultTimeout(20000);
    page.on('pageerror', err => console.error('Page error', err.message));
    await page.route('**/*', route => {
      const dest = new URL(route.request().url());
      return dest.origin === origin ? route.continue() : route.abort();
    });
    const last = history.at(-1);
    const { state } = event(c, last.hash, last.cbor);
    const handle = !submitting
      ? await attachWallet(page, {
          ...account(name, width),
          foreignUtxos: [
            {
              txId: last.hash,
              index: 0,
              addressHex: `70${c.id}`,
              lovelace: locked(c.s, state),
              assets: { [c.id]: 1n },
              inlineDatum: hex(datum(state)),
            },
          ],
        })
      : opener;
    await addInputs(handle);
    try {
      await page.goto(`${origin}/cosponsor/${c.id}/`);
      await page.getByLabel('Preprod wallet').selectOption(name);
      if (pledge) await page.getByLabel('Pledge in test ADA').fill(pledge);
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        `Horizontal overflow at ${width}`,
      );
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.screenshot({
        path: join(screenshots, `${operation}-${name}.png`),
        fullPage: true,
      });
      await page.getByRole('button', { name: button }).first().click();
      await page.getByRole('checkbox').check();
      const preview = page.getByRole('region', { name: 'Transaction preview' });
      await preview.screenshot({ path: join(screenshots, `${operation}-${name}-review.png`) });
      // Every value of a list belongs to the value column.
      const columns = await page.$$eval('.cs dl', lists =>
        lists.map(dl => new Set([...dl.querySelectorAll('dd')].map(x => x.offsetLeft)).size),
      );
      assert(
        columns.length && columns.every(n => n === 1),
        `Misplaced value at ${width}: ${columns}`,
      );
      await page.getByRole('button', { name: 'Sign with wallet' }).click();
      await page
        .getByText(/Pending transaction/)
        .first()
        .or(page.getByRole('alert'))
        .first()
        .waitFor();
      assert.deepEqual(
        await page.getByRole('alert').allTextContents(),
        [],
        `${operation} alert. Wallet reported ${json((await handle.calls('submitTx')).at(-1)?.error)}`,
      );
      let raw;
      for (let n = 0; n < 40 && !raw; n++) {
        raw = await handle.lastSubmittedTx();
        if (!raw) await delay(100);
      }
      assert(
        raw,
        `Wallet did not relay the transaction. ${json((await handle.calls('submitTx')).at(-1)?.error)}`,
      );
      expectSignedBy(raw, handle, { roles: ['payment'] });
      const hash = digest(Transaction.extractBodyBytes(bytes(raw)));
      assert.equal(hash, digest(Transaction.extractBodyBytes(bytes(evaluated))));
      if (pledge) {
        const accepted = await author.evaluate(
          async tx => (await window.cardano.eternl.enable()).submitTx(tx),
          raw,
        );
        assert.equal(accepted, hash);
      }
      await page.reload();
      await page
        .getByText(/Pending transaction/)
        .first()
        .waitFor();
      assert.equal(await page.getByText(button).count(), 0);
      history.push({ hash, cbor: raw });
      await page.getByRole('button', { name: 'Refresh from chain' }).click();
      if (operation === 'collect-return' || operation === 'claim' || operation === 'refund') {
        const observed = event(c, hash, raw);
        if (operation === 'collect-return') {
          assert.equal(observed.withdrawn, rewards);
          rewards = 0n;
          await page.getByText('Claimable', { exact: true }).waitFor();
          assert.equal(await page.getByText('Review claim').count(), 2);
        } else {
          assert.equal(observed.state.credits.length, state.credits.length - 1);
          const payee = state.credits[0];
          assert.equal(hex(observed.outs[1][0]), payee.address);
          assert.equal(observed.outs[1][1], payee.amount);
          await page
            .getByText(/· Paid/)
            .first()
            .waitFor();
          if (!observed.state.credits.length)
            await page.getByText('Closed', { exact: true }).waitFor();
          assert.equal(await page.getByText(button).count(), state.credits.length - 1);
        }
        out.push({
          walletDouble: name,
          width,
          hash,
          operation,
          fixtureCampaign: c.id,
          stage: observed.state.stage,
        });
        continue;
      }
      if (submitting) {
        await page.getByText(`${hash}#0`).waitFor();
        await page.getByText('Awaiting ledger return', { exact: true }).waitFor();
        assert.equal(await page.getByText('Review claim').count(), 0);
        assert.equal(await page.getByText(button).count(), 0);
        assert.equal(event(c, hash, raw).state.stage, 'Submitted');
        out.push({ walletDouble: name, width, hash, operation: 'submit' });
        continue;
      }
      const links = page.getByText('Download receipt and recovery bundle');
      await links.nth(out.length).waitFor();
      const href = await links.nth(out.length).getAttribute('href');
      const exported = restore(JSON.parse(decodeURIComponent(href.split(',')[1])));
      assert.equal(exported.receipt.txId, hash);
      assert.equal(exported.receipt.amount, String(amount(pledge)));
      out.push({
        walletDouble: name,
        width,
        hash,
        operation: 'pledge',
        amount: exported.receipt.amount,
      });
    } catch (error) {
      console.error((await page.locator('body').innerText()).slice(-1200));
      throw error;
    } finally {
      await page.close();
    }
  }
  mkdirSync('cosponsor/artifacts', { recursive: true });
  writeFileSync(
    'cosponsor/artifacts/browser.json',
    `${json({ scope: 'Isolated browser and CIP-30 wallet doubles with local ledger checks, fixture Koios and metadata publication', chromium: browser.version(), templateHash: c.templateHash, campaign: primaryId, opening, transactions: out })}\n`,
  );
  console.log(json(out));
} catch (error) {
  console.error(readFileSync(join(dir, 'server.log'), 'utf8').slice(-1600));
  throw error;
} finally {
  await browser?.close();
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const stopped = once(server, 'close');
    server.kill('SIGTERM');
    const fallback = setTimeout(() => server.kill('SIGKILL'), 10000);
    fallback.unref();
    await stopped;
    clearTimeout(fallback);
  }
  provider.closeAllConnections();
  provider.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
