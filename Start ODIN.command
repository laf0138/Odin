#!/bin/zsh
# Double-click this file in Finder to launch ODIN Ballistics Lab.
# It builds only when the source is newer than the last build, then serves the app
# and opens it in your browser. Close the Terminal window to stop the server.

# Find the project rather than assuming this file sits in it, since a copy of this script on
# the Desktop or the Dock would otherwise try to build whatever directory it landed in.
# ${0:A:h} is the real directory of this file with symlinks resolved.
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
  echo "If you moved the project, open its folder and run the copy of this file that lives"
  echo "inside it. Nothing has been changed."
  echo; echo "Press any key to close."; read -k 1; exit 1
fi
cd "$ODIN_PROJECT" || exit 1
[ -n "$ODIN_CHECK_ONLY" ] && { echo "$ODIN_PROJECT"; exit 0; }

clear
echo "ODIN Ballistics Lab"
echo "-------------------"
echo "$ODIN_PROJECT"
echo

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
