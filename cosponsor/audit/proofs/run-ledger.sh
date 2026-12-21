#!/usr/bin/env bash
# Runs ledger.diff on a disposable local Conway ledger, in a temporary copy of
# the audited commit. Run from the repository root after npm ci and
# npm run cosponsor:setup. Takes about five minutes. Close other heavy programs.
#   bash cosponsor/audit/proofs/run-ledger.sh results.json
# To read the recorded campaign with the website's code (CS-005):
#   bash cosponsor/audit/proofs/run-ledger.sh --replay results.json
#   bash cosponsor/audit/proofs/run-ledger.sh --replay-fixed results.json
# The first uses the audited code, the second adds only CS-005.patch. Neither
# reads the working tree, because CS-002 would refuse the recorded pledges.
set -euo pipefail
root=$(pwd)
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
if [ "${1:-}" = --replay ] || [ "${1:-}" = --replay-fixed ]; then
  git archive d1a4609 src | tar -x -C "$dir"
  if [ "$1" = --replay-fixed ]; then
    (cd "$dir" && patch -s -p1 < "$root/cosponsor/audit/patches/CS-005.patch")
  fi
  cat > "$dir/replay.mjs" <<JS
import { readFileSync } from 'node:fs';
import { instantiate } from './src/lib/cosponsor/campaign.ts';
import { event, historyView, reconcile } from './src/lib/cosponsor/chain.ts';
const { replay } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const c = instantiate(replay.snapshot);
try {
  const h = historyView(reconcile(c, replay.raws.map(r => event(c, r[1], r[2])), replay.current));
  console.log('The website reads', h.length, 'events and', h.filter(e => e.paid.length).length, 'repayments.');
} catch (e) {
  console.log('The website fails:', e.message);
  process.exitCode = 1;
}
JS
  ln -s "$root/node_modules" "$dir/node_modules"
  out=$dir/bundle.mjs
  "$root/node_modules/.bin/esbuild" "$dir/replay.mjs" --platform=node --format=esm --packages=external --bundle --outfile="$out" --log-level=warning
  node "$out" "$2"
  exit
fi
results=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
tools=node_modules/.cache/cosponsor-tools/paths
[ -f "$tools" ] && PATH="$(paste -sd: - < "$tools"):$PATH"
CARDANO_CLI=$(command -v cardano-cli)
CARDANO_NODE=$(command -v cardano-node)
export PATH CARDANO_CLI CARDANO_NODE
git archive d1a4609 | tar -x -C "$dir"
ln -s "$root/node_modules" "$dir/node_modules"
cd "$dir"
patch -s scripts/cosponsor/devnet.mjs "$root/cosponsor/audit/proofs/ledger.diff"
"$root/node_modules/.bin/esbuild" scripts/cosponsor/devnet.mjs --platform=node --format=esm --packages=external --bundle --outfile=ledger.mjs --log-level=warning
AUDIT_OUT="$results" node ledger.mjs
