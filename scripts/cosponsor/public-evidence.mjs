import { parseArgs } from 'node:util';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { collectEvidence } from '../../src/lib/cosponsor/acceptance.ts';
import { koios, restore } from '../../src/lib/cosponsor/chain.ts';
import { check } from '../../src/lib/cosponsor/campaign.ts';

const args = [
  'submitted',
  'submitted-metadata',
  'refunded',
  'refunded-metadata',
  'standalone',
  'out',
];
const usage =
  'npm run cosponsor:public-evidence -- --submitted bundle.json --submitted-metadata action.json --refunded second.json --refunded-metadata second-action.json --standalone claim-preview.json --out evidence.json';
if (process.argv[2] === '--help') {
  console.log(usage);
  process.exit(0);
}
const { values } = parseArgs({
  options: Object.fromEntries(args.map(x => [x, { type: 'string' }])),
});
check(
  args.every(x => values[x]),
  usage,
);
const read = name => JSON.parse(readFileSync(values[name], 'utf8'));
const submitted = restore(read('submitted')).c;
const refunded = restore(read('refunded')).c;
check(submitted.id !== refunded.id, 'Provide two distinct Preprod campaigns.');
const base = 'https://preprod.koios.rest/api/v1';
const api = koios(base, process.env.KOIOS_API_KEY);
const result = [];
for (const [mode, c] of [
  ['submitted', submitted],
  ['refunded', refunded],
]) {
  result.push(
    await collectEvidence(
      api,
      c,
      readFileSync(values[`${mode}-metadata`]),
      mode,
      mode === 'submitted' ? read('standalone') : undefined,
    ),
  );
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const report = {
  scope:
    'Public Preprod observations. Human review of wallets, recovery, confirmation depth and sources remains required.',
  collectedAt: new Date().toISOString(),
  base,
  collectorCommit: git('rev-parse', 'HEAD'),
  modifiedCollector: !!git('status', '--porcelain', '--', 'scripts/cosponsor', 'src/lib/cosponsor'),
  campaigns: result,
};
writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
console.log('Saved two reconciled Preprod histories. No approval or deployment was issued.');
