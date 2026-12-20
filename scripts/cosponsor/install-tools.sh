#!/usr/bin/env bash
# Populate a private directory for this shell or CI. Print its path on stdout.
set -euo pipefail
platform=$(uname -sm)
case "$platform" in
  "Darwin arm64"|"Linux x86_64") ;;
  *) echo "Unsupported platform. Install the pinned tools on PATH." >&2; exit 1 ;;
esac
cache=${COSPONSOR_ARCHIVES:-}
if [ -n "$cache" ]; then cache=$(cd "$cache" && pwd); fi
cache_ready() {
  local file=$1 i=0 folder
  test -s "$file" || return 1
  while IFS= read -r folder; do
    case "$folder" in "$base"/*) ;; *) return 1 ;; esac
    case "$i" in
      0) test -x "$folder/aiken" || return 1 ;;
      1) test -x "$folder/cardano-node" && test -x "$folder/cardano-cli" && test -x "$folder/cardano-testnet" || return 1 ;;
      2) test -x "$folder/kupo" || return 1 ;;
      3) test -x "$folder/ogmios" || return 1 ;;
      *) return 1 ;;
    esac
    i=$((i + 1))
  done < "$file"
  test "$i" = 4
}
case "${1:-}" in
  --local)
    # Keep local tooling with disposable project dependencies. Never modify
    # shell profiles, user-level installations, or a Cardano configuration.
    base="$(cd "$(dirname "$0")/../.." && pwd)/node_modules/.cache/cosponsor-tools"
    mkdir -p "$base"
    if cache_ready "$base/paths"; then
      echo "Using cached CoSponsor tools in $base"
      exit 0
    fi
    ;;
  '') base=${RUNNER_TEMP:-${TMPDIR:-/tmp}} ;;
  *) echo "Usage: bash scripts/cosponsor/install-tools.sh [--local]" >&2; exit 1 ;;
esac
root=$(mktemp -d "${base%/}/cosponsor.XXXXXXXX")
cd "$root"
install_binary() {
  local url=$1 checksum=$2 name=$3 subdir=${4:-bin} archive folder
  archive=${url##*/}
  mkdir "$name"
  if [ -n "$cache" ]; then
    archive="$cache/$archive"
  else
    curl --proto '=https' --proto-redir '=https' --fail --show-error --silent --location --retry 3 "$url" --output "$archive"
  fi
  if [ "$platform" = "Darwin arm64" ]; then
    printf '%s  %s\n' "$checksum" "$archive" | shasum -a 256 -c >&2
  else
    printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check >&2
  fi
  case "$archive" in
    *-macos-arm64.tar.gz)
      tar -xzf "$archive" -C "$name" ./bin/cardano-cli ./bin/cardano-node ./bin/cardano-testnet './bin/*.dylib' ;;
    *.tar.gz) tar -xzf "$archive" -C "$name" ;;
    *.zip) unzip -q "$archive" -d "$name" ;;
    *) exit 1 ;;
  esac
  # Both indexer archives include a shell-completion file with the same
  # name as the executable. Select only the verified executable layout.
  folder="$root/$name/$subdir"
  test -f "$folder/$name"
  chmod +x "$folder/$name"
  if [ "$name" = cardano-node ]; then
    test -x "$folder/cardano-cli" && test -x "$folder/cardano-testnet" || exit 1
  fi
  printf '%s\n' "$folder" >> "$root/paths"
}
if [ "$platform" = "Darwin arm64" ]; then
  install_binary https://github.com/aiken-lang/aiken/releases/download/v1.1.17/aiken-aarch64-apple-darwin.tar.gz \
    f26c07764c29ac488354751106971ddc32e00375c26284957dab8986cc0086aa aiken aiken-aarch64-apple-darwin
  install_binary https://github.com/IntersectMBO/cardano-node/releases/download/11.2.4/cardano-node-11.2.4-macos-arm64.tar.gz \
    1a0f34befea7e98190a2ce4f78bc70aa6a3c89a1441e01e8e9d9a4f2fb5bca38 cardano-node
  install_binary https://github.com/CardanoSolutions/kupo/releases/download/v2.12/kupo-v2.12.0-aarch64-macos.zip \
    d4fe86fade5209533aae20958ffdc23802cb8531b8c44dce9aed215b97132c57 kupo
  install_binary https://github.com/CardanoSolutions/ogmios/releases/download/v7.0.0/ogmios-v7.0.0-aarch64-macos.zip \
    b3e5bfc1bd04d923a91f05371378ce98c918ee6c3b0f0e74bdbcf81f8be2f510 ogmios v7.0.0/bin
else
  install_binary https://github.com/aiken-lang/aiken/releases/download/v1.1.17/aiken-x86_64-unknown-linux-musl.tar.gz \
    02b5c8efd1a6af1b8a1c390615b42017dd054657079f4cc67ce2abd7836c8f5d aiken aiken-x86_64-unknown-linux-musl
  install_binary https://github.com/IntersectMBO/cardano-node/releases/download/11.2.4/cardano-node-11.2.4-linux-amd64.tar.gz \
    fb69ec27ecf7ccaa9b44cdc0d4b3cc1e1a97898947b649a451faa9cd48ed5540 cardano-node
  install_binary https://github.com/CardanoSolutions/kupo/releases/download/v2.12/kupo-v2.12.0-x86_64-linux.zip \
    888b5c26c0fbada7af75ba6542820b76249d79e06ac6faf6497adad5023c6a3b kupo
  install_binary https://github.com/CardanoSolutions/ogmios/releases/download/v7.0.0/ogmios-v7.0.0-x86_64-linux.zip \
    a4d07112dbbacf9a302970b6f6f7d35aa06c9a9edf013dff5547f6a7afee295e ogmios
fi
if [ "${1:-}" = --local ]; then
  cache_ready "$root/paths"
  mv "$root/paths" "$base/paths"
  echo "Local ledger tools ready. Run npm run test:cosponsor:local."
else
  if [ -n "${GITHUB_PATH:-}" ]; then cat "$root/paths" >> "$GITHUB_PATH"; fi
  printf '%s\n' "$root"
fi
