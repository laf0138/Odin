#!/bin/zsh
# Double-click this file in Finder to launch ODIN Ballistics Lab.
# It builds only when the source is newer than the last build, then serves the app
# and opens it in your browser. Close the Terminal window to stop the server.

cd "$(dirname "$0")" || exit 1
clear
echo "ODIN Ballistics Lab"
echo "-------------------"

if [ ! -d node_modules ]; then
  echo "First run: installing dependencies (a few minutes)..."
  npm install || { echo; echo "Install failed. Press any key to close."; read -k 1; exit 1; }
fi

NEWEST_SOURCE=$(find app public package.json -type f -newer dist/server/BUILD_ID 2>/dev/null | head -1)
if [ ! -f dist/server/BUILD_ID ] || [ -n "$NEWEST_SOURCE" ]; then
  echo "Building..."
  npm run build || { echo; echo "Build failed. Press any key to close."; read -k 1; exit 1; }
else
  echo "Build is current, skipping."
fi

echo
echo "Starting server. Leave this window open."
echo "Opening http://localhost:3000"
echo "Press Control-C to stop."
echo

( sleep 3; open http://localhost:3000 ) &
npm run start
