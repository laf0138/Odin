#!/bin/zsh
# Double-click to publish ODIN to your own Tailscale network, so the iPhone can install it.
# Nothing here is reachable from the public internet: only devices signed into your tailnet.

ODIN_PROJECT=""
for candidate in "${0:A:h}" "$HOME/Documents/Odin/app"; do
  if [ -f "$candidate/package.json" ] && grep -q '"check:ballistics"' "$candidate/package.json" 2>/dev/null; then
    ODIN_PROJECT="$candidate"; break
  fi
done
if [ -z "$ODIN_PROJECT" ]; then
  clear
  echo "Could not find the ODIN project."
  echo
  echo "  Looked in: ${0:A:h}"
  echo "         and: $HOME/Documents/Odin/app"
  echo
  echo "If you moved the project, run the copy of this file inside its folder."
  echo; echo "Press any key to close."; read -k 1; exit 1
fi
cd "$ODIN_PROJECT" || exit 1
[ -n "$ODIN_CHECK_ONLY" ] && { echo "$ODIN_PROJECT"; exit 0; }

clear
echo "ODIN — share to iPhone over Tailscale"
echo "======================================"
echo "$ODIN_PROJECT"
echo

TS=/Applications/Tailscale.app/Contents/MacOS/Tailscale
if [ ! -x "$TS" ]; then
  if command -v tailscale >/dev/null 2>&1; then TS=$(command -v tailscale); else
    echo "Tailscale is not installed yet."
    echo
    echo "  1. Install Tailscale from the Mac App Store, and on the iPhone too."
    echo "  2. Sign BOTH devices into the same account."
    echo "  3. In the Tailscale admin console, turn on DNS -> HTTPS Certificates."
    echo "  4. Run this file again."
    echo
    echo "Press any key to close."; read -k 1; exit 1
  fi
fi

if ! "$TS" status >/dev/null 2>&1; then
  echo "Tailscale is installed but not signed in. Open Tailscale, log in, then run this again."
  echo; echo "Press any key to close."; read -k 1; exit 1
fi

# Build if source is newer than the last build.
if [ ! -f dist/server/BUILD_ID ] || [ -n "$(find app public package.json -type f -newer dist/server/BUILD_ID 2>/dev/null | head -1)" ]; then
  echo "Building the current code..."
  npm run build || { echo; echo "Build failed. Press any key to close."; read -k 1; exit 1; }
  echo
  # Restart the background service so it picks up the new build.
  launchctl kickstart -k "gui/$(id -u)/com.odin.ballistics" >/dev/null 2>&1 || true
fi

# If the background service is already serving port 3000, use it.
# Otherwise start a foreground server and keep this window open.
SERVICE_RUNNING=false
if curl -s -o /dev/null -m 2 http://localhost:3000/; then
  SERVICE_RUNNING=true
fi

SERVER_PID=""
if [ "$SERVICE_RUNNING" = false ]; then
  echo "Starting the server on port 3000..."
  npm run start >/tmp/odin-server.log 2>&1 &
  SERVER_PID=$!
  for i in $(seq 1 40); do
    curl -s -o /dev/null http://localhost:3000/ && break
    sleep 1
  done
fi

cleanup() {
  echo; echo "Stopping..."
  "$TS" serve --https=443 off >/dev/null 2>&1
  [ -n "$SERVER_PID" ] && kill $SERVER_PID 2>/dev/null
  exit 0
}
trap cleanup INT TERM

echo "Publishing to your tailnet..."
"$TS" serve --bg --https=443 http://localhost:3000 >/dev/null 2>&1

URL=$("$TS" status --json 2>/dev/null | /usr/bin/python3 -c "
import json,sys
try:
    d=json.load(sys.stdin); n=d['Self']['DNSName'].rstrip('.')
    print('https://'+n if n else '')
except Exception: print('')
")

echo
echo "--------------------------------------------------------------"
if [ -n "$URL" ]; then
  echo "  On the iPhone, open Safari and go to:"
  echo
  echo "      $URL"
  echo
  echo "  Then: Share button -> Add to Home Screen."
else
  echo "  Published. Run 'tailscale serve status' to see the URL."
fi
echo "--------------------------------------------------------------"
echo
if [ "$SERVICE_RUNNING" = true ]; then
  echo "  The background service is running — this window can be closed."
  echo "  The iPhone will stay connected as long as the iMac is on."
else
  echo "  Leave this window open while you use it on the iPhone."
  echo "  Control-C to stop."
  echo
  wait $SERVER_PID
fi
