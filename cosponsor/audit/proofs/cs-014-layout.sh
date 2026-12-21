#!/bin/bash
# CS-014. Build the recovery kit with a symlinked node_modules and compare it
# with the kit built from the normal layout. Run from the repository root
# after `npm ci`. Uses no network. Writes only to a temporary folder and to
# cosponsor/artifacts and node_modules/.cache, like the npm scripts do.
set -euo pipefail
root=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Tracked and new files, as they are in the working tree.
git ls-files -z -co --exclude-standard | tar -c --null -T - -f - | tar -x -C "$tmp"
ln -s "$root/node_modules" "$tmp/node_modules"
summary() { node -e 'const m=require(process.argv[1]); console.log(m.sha256, m.dependencies.length + " packages")' "$1/cosponsor/artifacts/manifest.json"; }
npm run --silent build:cosponsor:recovery > /dev/null
normal=$(summary "$root")
echo "normal layout:    $normal"
(cd "$tmp" && npm run --silent test:cosponsor:recovery)
linked=$(summary "$tmp")
echo "symlinked layout: $linked"
test "$normal" = "$linked" && echo 'SAME KIT' || { echo 'DIFFERENT KIT'; exit 1; }
