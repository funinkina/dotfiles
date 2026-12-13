#!/bin/sh
# Builds ~/Applications/ClaudeNotifier.app: a terminal-notifier copy whose bundle icon is Claude's,
# since macOS only takes a notification's icon from the sending app's bundle. Rerun after brew upgrades.
set -eu
src="$(brew --prefix terminal-notifier)/terminal-notifier.app"
app="$HOME/Applications/ClaudeNotifier.app"
png="$(dirname "$(readlink -f "$0")")/claude-icon.png"
tmp=$(mktemp -d)

mkdir -p "$HOME/Applications"
rm -rf "$app"
cp -R "$src" "$app"

mkdir "$tmp/Clawd.iconset"
for s in 16 32 128 256 512; do
  sips -z $s $s "$png" --out "$tmp/Clawd.iconset/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$png" --out "$tmp/Clawd.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$tmp/Clawd.iconset" -o "$app/Contents/Resources/Clawd.icns"
rm -f "$app/Contents/Resources/Terminal.icns"

p="$app/Contents/Info.plist"
plutil -replace CFBundleIconFile -string Clawd "$p"
plutil -replace CFBundleIdentifier -string com.aryank.claude-notifier "$p"
plutil -replace CFBundleName -string "Claude Code" "$p"
rm -rf "$app/Contents/Resources/en.lproj"

codesign --force --deep -s - "$app"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
rm -rf "$tmp"
killall NotificationCenter 2>/dev/null || true  # it caches app icons
echo "built $app"
