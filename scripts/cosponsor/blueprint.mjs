import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function readArtifact(path) {
  const blueprint = JSON.parse(readFileSync(path, 'utf8'));
  const { compiledCode, hash } = blueprint.validators[0];
  if (
    blueprint.validators.some(
      v => v.hash !== hash || v.compiledCode !== compiledCode || v.parameters.length !== 1,
    ) ||
    blueprint.preamble.plutusVersion !== 'v3' ||
    blueprint.preamble.compiler.version !== 'v1.1.17+c3a7fba'
  )
    throw Error('Unexpected pilot compiler or validators');

  return { version: blueprint.preamble.version, hash, compiledCode };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = 'src/lib/cosponsor/script.json';
  const artifact = `${JSON.stringify(readArtifact('cosponsor/plutus.json'), null, 2)}\n`;
  if (process.argv.includes('--check')) {
    if (readFileSync(target, 'utf8') !== artifact) throw Error('Pilot script differs from build');
  } else writeFileSync(target, artifact);
}
