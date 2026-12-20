#!/usr/bin/env bash
# Reproduce in new temporary directories. Do not copy deployment configuration
# or credentials from the caller's checkout.
set -euo pipefail
contracts=$(cd "${1:?pass the upstream contract repository}" && pwd)
uplc=$(cd "${2:?pass the upstream uplc-node repository}" && pwd)
program=$(cd "$(dirname "$0")" && pwd)
base=91759bff0433092c871decca6a000f04528c27c5
wasm=2d99037a215950b46a47a13eb69a12190cb25836
work=$(mktemp -d)
echo "Upstream logs and artifacts in $work"
aiken --version | grep -F '1.1.17+c3a7fba'
test "$(bun --version)" = 1.2.22
for name in unchanged pinned; do
  mkdir "$work/$name"
  git -C "$contracts" archive "$base" | tar -xf - -C "$work/$name"
done

cd "$work/unchanged"
aiken fmt --check
# Preserve both original outcomes. The upstream moving dependency may change.
for action in check build; do
  args=("$action")
  if [ "$action" = check ]; then args+=(-D); fi
  if aiken "${args[@]}" > "$work/unchanged-$action.log" 2>&1; then
    echo pass > "$work/status-$action"
    echo "Original $action completed"
  else
    echo fail > "$work/status-$action"
    echo "Original $action failed. Inspect $work/unchanged-$action.log"
  fi
done

cd "$work/pinned"
# The comparison build changes only dependency resolution.
sed 's/^version = "main"$/version = "v2.2.0"/' aiken.toml > pinned.toml
mv pinned.toml aiken.toml
aiken check -D --seed 3790695577 > "$work/comparison.json"
node -e 'const r=require(process.argv[1]);require("node:assert/strict").equal(r.summary.passed,7)' "$work/comparison.json"
aiken build
cp plutus.json "$work/silent.json"
aiken build --trace-level verbose
git -C "$contracts" show "$base:plutus.json" | cmp - plutus.json
diff -r "$work/unchanged/lib" lib
diff -r "$work/unchanged/validators" validators
echo "Comparison suite passed and the verbose blueprint matches upstream"

cd offchain
mkdir -p node_modules/uplc-node
git -C "$uplc" archive "$wasm" | tar -xf - -C node_modules/uplc-node
node "$program/upstream-install.mjs" "$(npm root -g)/npm"
node node_modules/.bin/prettier --check 'src/**/*.ts' '*.js' '*.json' '*.md'
bun run build
bun test 2>&1 | tee "$work/sdk.log"
git -C "$contracts" show "$base:offchain/bun.lock" | cmp - bun.lock
diff -r "$work/unchanged/offchain/src" src
diff -r "$work/unchanged/offchain/tests" tests
node "$program/upstream-report.mjs" "$contracts" "$base" "$wasm" "$work"
echo "Evidence saved to $work/upstream.json"
