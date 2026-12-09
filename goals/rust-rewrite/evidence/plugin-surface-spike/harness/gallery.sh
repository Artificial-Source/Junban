#!/usr/bin/env bash
# Builds and signs the surface gallery guest with a throwaway signer.
set -eu
S=/home/xn3/.cache/junban-overnight/FablePluginSurface; W=/home/xn3/.cache/junban-work/plugin-surface-spike
A=$W/target/release/junban-plugin-artifact
cd "$S/gallery"
cargo +1.93.0 build --locked --release --target wasm32-wasip2 > "$S/gallery-build.log" 2>&1 || { tail -40 "$S/gallery-build.log"; exit 1; }
COMPONENT=$S/gallery/target/wasm32-wasip2/release/junban_surface_gallery.wasm
OUT=$S/gallery-package-$(date +%s); mkdir "$OUT"
"$A" source-manifest check "$S/gallery/plugin-source.json"
(
  umask 077
  key_dir=$(mktemp -d /var/tmp/junban-author.XXXXXXXX)
  trap 'rm -f -- "$key_dir/seed"; rmdir -- "$key_dir"' EXIT
  head -c 32 /dev/urandom > "$key_dir/seed"
  "$A" key public --key-file "$key_dir/seed" --output "$OUT/author.pub"
  "$A" package sign --source "$S/gallery/plugin-source.json" --component "$COMPONENT" --key-file "$key_dir/seed" --output "$OUT/plugin.jbp"
)
"$A" package verify --source "$S/gallery/plugin-source.json" --component "$COMPONENT" --package "$OUT/plugin.jbp"
rm -f "$S/gallery-package"; ln -s "$OUT" "$S/gallery-package"
echo "GALLERY=$OUT"
