#!/bin/sh
# Runs inside the server container (see docker-compose.yml), from the synced
# release folder. One pass = take the release that is in /srv/release, run it,
# and leave when a different complete release has arrived. The container
# starts this script again straight away, so the newer copy of this script and
# of the server take over.
#
# A release is only ever used once every file in its MANIFEST has arrived with
# the right checksum, so a half-synced folder is never run.

REL=${BOULTON_RELEASE:-/srv/release}
APP=${BOULTON_RUNTIME:-/srv/app}

complete() { [ -f "$REL/MANIFEST" ] && (cd "$REL" && sha256sum -c MANIFEST >/dev/null 2>&1); }
mark() { sha256sum "$REL/MANIFEST" 2>/dev/null | cut -d' ' -f1; }

until complete; do echo "[release] waiting for a complete release to arrive"; sleep 5; done
NOW=$(mark)
echo "[release] using release $NOW ($(cat "$REL/VERSION" 2>/dev/null))"

# a private copy, so later syncing can't change files under the running server
mkdir -p "$APP"
find "$APP" -mindepth 1 -maxdepth 1 -name 'live-*' ! -name "live-$NOW" -exec rm -rf {} +
LIVE="$APP/live-$NOW"
if [ ! -d "$LIVE" ]; then
  mkdir -p "$LIVE.tmp" && cp -r "$REL/server" "$REL/web" "$LIVE.tmp/" && mv "$LIVE.tmp" "$LIVE" || exit 1
fi

# the server's libraries: installed once per package-lock, then reused
LOCK=$(sha256sum "$LIVE/server/package-lock.json" | cut -d' ' -f1)
MODS="$APP/modules-$LOCK"
if [ ! -d "$MODS/node_modules" ]; then
  echo "[release] installing libraries"
  mkdir -p "$MODS.tmp" && cp "$LIVE/server/package.json" "$LIVE/server/package-lock.json" "$MODS.tmp/" \
    && (cd "$MODS.tmp" && npm ci --omit=dev --no-audit --no-fund) && mv "$MODS.tmp" "$MODS" || { echo "[release] install failed"; sleep 20; exit 1; }
  find "$APP" -mindepth 1 -maxdepth 1 -name 'modules-*' ! -name "modules-$LOCK" -exec rm -rf {} +
fi
[ -e "$LIVE/server/node_modules" ] || ln -s "$MODS/node_modules" "$LIVE/server/node_modules"

cd "$LIVE/server" || exit 1
BOULTON_RELEASE_VERSION="$(cat "$REL/VERSION" 2>/dev/null)" BOULTON_STATIC_DIR="$LIVE/web" node --import tsx src/index.ts &
PID=$!
trap 'kill $PID 2>/dev/null; exit 0' TERM INT

while kill -0 $PID 2>/dev/null; do
  sleep 5
  if [ "$(mark)" != "$NOW" ] && complete; then
    echo "[release] a newer release has arrived, restarting"
    kill $PID; wait $PID 2>/dev/null
    exit 0
  fi
done
echo "[release] the server stopped by itself"
sleep 3
exit 1
