// Build an isolated test bundle with the current Aiken sources. Nothing in
// this command writes to the browser or standalone recovery script.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { delimiter, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { readArtifact } from './blueprint.mjs';

const [profile, ...rest] = process.argv.slice(2);
if (rest.length || (profile && !['--relaxed', '--hundred'].includes(profile))) {
  console.log(
    'Use npm run test:cosponsor:local for 10-second epochs append -- --relaxed for 75-second epochs, or -- --hundred for 100 contributors. The local test accepts no wallets or external endpoints.',
  );
  process.exit(profile === '--help' && !rest.length ? 0 : 1);
}
const cache = resolve('node_modules/.cache');
const file = join(cache, 'cosponsor-tools/paths');
if (existsSync(file)) {
  const paths = readFileSync(file, 'utf8').trim().split('\n');
  if (
    paths.length !== 4 ||
    paths.some(p => !p.startsWith(`${join(cache, 'cosponsor-tools')}/`) || !existsSync(p))
  )
    throw Error('Stale tool paths. Run npm run cosponsor:setup.');
  process.env.PATH = [...paths, process.env.PATH].join(delimiter);
}
function binary(name) {
  try {
    return execFileSync('which', [name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    throw Error(
      `Missing ${name}. Run npm run cosponsor:setup once or put the pinned tools on PATH.`,
    );
  }
}
const aiken = binary('aiken');
process.env.CARDANO_CLI = binary('cardano-cli');
process.env.CARDANO_NODE = binary('cardano-node');
for (const name of ['cardano-testnet', 'kupo', 'ogmios']) binary(name);

mkdirSync(cache, { recursive: true });
const dir = mkdtempSync(join(cache, 'cosponsor-dev-'));
try {
  const path = join(dir, 'plutus.json');
  execFileSync(aiken, ['build', '--out', relative(resolve('cosponsor'), path)], {
    cwd: 'cosponsor',
    stdio: 'inherit',
  });
  const current = readArtifact(path);
  const pinned = JSON.parse(readFileSync('src/lib/cosponsor/script.json', 'utf8'));
  console.log('Local script template', current.hash);
  if (current.hash !== pinned.hash)
    console.log('Testing a local change. The Preprod artifact has not been updated.');
  const outfile = join(dir, 'ledger.mjs');
  let injected = false;
  await build({
    entryPoints: ['scripts/cosponsor/devnet.mjs'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    outfile,
    plugins: [
      {
        name: 'current-aiken-build',
        setup(ctx) {
          ctx.onLoad({ filter: /\/src\/lib\/cosponsor\/script\.json$/ }, () => {
            injected = true;
            return { contents: JSON.stringify(current), loader: 'json' };
          });
        },
      },
    ],
  });
  if (!injected) throw Error('The local ledger requires a freshly compiled script.');
  // Use this same bundle for the separate recovery process.
  process.argv = [
    process.execPath,
    outfile,
    ...(profile === '--relaxed' ? [] : [profile ?? '--rapid']),
  ];
  await import(pathToFileURL(outfile).href);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
