#!/usr/bin/env bash
# Build `Bottega.app` — a Dock-able bundle that runs *this working tree*.
#
# The bundle holds no copy of the app. Its entry point is one line that imports
# `desktop/main/main.js` from the absolute path this script was run in, so editing a
# file and relaunching is the whole edit-run loop — the same relationship the
# `bottega` command has with `src/`, and the reason this is worth doing at all
# instead of packaging a release.
#
# What it *does* hold is Electron, cloned from `node_modules` with `cp -c`: on
# APFS that is a copy-on-write clone, so a 250 MB runtime costs no disk and no
# time. It has to be a real copy rather than a symlink because macOS decides an
# app's name, icon and Dock identity from the bundle its executable really lives
# in — point a wrapper at Electron and the Dock will say "Electron".
#
#     bash build/make-app.sh            # then drag build/Bottega.app to the Dock
#     bash build/make-app.sh --install  # or put it in ~/Applications, replacing the last one
#
# Since the bundle runs the working tree, a change to bottega needs only a
# relaunch; rebuilding is for a new Electron, a new icon, or a moved checkout.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
project="$(cd "$here/../.." && pwd)"
electron="$project/node_modules/electron/dist/Electron.app"
target="$here/Bottega.app"

[ -d "$electron" ] || { echo "electron is not installed — run: pnpm install" >&2; exit 1; }
[ -f "$here/icon.icns" ] || { echo "icon.icns missing — run: bash build/make-icns.sh" >&2; exit 1; }

rm -rf "$target"
# -c clones on APFS: instant, and the bytes are shared until something writes.
cp -Rc "$electron" "$target" 2>/dev/null || cp -R "$electron" "$target"

# Electron runs `Contents/Resources/app` in preference to its own default app.
app="$target/Contents/Resources/app"
mkdir -p "$app"
cat > "$app/package.json" <<JSON
{ "name": "Bottega", "version": "0.3.11", "main": "loader.js", "type": "module" }
JSON
cat > "$app/loader.js" <<JS
// The whole bundle. Everything else lives in the working tree, which is the
// point: this file names it, and nothing here is a copy of it.
import "$project/desktop/main/main.js";
JS

cp "$here/icon.icns" "$target/Contents/Resources/icon.icns"
rm -f "$target/Contents/Resources/electron.icns"

plist="$target/Contents/Info.plist"
set_key() { /usr/libexec/PlistBuddy -c "Set :$1 $2" "$plist" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :$1 string $2" "$plist"; }
set_key CFBundleName Bottega
set_key CFBundleDisplayName Bottega
set_key CFBundleExecutable Bottega
set_key CFBundleIdentifier io.github.botiverse.bottega
set_key CFBundleIconFile icon
set_key CFBundleShortVersionString 0.1.0
mv "$target/Contents/MacOS/Electron" "$target/Contents/MacOS/Bottega"

# A modified bundle fails its own signature check, and on Apple Silicon that is
# fatal rather than cosmetic. Ad-hoc is enough for something that never leaves
# this machine.
codesign --force --sign - --deep "$target" >/dev/null 2>&1 || echo "note: could not re-sign; the app may refuse to open" >&2

echo "wrote $target"
echo "it runs $project/desktop/main/main.js — edit, relaunch, no rebuild"
if [ "${1:-}" = "--install" ]; then
	installed="$HOME/Applications/Bottega.app"
	mkdir -p "$HOME/Applications"
	# Quit the copy that is running, or the move leaves it holding deleted files.
	osascript -e 'tell application "Bottega" to quit' >/dev/null 2>&1 || true
	rm -rf "$installed"
	mv "$target" "$installed"
	echo "installed $installed"
fi
