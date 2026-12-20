#!/usr/bin/env bash
# Renders the brand PNGs from their HTML sources with headless Chrome:
#   assets/brand/social-preview.png  1280×640, the GitHub social preview card
#   assets/brand/readme-header.png   2560×640 (1280×320 at 2x), the README header, transparent corners
set -euo pipefail
cd "$(dirname "$0")/.."

chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
if [[ ! -x "$chrome" ]]; then
  echo "Chrome not found at $chrome. Set CHROME to a Chrome or Chromium binary." >&2
  exit 1
fi

# Records where a PNG came from in a tEXt chunk (key impeccable:prompt), so its provenance survives re-renders.
embed_origin() {
  node -e '
    const fs = require("fs"), zlib = require("zlib");
    const [file, text] = process.argv.slice(1);
    const png = fs.readFileSync(file);
    const data = Buffer.from(`impeccable:prompt\0${text}`, "latin1");
    const type = Buffer.from("tEXt");
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([type, data])));
    const afterHeader = 8 + 12 + png.readUInt32BE(8);
    fs.writeFileSync(file, Buffer.concat([png.subarray(0, afterHeader), length, type, data, crc, png.subarray(afterHeader)]));
  ' "$1" "$2"
}

render() {
  local source="$1" out="$2" size="$3" scale="$4"
  "$chrome" --headless=new --disable-gpu --hide-scrollbars --no-first-run --allow-file-access-from-files \
    --default-background-color=00000000 --force-device-scale-factor="$scale" --window-size="$size" \
    --virtual-time-budget=4000 --screenshot="$PWD/$out" "file://$PWD/$source" >/dev/null 2>&1
  [[ -s "$out" ]] || { echo "Rendering $source failed." >&2; exit 1; }
  embed_origin "$out" "Rendered from $source by scripts/render-brand.sh (headless Chrome, ${size/,/x} at ${scale}x)."
  echo "$out $(sips -g pixelWidth -g pixelHeight "$out" | awk '/pixel/ {printf "%s ", $2}')"
}

render assets/brand/src/social-preview.html assets/brand/social-preview.png 1280,640 1
render assets/brand/src/readme-header.html assets/brand/readme-header.png 1280,320 2
