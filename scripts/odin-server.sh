#!/bin/zsh
# Started by launchd — keeps the ODIN production server running in the background.
# launchd provides a bare PATH, so add the locations node and npm live in.
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
cd /Users/lanefishburn/Documents/Odin/app
exec npm run start
