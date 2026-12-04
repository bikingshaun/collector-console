#!/bin/zsh
# Package data/ and .env for moving the console to another Mac.
#   ./scripts/export-data.sh [output.tar.gz]
# The archive holds the Discogs token, the ntfy topic and the Roon pairing token:
# move it by AirDrop or USB, never through git, and delete it once imported.
set -euo pipefail
cd ${0:A:h:h}
OUT=${1:-$HOME/Downloads/collector-console-transfer.tar.gz}
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/data"
# Consistent snapshot even while the server is running (WAL mode)
sqlite3 data/console.db ".backup '$STAGE/data/console.db'"
for d in covers roon-images; do [[ -d data/$d ]] && cp -R data/$d "$STAGE/data/"; done
[[ -f data/roon-state.json ]] && cp data/roon-state.json "$STAGE/data/"
cp .env "$STAGE/.env"
tar -czf "$OUT" -C "$STAGE" .env data
chmod 600 "$OUT"
echo "Wrote $OUT ($(du -h "$OUT" | cut -f1)). Contains secrets: AirDrop it, then delete it."
