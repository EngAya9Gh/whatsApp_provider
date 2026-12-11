#!/bin/sh
# Renders the store-listing images (Salla / Zid app pages) from src/*.html with headless Chrome.
# Usage: sh docs/store-listing/render.sh   (needs Google Chrome and an internet connection for the font)
cd "$(dirname "$0")" || exit 1
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
shot() { # file width height out
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --default-background-color=00000000 \
    --window-size="$2,$3" --virtual-time-budget=6000 --screenshot="$4" "file://$PWD/src/$1" >/dev/null 2>&1
  echo "$4"
}
for f in 1-inbox 2-orders 3-carts 4-cod 5-team; do shot "$f.html" 1366 768 "$f.png"; done
shot icon.html 512 512 icon-512.png
# Zid takes an icon of at most 250x250: the same icon, scaled down
sips -z 250 250 icon-512.png --out icon-250.png >/dev/null && echo icon-250.png
