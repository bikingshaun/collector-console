#!/bin/zsh
# Stop and remove the launchd daemon. Leaves the code and data/ in place.
set -euo pipefail
LABEL=local.collectorconsole
sudo launchctl bootout system/$LABEL 2>/dev/null || true
sudo rm -f /Library/LaunchDaemons/$LABEL.plist /etc/newsyslog.d/$LABEL.conf
echo "Collector Console service removed."
