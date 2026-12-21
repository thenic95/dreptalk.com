// Workstream F browser proofs. Derived from browser.mjs: same built Worker,
// local D1, loopback fixture Koios and CIP-30 wallet doubles. No public
// network. Writes screenshots to ../shots and a JSON record to ../proofs.
import { attachWallet } from 'cip30-test-wallet/playwright';
import { chromium } from '@playwright/test';
import { CBOR } from '@evolution-sdk/evolution';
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
import { datum, amount, epochStart, locked, preprodMs } from '../../src/lib/cosponsor/campaign.ts';
import { buildInfoActionMetadata } from '../../src/lib/governance/infoActionMetadata.ts';
import { freeze, event, json, restore } from '../../src/lib/cosponsor/chain.ts';
import { build } from '../../src/lib/cosponsor/builder.ts';
import { metadata, params, url, addr, wallet } from '../../src/lib/cosponsor/__tests__/example.ts';
import { bytesToHex as hex } from '../../src/lib/crypto/hex.ts';

const W = resolve('..');
const shots = join(W, 'shots');
mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'cosponsor-audit-f-'));
const config = JSON.parse(readFileSync('dist/server/wrangler.json', 'utf8'));
cpSync('dist/server', join(dir, 'server'), { recursive: true });
cpSync('dist/client', join(dir, 'client'), { recursive: true });
const bind = server =>
  new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ok(server.address().port));
  });
const reserve = createServer();
const port = await bind(reserve);
reserve.close();
const slot = 86400 + Math.floor((Date.now() - preprodMs(86400)) / 1000);
const epoch = 4 + Math.floor((slot - 86400) / 432000);
const p = { ...params, epoch_no: epoch };
const fields = JSON.parse(metadata).body;
const published = buildInfoActionMetadata({ body: fields, authors: [] });
const record = { slot, epoch, checks: [] };
const note = (name, data) => {
  record.checks.push({ name, ...data });
  console.log(name, JSON.stringify(data));
};

// Campaigns opened in the current epoch, with confirmed pledges.
function round(seedByte, pledges, body = published.body) {
  const at = Math.max(epochStart(epoch) + 1, slot - 200);
  const seed = `${seedByte.repeat(32)}#0`;
  const pool = freeze(p, seed, 'test', url, body, epochStart(epoch + 1), seedByte.repeat(16));
  const transactions = [];
  let previous;
  const step = action => {
    const current = previous && { ref: `${previous.txId}#0`, state: previous.next };
    const payer = {
      ...wallet,
      funds: {
        ...wallet.funds,
        ref: previous ? `${previous.txId}#1` : seed,
        amount: previous?.changeAmount ?? wallet.funds.amount,
      },
    };
    const tx = build(
      pool,
      { params: p, current, slot: at, rewards: 0n, registered: !!current },
      payer,
      action,
    );
    transactions.push({ hash: tx.txId, cbor: tx.unsigned });
    previous = tx;
  };
  step({ kind: 'create' });
  for (const [i, n] of pledges)
    step({ kind: 'pledge', credit: { address: addr(i), amount: amount(n) } });
  return { pool, transactions };
}
const RLO = '\u202e';
const ZW = '\u200b\u200d\ufeff';
const hostileFields = {
  ...fields,
  title: `<img src=x onerror="window.__xss=1">${RLO}dlrow olleh`,
  abstract: `Return to addr_test1${ZW}qq${'x'.repeat(2400)}`,
  motivation: `</p></pre><script>window.__xss=2</script>${RLO}Motivation ends here`,
  rationale: `javascript:window.__xss=3 ${'long'.repeat(500)}`,
};
const hostileMeta = buildInfoActionMetadata({ body: hostileFields, authors: [] });
const campaigns = {
  short: round('15', [[1, '997']]),
  wide: round('16', [[1, '900']]),
  hostile: { pool: freeze(p, `${'17'.repeat(32)}#0`, 'test', url, hostileMeta.body, epochStart(epoch + 1), '17'.repeat(16)), transactions: [] },
};
const byId = new Map(Object.values(campaigns).map(x => [x.pool.id, x]));
const coins = [];
const provider = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const path = u.pathname.split('/').at(-1);
  let text = '';
  for await (const part of req) text += part;
  const args = text ? JSON.parse(text) : {};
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
    case 'asset_utxos': {
      const k = byId.get(args._asset_list[0][0]);
      const last = k?.transactions.at(-1);
      result = !last
        ? []
        : [
            {
              address: k.pool.address,
              tx_hash: last.hash,
              tx_index: 0,
              is_spent: false,
              value: String(locked(k.pool.s, event(k.pool, last.hash, last.cbor).state)),
            },
          ];
      break;
    }
    case 'account_info':
      result = args._stake_addresses.map(stake_address => ({
        stake_address,
        status: 'registered',
        rewards_available: '0',
      }));
      break;
    case 'asset_txs':
      result = (byId.get(u.searchParams.get('_asset_policy'))?.transactions ?? []).map(t => ({
        tx_hash: t.hash,
      }));
      break;
    case 'tx_cbor':
      result = [...byId.values()]
        .flatMap(x => x.transactions)
        .filter(t => args._tx_hashes.includes(t.hash))
        .map(t => ({ tx_hash: t.hash, cbor: t.cbor }));
      break;
    case 'ogmios': {
      const redeemers = CBOR.fromCBORHex(args.params.transaction.cbor)[1].get(5n);
      result = {
        result: [...redeemers.keys()].map(([purpose, index]) => ({
          validator: {
            purpose: purpose === 1n ? 'mint' : purpose === 3n ? 'withdraw' : 'spend',
            index: Number(index),
          },
          budget: { memory: 500000, cpu: 200000000 },
        })),
      };
      break;
    }
    case 'account_update_history':
    case 'drep_info':
    case 'proposal_list':
      result = [];
      break;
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
  name: 'cosponsor-audit-f',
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
      database_name: 'cosponsor-audit-f',
      database_id: '00000000-0000-0000-0000-000000000043',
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
const rows = [
  [campaigns.short.pool, published],
  [campaigns.wide.pool, published],
  [campaigns.hostile.pool, hostileMeta],
];
writeFileSync(
  join(dir, 'db.sql'),
  `${sql}
CREATE TRIGGER test_draft AFTER INSERT ON users BEGIN
  INSERT INTO topics(id,category_slug,author_id,title,slug,last_post_at,created_at)
  VALUES ('draft','proposal-drafts',NEW.id,'Draft','test',unixepoch(),unixepoch());
END;
INSERT INTO gov_action_metadata(hash,cid,body,created_at) VALUES
  (${[published.hash, url.slice(7), published.body].map(quote).join(',')},unixepoch());
INSERT INTO cosponsor_campaigns(id,draft_slug,anchor_hash,snapshot,metadata,created_at) VALUES
  ${rows.map(([pool, m]) => `(${[pool.id, 'test', m.hash, json(pool.s), m.body].map(quote).join(',')},unixepoch()*1000)`).join(',')};
`,
);
const wrangler = resolve('node_modules/.bin/wrangler');
const env = { HOME: dir, PATH: process.env.PATH, WRANGLER_SEND_METRICS: 'false' };
const flags = ['--config', cfg, '--local', '--persist-to', join(dir, 'state')];
const origin = `http://127.0.0.1:${port}`;
const log = openSync(join(dir, 'server.log'), 'w');
let browser, server;
const account = (name, index, state) => ({
  name,
  accountIndex: index,
  networkId: 0,
  ledger: { checks: false },
  utxos: [
    { lovelace: 1200000n },
    { lovelace: 1200000n },
    { lovelace: 1100000000n },
    { lovelace: 10000000n },
  ],
  foreignUtxos: state ? [state] : [],
});
const stateUtxo = k => {
  const last = k.transactions.at(-1);
  const { state } = event(k.pool, last.hash, last.cbor);
  return {
    txId: last.hash,
    index: 0,
    addressHex: `70${k.pool.id}`,
    lovelace: locked(k.pool.s, state),
    assets: { [k.pool.id]: 1n },
    inlineDatum: hex(datum(state)),
  };
};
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
async function open(width, k, name = 'eternl', index = width) {
  const page = await browser.newPage({ viewport: { width, height: 880 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('dialog', d => {
    errors.push(`dialog ${d.message()}`);
    d.dismiss();
  });
  await page.route('**/*', r =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  );
  const handle = await attachWallet(page, account(name, index, k.transactions.length && stateUtxo(k)));
  await addInputs(handle);
  await page.goto(`${origin}/cosponsor/${k.pool.id}/`);
  await page.getByRole('button', { name: 'Refresh from chain' }).or(page.getByRole('button', { name: 'Refresh' })).first().waitFor();
  return { page, handle, errors };
}
const overflow = page =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const focused = page =>
  page.evaluate(() => {
    const e = document.activeElement;
    if (!e || e === document.body) return 'BODY';
    const label = e.getAttribute('aria-label') || e.textContent?.trim().slice(0, 40) || '';
    return `${e.tagName}${e.type ? `[${e.type}]` : ''} ${label}`.trim();
  });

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
  record.serverPid = server.pid;
  for (let n = 0; ; n++) {
    const response = await fetch(`${origin}/login/`).catch(() => null);
    if (response?.ok) break;
    assert(n < 100 && server.exitCode === null, `Worker startup failed ${response?.status}`);
    await delay(300);
  }
  browser = await chromium.launch();
  record.chromium = browser.version();

  // 1. L-11 in the real page: 3 tADA missing, seven slots open.
  {
    const { page, errors } = await open(390, campaigns.short);
    const guidance = await page.getByText(/payout keys used/).textContent();
    const remaining = await page.getByText(/remaining\.$/).textContent();
    const tryAmount = async value => {
      await page.reload();
      await page.getByLabel('Pledge in test ADA').waitFor();
      await page.getByLabel('Pledge in test ADA').fill(value);
      await page.getByRole('button', { name: 'Review pledge' }).click();
      const outcome = page
        .getByText('Principal locked')
        .or(page.getByRole('alert'))
        .first();
      await outcome.waitFor();
      return (await page.getByRole('alert').count())
        ? `refused ${await page.getByRole('alert').textContent()}`
        : `review ${await page.locator('dt:text-is("Principal locked") + dd').textContent()}`;
    };
    const two = await tryAmount('2');
    await page.screenshot({ path: join(shots, 'l11-refused-390.png'), fullPage: true });
    const three = await tryAmount('3');
    await page.screenshot({ path: join(shots, 'l11-exact-390.png'), fullPage: true });
    note('L-11 browser', { guidance, remaining, two, three, errors });
    await page.close();
  }

  // 2. Keyboard-only pledge and layout of the signing step at each width.
  for (const width of [390, 910, 1180]) {
    const { page, handle, errors } = await open(width, campaigns.wide);
    await page.getByText('Make a pledge').waitFor();
    // Tab from the top of the document to the pledge field, recording the order.
    await page.evaluate(() => document.activeElement?.blur());
    const order = [];
    for (let n = 0; n < 80; n++) {
      await page.keyboard.press('Tab');
      const f = await focused(page);
      order.push(f);
      if (f.startsWith('INPUT[text]')) break;
    }
    await page.keyboard.type('50');
    await page.keyboard.press('Tab');
    const onButton = await focused(page);
    const ring = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement);
      return `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor} / ${s.boxShadow}`;
    });
    await page.keyboard.press('Enter');
    const region = page.getByRole('region', { name: 'Transaction preview' });
    await region.waitFor();
    const afterReview = await focused(page);
    const box = await region.boundingBox();
    const scrollY = await page.evaluate(() => window.scrollY);
    const inView = await region.evaluate(e => {
      const r = e.getBoundingClientRect();
      return r.top < window.innerHeight && r.bottom > 0;
    });
    const live = await page.evaluate(() =>
      [...document.querySelectorAll('[aria-live],[role=status],[role=alert]')].map(
        e => e.textContent.slice(0, 60),
      ),
    );
    await page.screenshot({ path: join(shots, `review-${width}.png`), fullPage: true });
    await region.screenshot({ path: join(shots, `review-region-${width}.png`) });
    const reviewOverflow = await overflow(page);
    const firstTab = [];
    for (let n = 0; n < 120; n++) {
      await page.keyboard.press('Tab');
      const f = await focused(page);
      firstTab.push(f);
      if (f.startsWith('INPUT[checkbox]')) break;
    }
    await page.keyboard.press('Space');
    const checked = await region.getByRole('checkbox').isChecked();
    const checkboxBox = await region.getByRole('checkbox').boundingBox();
    const ackBox = await region.locator('label.cs-ack').boundingBox();
    await page.keyboard.press('Tab');
    const onSign = await focused(page);
    const signRing = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement);
      return `${s.outlineStyle} ${s.outlineWidth} / ${s.boxShadow}`;
    });
    const signBox = await region.getByRole('button', { name: 'Sign with wallet' }).boundingBox();
    const cancelBox = await region.getByRole('button', { name: 'Cancel' }).boundingBox();
    const dl = await region.locator('dl').evaluate(e => getComputedStyle(e).display);
    const overflowing = await region.evaluate(root =>
      [...root.querySelectorAll('*')]
        .filter(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === 'visible')
        .map(e => `${e.tagName}.${e.className}`)
        .slice(0, 5),
    );
    await page.keyboard.press('Enter');
    let signed = 0;
    for (let n = 0; n < 50 && !signed; n++) {
      signed = (await handle.calls('signTx')).length;
      if (!signed) await delay(100);
    }
    note(`keyboard pledge ${width}`, {
      tabsToPledgeField: order.length,
      order,
      onButton,
      buttonFocusStyle: ring,
      afterReview,
      scrollY,
      reviewTop: box?.y,
      reviewInView: inView,
      liveRegions: live,
      tabsFromReviewToCheckbox: firstTab.length,
      tabPathFromReview: firstTab,
      checked,
      checkboxBox,
      ackBox,
      onSign,
      signFocusStyle: signRing,
      signBox,
      cancelBox,
      dlDisplay: dl,
      reviewOverflow,
      overflowingInReview: overflowing,
      signTxCalls: signed,
      errors,
    });
    await page.close();
  }

  // 3. Cancel returns focus where?
  {
    const { page } = await open(390, campaigns.wide);
    await page.getByLabel('Pledge in test ADA').fill('50');
    await page.getByRole('button', { name: 'Review pledge' }).click();
    await page.getByRole('region', { name: 'Transaction preview' }).waitFor();
    await page.getByRole('button', { name: 'Cancel' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Review pledge' }).waitFor();
    note('cancel focus 390', { afterCancel: await focused(page) });
    await page.close();
  }

  // 4. Hostile metadata at 390 and 1180.
  for (const width of [390, 1180]) {
    const { page, errors } = await open(width, campaigns.hostile);
    await page.getByText('Frozen Info Action', { exact: false }).waitFor();
    const result = await page.evaluate(() => ({
      xss: window.__xss ?? null,
      injected: [...document.querySelectorAll('.cs img, .cs script, .cs iframe')].length,
      titleRect: (() => {
        const h = document.querySelector('.cs h2');
        const t = h.firstChild;
        const at = i => {
          const r = document.createRange();
          r.setStart(t, i);
          r.setEnd(t, i + 1);
          return Math.round(r.getBoundingClientRect().x);
        };
        const i = t.data.indexOf('dlrow');
        // Logical order d,l,r,o,w: under the override the first stored letter is drawn rightmost.
        return { firstLetterX: at(i), lastLetterX: at(i + 4) };
      })(),
      h2: document.querySelector('.cs h2')?.textContent,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    await page.locator('.cs details').first().evaluate(d => {
      d.open = true;
    });
    const overflowOpen = await overflow(page);
    const pre = page.locator('.cs details[open] pre').first();
    await pre.evaluate(e => {
      e.style.maxHeight = 'none';
    });
    const preText = await pre.evaluate(e => {
      const t = e.firstChild;
      const at = i => {
        const r = document.createRange();
        r.setStart(t, i);
        r.setEnd(t, i + 1);
        const b = r.getBoundingClientRect();
        return { x: Math.round(b.x), y: Math.round(b.y) };
      };
      const title = t.data.indexOf('dlrow');
      const abs = t.data.indexOf('"abstract"');
      return { lines: t.data.split('\n').length, titleD: at(title), abstractQuote: at(abs), abstractA: at(abs + 1) };
    });
    await pre.screenshot({ path: join(shots, `hostile-pre-${width}.png`) });
    await page.screenshot({ path: join(shots, `hostile-${width}.png`), fullPage: true });
    await page.locator('.cs-panel').filter({ hasText: 'Frozen Info Action' }).first().screenshot({
      path: join(shots, `hostile-proposal-${width}.png`),
    });
    note(`hostile metadata ${width}`, {
      ...result,
      titleMatches: result.h2 === hostileFields.title,
      overflowWithDetailsOpen: overflowOpen,
      metadataPre: preText,
      errors,
    });
    await page.close();
  }

  // 5a. Browser in UTC+14: dates must still be UTC.
  {
    const context = await browser.newContext({ timezoneId: 'Pacific/Kiritimati', locale: 'en-NZ', viewport: { width: 390, height: 880 } });
    const page = await context.newPage();
    await page.route('**/*', r =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
    );
    await page.goto(`${origin}/cosponsor/${campaigns.short.pool.id}/`);
    const text = await page.getByText(/close at/).textContent();
    const s = campaigns.short.pool.s;
    note('time zone UTC+14', {
      browserOffsetMinutes: await page.evaluate(() => new Date().getTimezoneOffset()),
      shown: text,
      expected: `Funding and submission close at ${new Date(s.cutoffMs).toISOString().slice(0, 19).replace('T', ' ')} UTC · slot ${s.cutoffSlot}`,
    });
    await context.close();
  }

  // 5b. Opening review at 390 with the keyboard.
  {
    const author = await browser.newPage({ viewport: { width: 390, height: 880 } });
    author.setDefaultTimeout(15000);
    const errors = [];
    author.on('pageerror', err => errors.push(err.message));
    await author.route('**/*', r =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
    );
    const opener = await attachWallet(author, {
      name: 'eternl',
      accountIndex: 77,
      networkId: 0,
      utxos: [{ lovelace: 150000000n }, { lovelace: 10000000n }],
      ledger: { checks: false },
    });
    await addInputs(opener);
    await author.route('**/api/gov-action/metadata', r =>
      r.fulfill({ json: { anchorHash: published.hash, anchorUrl: url } }),
    );
    const hydrated = () =>
      author.waitForFunction(() =>
        [...document.querySelectorAll('astro-island')].every(i => !i.hasAttribute('ssr')),
      );
    await author.goto(`${origin}/login/?role=delegator`);
    await hydrated();
    await author.getByRole('button', { name: 'Sign in with wallet' }).click();
    await author.waitForURL('**/home/', { waitUntil: 'commit' });
    await author.goto(`${origin}/ga/new/`);
    await hydrated();
    await author.getByRole('radio', { name: /Info action/ }).check();
    for (const field of ['title', 'abstract', 'motivation', 'rationale'])
      await author.getByLabel(field, { exact: false }).first().fill(fields[field]);
    await author.getByLabel('Link a Proposal Draft').selectOption('test');
    await author.getByLabel(/Sign as author/).uncheck();
    await author.getByLabel(/Fund the deposit with CoSponsor/).check();
    const cutoff = new Date(preprodMs(epochStart(epoch + 1))).toISOString().slice(0, 16);
    await author.getByLabel(/Funding and submission cutoff/).fill(cutoff);
    await author.getByRole('button', { name: 'Publish metadata and review' }).focus();
    await author.keyboard.press('Enter');
    const region = author.getByRole('region', { name: 'Transaction preview' });
    await region.waitFor();
    const afterReview = await focused(author);
    const path = [];
    for (let n = 0; n < 60; n++) {
      await author.keyboard.press('Tab');
      const f = await focused(author);
      path.push(f);
      if (f.startsWith('INPUT[checkbox]') && (await region.getByRole('checkbox').evaluate(e => e === document.activeElement))) break;
    }
    await author.keyboard.press('Space');
    await author.keyboard.press('Tab');
    const onSign = await focused(author);
    await author.screenshot({ path: join(shots, 'opening-review-390.png'), fullPage: true });
    await region.screenshot({ path: join(shots, 'opening-review-region-390.png') });
    note('opening review 390', {
      afterReview,
      tabsFromReviewToCheckbox: path.length,
      tabPath: path,
      onSign,
      overflow: await overflow(author),
      dl: await region.locator('dl').evaluate(e => getComputedStyle(e).display),
      cutoffTyped: cutoff,
      termsCutoff: await author.locator('.cs-terms b').first().textContent(),
      errors,
    });
    await author.close();
  }

  // 5. Real downloads: names and contents.
  {
    const { page } = await open(1180, campaigns.short);
    const files = [];
    for (const name of ['Download campaign recovery bundle', 'Download receipt and recovery bundle']) {
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByText(name).first().click(),
      ]);
      const body = readFileSync(await download.path(), 'utf8');
      const restored = restore(JSON.parse(body));
      files.push({
        suggested: download.suggestedFilename(),
        bytes: body.length,
        campaign: restored.c.id,
        receipt: restored.receipt ?? null,
      });
    }
    note('downloads', { files, expectedPrefix: `cosponsor-${campaigns.short.pool.id.slice(0, 12)}`, pledgeTx: campaigns.short.transactions[1].hash });
    await page.close();
  }
} catch (error) {
  console.error(readFileSync(join(dir, 'server.log'), 'utf8').slice(-1600));
  record.error = String(error?.stack ?? error);
  console.error(error);
  process.exitCode = 1;
} finally {
  writeFileSync(join(W, 'proofs', 'browser-f.json'), `${json(record)}\n`);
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
