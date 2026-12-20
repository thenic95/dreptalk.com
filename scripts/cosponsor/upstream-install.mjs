// Baseline only. Materialize the precise Bun resolutions without lifecycle
// hooks or a lock rewrite. The sole git dependency is archived by upstream.sh.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, existsSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const lock = readFileSync('bun.lock', 'utf8');
assert.equal(
  createHash('sha256').update(lock).digest('hex'),
  '1e2ce336d68a1223fcd2901614824f07065beea3fe6dfe554d17869570812c8a',
);
const packages = Object.entries(JSON.parse(lock.replace(/,\s*([\]}])/g, '$1')).packages);
const pacote = createRequire(join(process.argv[2], 'package.json'))('pacote');

async function install([name, [spec, , meta, integrity]]) {
  if (name === 'uplc-node') {
    assert.equal(spec, 'uplc-wasm@github:SundaeSwap-finance/uplc-node#2d99037');
    assert(existsSync('node_modules/uplc-node/pkg-node/uplc_wasm_bg.wasm'));
    return;
  }
  if (
    (meta.os && !meta.os.includes(process.platform)) ||
    (meta.cpu && !meta.cpu.includes(process.arch))
  )
    return;
  const segments = name.match(/(?:@[\w.-]+\/)?[\w.-]+/g);
  assert(segments.join('/') === name && !segments.some(x => x.startsWith('.')));
  const path = join('node_modules', segments.join('/node_modules/'));
  const pos = spec.lastIndexOf('@');
  const pkg = spec.slice(0, pos);
  const version = spec.slice(pos + 1);
  assert(/^sha(512|1)-/.test(integrity));
  const url = `https://registry.npmjs.org/${pkg}/-/${pkg.split('/').pop()}-${version}.tgz`;
  await pacote.extract(url, path, { integrity, retry: { retries: 2 }, fetchTimeout: 20000 });
  const data = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
  assert.equal(data.name, pkg);
  assert.equal(data.version, version);
  if (segments.length === 1 && data.bin) {
    const bins = typeof data.bin === 'string' ? { [pkg.split('/').pop()]: data.bin } : data.bin;
    mkdirSync('node_modules/.bin', { recursive: true });
    for (const [bin, file] of Object.entries(bins)) {
      assert(/^[\w.-]+$/.test(bin) && resolve(path, file).startsWith(`${resolve(path)}/`));
      const target = join('node_modules/.bin', bin);
      if (!existsSync(target)) symlinkSync(join('..', name, file), target);
    }
  }
}
for (let n = 0; n < packages.length; n += 12)
  await Promise.all(packages.slice(n, n + 12).map(install));
