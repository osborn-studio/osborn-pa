#!/bin/bash
# Builds the Chrome Web Store upload zip for OSBORN Clipper from the generated sources.
#   bash scripts/chrome-store/package.sh   → apps/clipper-chrome/store/out/osborn-clipper-<version>.zip
# Only files the extension loads are packaged (no tests, README, package.json or store images).
set -euo pipefail
cd "$(dirname "$0")/../.."
node scripts/export-domain-artifacts.mjs >/dev/null
node apps/clipper-integrity.test.mjs >/dev/null
git diff --quiet -- apps/clipper-chrome apps/clipper-safari \
  || { echo "generated clipper files differ from git; commit them first"; exit 1; }
cd apps/clipper-chrome
VERSION=$(node -p "require('./manifest.json').version")
FILES=(manifest.json popup.html popup.js content.js readability.js knowledge-contract.js
       generated/domain-contracts.js icons/icon16.png icons/icon48.png icons/icon128.png)
for f in "${FILES[@]}"; do [ -f "$f" ] || { echo "missing $f"; exit 1; }; done
# Every relative module import and every manifest path must be inside the package.
node -e '
const fs=require("fs"),path=require("path");const files=new Set(process.argv.slice(1));
const m=JSON.parse(fs.readFileSync("manifest.json","utf8"));
const refs=[m.action.default_popup,...Object.values(m.icons),...Object.values(m.action.default_icon)];
for(const f of files) if(f.endsWith(".js")) for(const x of fs.readFileSync(f,"utf8").matchAll(/from\s+"(\.[^"]+)"/g)) refs.push(path.normalize(path.join(path.dirname(f),x[1])));
for(const f of ["popup.js"]) for(const x of fs.readFileSync(f,"utf8").matchAll(/files:\s*\[([^\]]+)\]/g)) for(const y of x[1].matchAll(/"([^"]+)"/g)) refs.push(y[1]);
const missing=refs.filter(r=>!files.has(r));if(missing.length){console.error("not packaged:",missing.join(", "));process.exit(1)}
' "${FILES[@]}"
mkdir -p store/out
OUT="store/out/osborn-clipper-$VERSION.zip"
rm -f "$OUT"
zip -q -X "$OUT" "${FILES[@]}"
echo "$(pwd)/$OUT"
unzip -l "$OUT" | tail -n +4 | sed '$d' | sed '$d'
