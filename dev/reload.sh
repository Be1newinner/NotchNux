#!/usr/bin/env bash
#
# Install NotchNux and restart it in the running GNOME Shell, without logging out.
#
#   dev/reload.sh --setup    once, then log out and back in
#   dev/reload.sh            after each change
#   dev/reload.sh --remove   take the helper away again
#
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEV_UUID="notchnux-dev@local"
DEV_DIR="$HOME/.local/share/gnome-shell/extensions/$DEV_UUID"
BUILDS="${XDG_CACHE_HOME:-$HOME/.cache}/notchnux-dev"

# gnome-extensions refuses extensions the shell hasn't seen yet, so edit the
# list of enabled ones directly.
set_enabled() {
    python3 - "$DEV_UUID" "$1" <<'PY'
import ast, subprocess, sys
uuid, on = sys.argv[1], sys.argv[2] == 'on'
key = ['org.gnome.shell', 'enabled-extensions']
raw = subprocess.check_output(['gsettings', 'get', *key], text=True).strip()
cur = ast.literal_eval(raw.removeprefix('@as '))
new = [u for u in cur if u != uuid] + ([uuid] if on else [])
if new != cur:
    subprocess.check_call(['gsettings', 'set', *key, str(new)])
PY
}

case "${1:-}" in
--setup)
    install -Dm644 "$ROOT/dev/reload-extension/metadata.json" "$DEV_DIR/metadata.json"
    install -Dm644 "$ROOT/dev/reload-extension/extension.js" "$DEV_DIR/extension.js"
    set_enabled on
    echo "Live reload is set up. Log out and back in once, then run dev/reload.sh after each change."
    exit ;;
--remove)
    set_enabled off
    rm -rf "$DEV_DIR" "$BUILDS"
    echo "Live reload is removed."
    exit ;;
"") ;;
*)
    echo "usage: dev/reload.sh [--setup | --remove]" >&2
    exit 2 ;;
esac

python3 "$ROOT/dev/make-light.py"
"$ROOT/install.sh" >/dev/null

# A folder of its own per build, so the shell sees modules it hasn't loaded.
# GType names must be unique per process. GJS builds them from the folder and
# file name, so rename the folders; explicit names get a suffix.
BUILD="$(date +%s%N)"
mkdir -p "$BUILDS/$BUILD"
cp -r "$ROOT/extension.js" "$ROOT/src" "$BUILDS/$BUILD/"
find "$BUILDS/$BUILD" -name '*.js' -exec \
    sed -i -E "s/GTypeName: *('[^']*'|[A-Za-z_]+)/GTypeName: \1 + '_$BUILD'/;
        /(from|import) '\./ { s#/src/#/src_$BUILD/#; s#/(helpers|tabs)/#/\1_$BUILD/# }" {} +
for d in src/helpers src/tabs src; do
    mv "$BUILDS/$BUILD/$d" "$BUILDS/$BUILD/${d}_$BUILD"
done

if ! OUT="$(gdbus call --session --timeout 20 --dest org.gnome.Shell \
        --object-path /programs/adityasah/NotchNuxDev \
        --method programs.adityasah.NotchNuxDev.Reload "$BUILD" 2>&1)"; then
    rm -rf "${BUILDS:?}/$BUILD"
    if [[ "$OUT" == *UnknownMethod* || "$OUT" == *"does not exist"* ]]; then
        echo "Live reload isn't running. Run dev/reload.sh --setup, then log out and back in." >&2
    else
        printf 'Reload failed; the previous version is still running.\n%b\n' "$OUT" >&2
    fi
    exit 1
fi
# The running build stays (its helper scripts are started from there).
find "$BUILDS" -mindepth 1 -maxdepth 1 -type d ! -name "$BUILD" -exec rm -rf {} +
echo "NotchNux reloaded."
