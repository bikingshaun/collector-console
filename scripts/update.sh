#!/bin/zsh
# Pull the latest code, rebuild, restart the service.  ./scripts/update.sh
set -euo pipefail
cd ${0:A:h:h}
export PATH=/opt/homebrew/opt/node@24/bin:$PATH
git pull --ff-only
npm ci
npm run build
sudo launchctl kickstart -k system/local.collectorconsole
sleep 3
curl -fsS -o /dev/null http://127.0.0.1:4390/api/status && echo "Updated and running." || echo "Not answering yet; see ~/Library/Logs/collectorconsole/console.err.log"
