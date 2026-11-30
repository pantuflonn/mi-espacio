#!/usr/bin/env bash
# Installs the official WordCraft web build (unmodified) into public/wordcraft.
# It edits documents and saves with Ctrl+S; it does NOT autosave (see README.md for the patched build).
set -euo pipefail
VERSION="${WORDCRAFT_VERSION:-0.19.1}"
SHA256="${WORDCRAFT_SHA256:-4124c4979e85619f00c12129b87164c841befeffafd752ab07cfe6ddc02a051a}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$HERE/../public/wordcraft"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

URL="https://github.com/storytold/wordcraft/releases/download/v$VERSION/wordcraft-web-$VERSION.zip"
echo "Descargando $URL"
curl -fsSL -o "$TMP/web.zip" "$URL"
echo "$SHA256  $TMP/web.zip" | sha256sum -c -
(cd "$TMP" && unzip -q web.zip)
rm -rf "$DEST"
mkdir -p "$DEST"
cp -R "$TMP/wordcraft-web-$VERSION/." "$DEST/"
cat > "$DEST/build.json" <<JSON
{ "kind": "official", "version": "$VERSION", "autosave": false, "source": "$URL" }
JSON
echo "WordCraft $VERSION (oficial) instalado en public/wordcraft"
