#!/bin/zsh
# Package data/ (and .env, if there is one) for moving the console to another computer.
#   ./scripts/export-data.sh [output.tar.gz]
# The archive holds your Discogs token and ntfy topic: move it by AirDrop or USB,
# never through git, and delete it once imported.
set -euo pipefail
cd ${0:A:h:h}
OUT=${1:-$HOME/Downloads/collector-console-transfer.tar.gz}
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/data"
# Consistent snapshot even while the server is running (WAL mode)
sqlite3 data/console.db ".backup '$STAGE/data/console.db'"
for d in covers; do [[ -d data/$d ]] && cp -R data/$d "$STAGE/data/"; done
FILES=(data)
if [[ -f .env ]]; then cp .env "$STAGE/.env"; FILES+=(.env); fi
tar -czf "$OUT" -C "$STAGE" "${FILES[@]}"
chmod 600 "$OUT"
echo "Wrote $OUT ($(du -h "$OUT" | cut -f1)). Contains secrets: AirDrop it, then delete it."
