#!/usr/bin/env bash
# Checks the package as a user gets it: packs it, installs the tarball with a given version of
# TypeScript into an empty directory, compiles tests/fixtures/consumer there and runs the result.
#
#   tools/check-package.sh [typescript version, default 5.4]
#
# Needs the network for the compiler. TypeScript 5.4 is the oldest version the types support
# (`NoInfer`); the repository itself is compiled with the version in package.json.
set -euo pipefail

typescript="${1:-5.4}"
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cd "$root"
npm run build >/dev/null
tarball="$(npm pack --silent --pack-destination "$work")"

mkdir "$work/consumer"
cd "$work/consumer"
printf '{ "name": "consumer", "private": true, "type": "module" }\n' > package.json
npm install --silent --no-audit --no-fund "$work/$tarball" "typescript@$typescript"
cp "$root/tests/fixtures/consumer/consumer.ts" "$root/tests/fixtures/consumer/tsconfig.json" .
echo "compiling with TypeScript $(npx tsc --version | cut -d' ' -f2)"
npx tsc -p .
node out/consumer.js
