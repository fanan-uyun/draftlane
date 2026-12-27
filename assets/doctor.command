#!/bin/zsh
set -eu
cd -- "${0:A:h}"
export PATH="$HOME/.n/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
node "$PWD/agent/draftlane.cjs" doctor
