#!/usr/bin/env bash
# Builds WordCraft's web app with this app's patch and installs it into public/wordcraft.
# (Linux/macOS with git. `npm run wordcraft:build` runs wordcraft/build.mjs instead, which does the
# same with Node alone and also works on Windows.)
#   patches/0001-host-autosave.patch  AutoSave by the hosting page (data-autosave / autosave=),
#                                     wordcraft:flush, wordcraft:theme and wordcraft:viewonly (read-only
#                                     documents), one document per editor,
#                                     and the Spanish spelling dictionaries embedded (dictionaries/es)
#   patches/0002-craft-i18n-es.patch  the Spanish text of the one new interface string
# Page Host Mode (data-host="page") and the iframe mode (?host=parent) are WordCraft's own.
#
# Needs: git, Rust (rustup) with the wasm32-unknown-unknown target, and either Trunk
# (`cargo install trunk --locked`) or wasm-bindgen-cli at the version in WordCraft's Cargo.lock.
# Optional: wasm-opt (binaryen) to shrink the output; CRAFT_I18N=0 to skip the interface
# translations (the editor is then in English only).
set -euo pipefail
VERSION="${WORDCRAFT_VERSION:-0.19.1}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="${WORDCRAFT_WORK:-$HERE/build}"
DEST="$HERE/../public/wordcraft"
SRC="$WORK/wordcraft-$VERSION"

mkdir -p "$WORK"
if [[ ! -d "$SRC/.git" ]]; then
  git clone --depth 1 --branch "v$VERSION" https://github.com/storytold/wordcraft.git "$SRC"
fi
cd "$SRC"
git checkout -q -- . && git clean -fdq apps/wordcraft-web
git apply "$HERE/patches/0001-host-autosave.patch"
mkdir -p apps/wordcraft-web/dictionaries/es
cp "$HERE/dictionaries/es/"* apps/wordcraft-web/dictionaries/es/
echo "parche aplicado"

if [[ "${CRAFT_I18N:-1}" != "0" ]]; then
  if [[ ! -d "$WORK/craft-i18n/.git" ]]; then
    git clone --filter=blob:none https://github.com/storytold/craft-i18n.git "$WORK/craft-i18n"
  fi
  git -C "$WORK/craft-i18n" fetch -q origin && git -C "$WORK/craft-i18n" checkout -q -f "$(cat craft-i18n.rev)"
  git -C "$WORK/craft-i18n" apply "$HERE/patches/0002-craft-i18n-es.patch"
  export CRAFT_I18N_DIR="$WORK/craft-i18n"
fi

OUT="$WORK/dist"
rm -rf "$OUT" && mkdir -p "$OUT"
if command -v trunk >/dev/null 2>&1; then
  (cd apps/wordcraft-web && trunk build --release --dist "$OUT")
else
  rustup target add wasm32-unknown-unknown >/dev/null 2>&1 || true
  cargo build --release -p wordcraft-web --target wasm32-unknown-unknown
  WB_VERSION="$(awk '/^name = "wasm-bindgen"$/{getline; gsub(/version = |"/,""); print; exit}' Cargo.lock)"
  command -v wasm-bindgen >/dev/null || { echo "Falta wasm-bindgen $WB_VERSION (cargo install wasm-bindgen-cli --version $WB_VERSION) o Trunk" >&2; exit 1; }
  wasm-bindgen --target web --weak-refs --no-typescript --out-dir "$OUT" --out-name wordcraft-web target/wasm32-unknown-unknown/release/wordcraft-web.wasm
  if command -v wasm-opt >/dev/null 2>&1; then
    wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals --enable-reference-types --enable-multivalue \
      -o "$OUT/opt.wasm" "$OUT/wordcraft-web_bg.wasm" && mv "$OUT/opt.wasm" "$OUT/wordcraft-web_bg.wasm"
  fi
  # Content-hashed names, as Trunk does, so the files can be cached forever.
  H="$(sha256sum "$OUT/wordcraft-web_bg.wasm" | cut -c1-16)"
  mv "$OUT/wordcraft-web_bg.wasm" "$OUT/wordcraft-web-${H}_bg.wasm"
  sed -i "s/wordcraft-web_bg.wasm/wordcraft-web-${H}_bg.wasm/g" "$OUT/wordcraft-web.js"
  mv "$OUT/wordcraft-web.js" "$OUT/wordcraft-web-${H}.js"
  sed -e "s/__JS__/wordcraft-web-${H}.js/g" -e "s/__WASM__/wordcraft-web-${H}_bg.wasm/g" "$HERE/index.template.html" > "$OUT/index.html"
fi
cp LICENSE-MIT LICENSE-APACHE NOTICE ATTRIBUTION.md "$OUT/"
mkdir -p "$OUT/dictionaries-es" && cp "$HERE/dictionaries/es/LICENSE.md" "$HERE/dictionaries/es/README.md" "$OUT/dictionaries-es/"

rm -rf "$DEST" && mkdir -p "$DEST"
cp -R "$OUT/." "$DEST/"
cat > "$DEST/build.json" <<JSON
{ "kind": "patched", "version": "$VERSION", "autosave": true, "pageHost": true, "viewOnly": true, "spanishDictionaries": ["es-ES", "es-AR", "es-MX"], "patch": "0001-host-autosave.patch" }
JSON
echo "WordCraft $VERSION con guardado automático instalado en public/wordcraft"
