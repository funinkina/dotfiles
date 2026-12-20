#!/bin/sh
# Stop hook: notify with the session name (/rename title, else the auto title); click focuses Ghostty.
# Herdr posts its own alerts for the agents in its terminals.
[ -z "$HC_TERMINAL_ID" ] || exit 0
in=$(cat)
t=$(printf '%s' "$in" | jq -r .transcript_path)
dir=$(printf '%s' "$in" | jq -r '.cwd | split("/") | last')
sid=$(printf '%s' "$in" | jq -r .session_id)
# Raw `"type":"x"` only matches real entries: inside message text the quotes are escaped.
title() { grep -h "\"type\":\"$1\"" "$t" 2>/dev/null | tail -1 | jq -r ".$2 // empty"; }
name=$(title custom-title customTitle)
[ -n "$name" ] || name=$(title ai-title aiTitle)
exec ~/Applications/ClaudeNotifier.app/Contents/MacOS/terminal-notifier \
  -title "${name:-$dir}" -subtitle "$dir" -message 'Response done' \
  -sound Glass -group "claude-$sid" -activate com.mitchellh.ghostty
