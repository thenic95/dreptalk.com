import { build, version } from 'esbuild';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';

const read = file => readFileSync(file, 'utf8');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const lock = JSON.parse(read('package-lock.json'));
const artifact = JSON.parse(read('src/lib/cosponsor/script.json'));
const dir = 'cosponsor/artifacts';
mkdirSync(dir, { recursive: true });
const result = await build({
  entryPoints: ['scripts/cosponsor/cli.mjs'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  write: false,
  metafile: true,
  minify: true,
  legalComments: 'eof',
  charset: 'utf8',
  banner: {
    js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);",
  },
});
const [output] = Object.values(result.metafile.outputs);
const inputs = new Set(
  Object.keys(output.inputs)
    .map(x => x.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0])
    .filter(Boolean),
);
const notices = [
  'DRepTalk CoSponsor · modified for a Preprod Info Action rehearsal',
  'DRepTalk and Aiken standard library · Apache-2.0',
  read('LICENSE'),
  'SundaeSwap Labs CoSponsor · upstream notice',
  read('cosponsor/LICENSE'),
];
const dependencies = [...inputs].sort().map(path => {
  const { license, version, integrity } = lock.packages[path];
  assert(license && integrity && version, `Missing locked package information for ${path}`);
  const pkg = JSON.parse(read(`${path}/package.json`));
  assert.equal(pkg.version, version);
  const notice = read(`${path}/LICENSE`);
  notices.push(`${pkg.name} ${version} · ${license}`, notice);
  return { name: pkg.name, version, license, integrity, licenseSha256: sha(notice) };
});
const code = `${result.outputFiles[0].text}\n/*\n${notices.join('\n').replaceAll('*/', '* /')}\n*/\n`;
const name = 'recover.mjs';
const hash = sha(code);
const manifest = {
  name,
  sha256: hash,
  bytes: Buffer.byteLength(code),
  version: artifact.version,
  templateHash: artifact.hash,
  node: '>=24',
  esbuild: version,
  lockfileSha256: sha(read('package-lock.json')),
  dependencies,
};
// Package only explicitly named public files. No campaign or wallet data
// from a developer's working folder can enter the recovery kit.
const kit = {
  [name]: code,
  'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
  'RECOVERY.md': read('cosponsor/RECOVERY.md'),
  LICENSE: read('cosponsor/LICENSE'),
};
kit.SHA256SUMS = Object.entries(kit)
  .map(([file, contents]) => `${sha(contents)}  ${file}\n`)
  .join('');
const tmp = mkdtempSync(join(tmpdir(), 'cosponsor-offline-'));
try {
  for (const [file, contents] of Object.entries(kit)) {
    writeFileSync(join(dir, file), contents);
    writeFileSync(join(tmp, file), contents, { mode: 0o644 });
    utimesSync(join(tmp, file), 946684800, 946684800);
  }
  if (process.argv.includes('--zip')) {
    const archive = execFileSync('zip', ['-Xq', '-', ...Object.keys(kit)], {
      cwd: tmp,
      env: { HOME: tmp, PATH: process.env.PATH, TZ: 'UTC' },
      maxBuffer: 4000000,
    });
    writeFileSync(join(dir, 'cosponsor-recovery.zip'), archive);
    console.log('cosponsor-recovery.zip', sha(archive));
  }
  const help = execFileSync(process.execPath, [name, '--help'], {
    cwd: tmp,
    encoding: 'utf8',
    env: { HOME: tmp },
  });
  assert.match(help, /builds unsigned Conway/);
  console.log(name, hash, `${dependencies.length} bundled packages`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
