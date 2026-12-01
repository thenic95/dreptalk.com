import { Transaction } from '@evolution-sdk/evolution';
import { expect, expectSignedBy, test } from './fixtures.js';
import { freshAccountIndex, signIn, waitForHydration } from './helpers.js';

const SLUG = 'e2e-addendums-fixture-action';
const GA_TX_HASH = 'e2ea000000000000000000000000000000000000000000000000000000000001';

test.use({ walletOptions: { accountIndex: freshAccountIndex(), utxos: [{ lovelace: 20_000_000n }] } });

test('renders CIP-0185 banner above tabs and displays verified & warning addendums in the Addendums tab', async ({
  page,
}) => {
  await page.goto(`/t/${SLUG}/`);
  const banner = page.getByRole('region', { name: 'Governance action addendums' });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('2 addendums published');

  await banner.getByRole('link', { name: /View addendums \(2\)/ }).click();
  await expect(page).toHaveURL(new RegExp(`/t/${SLUG}/\\?tab=addendums`));

  await expect(page.getByRole('heading', { name: 'Governance Action Addendums (2)' })).toBeVisible();
  await expect(page.getByText('Budget milestone breakdown added for clarity.')).toBeVisible();
  await expect(page.getByText('100k ada across 2 milestones')).toBeVisible();
  await expect(page.getByText('Author-endorsed — not yet ratified as binding')).toBeVisible();
  await expect(page.getByText('Unverified — treat with caution')).toBeVisible();

  const verifySummary = page.getByText('Cryptographic verification & on-chain anchor details').first();
  await verifySummary.click();
  await expect(page.getByText('Anchor transaction').first()).toBeVisible();
});

test('signed-in user signs, prepares external JSON-LD, and anchors CIP-0185 label 1694 + 674 on-chain', async ({
  page,
  wallet,
  koios,
}) => {
  await koios.setRegisteredWallet(wallet);

  await signIn(page, 'delegator');
  await page.waitForURL('**/home/', { waitUntil: 'commit' });

  await page.goto(`/t/${SLUG}/?tab=addendums`);
  await page.getByText('Publish an addendum (CIP-0185)').click();
  await waitForHydration(page);

  await expect(page.getByText('Target:')).toBeVisible({ timeout: 15_000 });
  await page.getByLabel('Update type').selectOption('Clarification');
  await page.getByLabel('Sequence number').fill('3');
  await page.getByPlaceholder('Explain what is being clarified').fill('E2E clarified scope statement.');

  await page.getByRole('radio', { name: /Bring your own URI/i }).check();
  await page.getByRole('button', { name: /Sign & generate downloadable JSON-LD/i }).click();

  await expect(page.getByText(/Step 2 of 2: Host your signed JSON-LD/i)).toBeVisible({ timeout: 20_000 });
  const externalUrl = 'https://example.org/addendums/e2e-addendum-clarification.jsonld';
  await page.getByLabel(/Hosted document URI/i).fill(externalUrl);
  await page.getByRole('button', { name: /Anchor on-chain \(label 1694\)/i }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Addendum anchor submitted on-chain' })).toBeVisible({
    timeout: 30_000,
  });

  const submittedHex = await wallet.lastSubmittedTx();
  expect(submittedHex).toBeDefined();
  expectSignedBy(submittedHex!, wallet, { roles: ['payment'] });

  const parsed = Transaction.fromCBORHex(submittedHex!);
  const aux = parsed.auxiliaryData;
  expect(aux?._tag).toBe('ConwayAuxiliaryData');
  const metadata = aux && aux._tag === 'ConwayAuxiliaryData' ? aux.metadata : undefined;
  expect(metadata).toBeDefined();

  const meta1694 = metadata!.get(1694n) as Map<unknown, unknown> | undefined;
  expect(meta1694).toBeInstanceOf(Map);
  expect(meta1694!.get('@type')).toBe('GovernanceActionUpdateAnchor');
  expect(meta1694!.get('txHash')).toBe(GA_TX_HASH);
  expect(meta1694!.get('index')).toBe(0n);
  expect(typeof meta1694!.get('dataHash')).toBe('string');
  const uriChunks = meta1694!.get('uri') as string[];
  expect(Array.isArray(uriChunks)).toBe(true);
  expect(uriChunks.join('')).toBe(externalUrl);

  const meta674 = metadata!.get(674n) as Map<unknown, unknown> | undefined;
  expect(meta674).toBeInstanceOf(Map);
  expect(meta674!.get('msg')).toEqual(['dreptalk.com']);
});
