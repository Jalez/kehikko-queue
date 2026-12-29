#!/bin/bash
# Service entry point, adapted from Jalez/kehikko dev/bee-browser-tests.sh.
set -Eeuo pipefail
trap 'exit 17' ERR
export PATH=/usr/local/bin:/usr/bin:/bin
[[ "$1" =~ ^[0-9a-f]{40}$ ]]
unset DISPLAY WAYLAND_DISPLAY
export HOME=/tmp/home TMPDIR=/tmp/scratch KEHIKOT_SCRATCH_PORTS=/tmp/ports
mkdir -p "$HOME" "$TMPDIR" /tmp/ports /tmp/shots
git config --global --add url.https://github.com/.insteadOf git@github.com:
git config --global --add url.https://github.com/.insteadOf ssh://git@github.com/
git init -q /tmp/src
cd /tmp/src
git remote add origin https://github.com/Jalez/kehikko.git
git fetch -q origin '+refs/heads/*:refs/remotes/origin/*'
git checkout -q --detach "$1"
[[ "$(git rev-parse HEAD)" == "$1" ]]
[[ -n "$(git for-each-ref --count=1 --contains HEAD refs/remotes/origin/)" ]]
bun install --frozen-lockfile
node_modules/.bin/playwright-core install chromium webkit
mapfile -t FILES < <(grep -lE "spawn.*dev/[^'\"]*\.mjs|from ['\"]playwright|import\(['\"]playwright|from ['\"]\./browser-gate" test/*.test.ts 2>/dev/null | sort)
# The behaviour suite's screens tier (`@world:screens` features), named as bun runs a file that is not a *.test.ts.
! grep -lq '^@world:screens' behaviour/features/*.feature 2>/dev/null || FILES+=(./behaviour/features.behaviour.ts)
[ "${#FILES[@]}" -gt 0 ] || { echo "bee: no browser tests in this checkout"; exit 17; }
export KEHIKOT_BROWSER_TESTS=1 KEHIKOT_BEHAVIOUR_WORLDS=screens KEEP=1 SHOTS=/tmp/shots
bun test "${FILES[@]}" 2>&1 | tee /tmp/run.log
grep -qE '^ *[1-9][0-9]* pass$' /tmp/run.log || { echo "No browser test passed"; exit 17; }
