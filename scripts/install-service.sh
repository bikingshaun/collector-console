#!/bin/zsh
# Install Collector Console as a launchd daemon on this Mac (run from the repo).
#   ./scripts/install-service.sh
# Starts at boot before anyone logs in, runs as you (not root), restarts if it
# crashes. launchd daemons are not subject to macOS Local Network privacy, so the
# Roon connection works without a prompt.
set -euo pipefail

APP_DIR=${0:A:h:h}
LABEL=local.collectorconsole
PLIST=/Library/LaunchDaemons/$LABEL.plist

# DRY_RUN=1 writes the plist to a temp file and checks it, without sudo or launchctl.
DRY_RUN=${DRY_RUN:-0}
if [[ $DRY_RUN != 1 && $EUID -ne 0 ]]; then
  exec sudo "$0" "$@"   # sudo sets SUDO_USER to you
fi
if [[ $DRY_RUN == 1 ]]; then
  RUN_AS=$USER
  PLIST=$(mktemp -t collector-console).plist
else
  RUN_AS=${SUDO_USER:?run this as your normal user; it asks for sudo itself}
fi
HOME_DIR=$(dscl . -read /Users/$RUN_AS NFSHomeDirectory | awk '{print $2}')
LOG_DIR=$HOME_DIR/Library/Logs/collectorconsole

NODE=""
for c in /opt/homebrew/opt/node@24/bin/node /opt/homebrew/bin/node /usr/local/opt/node@24/bin/node /usr/local/bin/node; do
  [[ -x $c ]] && { NODE=$c; break; }
done
[[ -n $NODE ]] || { echo "Node not found. Install it first: brew install node@24"; exit 1; }
[[ -f $APP_DIR/dist/server/index.js ]] || { echo "No build found. Run: npm ci && npm run build"; exit 1; }
[[ -f $APP_DIR/.env ]] || { echo "No .env in $APP_DIR (copy it over from the old machine)"; exit 1; }

if [[ $DRY_RUN != 1 ]]; then
  mkdir -p "$LOG_DIR"
  chown "$RUN_AS" "$LOG_DIR"
fi

cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>UserName</key><string>$RUN_AS</string>
  <key>WorkingDirectory</key><string>$APP_DIR</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$APP_DIR/dist/server/index.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NODE_ENV</key><string>production</string>
    <key>HOME</key><string>$HOME_DIR</string>
    <key>PATH</key><string>${NODE:h}:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG_DIR/console.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/console.err.log</string>
</dict>
</plist>
PLIST
plutil -lint "$PLIST" >/dev/null
if [[ $DRY_RUN == 1 ]]; then
  echo "Dry run OK: $PLIST"; cat "$PLIST"; exit 0
fi
chmod 644 "$PLIST"
chown root:wheel "$PLIST"

# Rotate the logs: keep 5 files of up to 5 MB each.
cat > /etc/newsyslog.d/collector-console.conf <<CONF
# logfilename                         [owner:group]   mode count size(KB) when flags
$LOG_DIR/console.log                  $RUN_AS:staff   644  5     5000     *    NJ
$LOG_DIR/console.err.log              $RUN_AS:staff   644  5     5000     *    NJ
CONF

launchctl bootout system/$LABEL 2>/dev/null || true
launchctl bootstrap system "$PLIST"
launchctl enable system/$LABEL
launchctl kickstart -k system/$LABEL

sleep 3
if curl -fsS -o /dev/null http://127.0.0.1:4390/api/status; then
  echo "Collector Console is running on http://127.0.0.1:4390 (logs: $LOG_DIR)"
else
  echo "Service installed but not answering yet. Check $LOG_DIR/console.err.log"
fi
