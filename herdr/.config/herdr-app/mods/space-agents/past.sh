#!/bin/sh
# Claude Code's past sessions, read from its own files (undocumented: recheck if a Claude update empties the list).
#   past.sh <stamp>  a stamp line, then one JSON line per session: { id, cwd, title, at (seconds), running }.
#                    Nothing at all when the stamp is still <stamp>. `running`: in the background, so it may be
#                    in a terminal; one open in a terminal of its own isn't listed.
root=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
cd "$root/projects" 2>/dev/null || exit 0

live=$(for session in "$root"/sessions/*.json; do
  [ -f "$session" ] && kill -0 "$(basename "$session" .json)" 2>/dev/null && jq -r '"\(.sessionId) \(.kind)"' "$session"
done)
# The running ones are written to all the time, so they don't count for the stamp.
ids=$(printf '%s\n' "$live" | cut -d ' ' -f 1 | grep . || echo none)
stamp=$({ printf '%s\n' "$live"; ls -l ./*/*.jsonl 2>/dev/null | grep -vF "$ids"; } | cksum | tr ' ' -)
[ "$stamp" = "$1" ] && exit 0
echo "$stamp"

# The title and the last message are near the end, but not always: then the whole file is searched.
last() { tail -c 400000 "$1" | grep -aE "$2" | tail -n 1 | grep . || grep -aE "$2" "$1" | tail -n 1; }

# shortcut: the 200 latest files, so a long history isn't read again whenever one changes; cache per file if that's too few.
ls -t ./*/*.jsonl 2>/dev/null | head -n 200 | while IFS= read -r file; do
  id=$(basename "$file" .jsonl) running=false
  case $(printf '%s\n' "$live" | grep -F "$id") in *' bg') running=true ;; ?*) continue ;; esac
  # The folder it was started in, which is where it can be resumed. A deleted one (a worktree) can't.
  cwd=$(head -c 100000 "$file" | grep -aoE '"cwd":"[^"]*"' | head -n 1)
  dir=${cwd#'"cwd":"'}
  [ -n "$cwd" ] && [ -d "${dir%'"'}" ] || continue
  # No title: a script's (`claude -p`), or one that ended before it began.
  title=$(last "$file" '^\{"type":"(custom|ai)-title"')
  case $title in *'"ai-title"'*) named=$(tail -c 400000 "$file" | grep -aE '^\{"type":"custom-title"' | tail -n 1); title=${named:-$title} ;; esac
  [ -n "$title" ] || continue
  at=$(last "$file" '"type":"(user|assistant)".*"timestamp":"|"timestamp":".*"type":"(user|assistant)"' | grep -aoE '"timestamp":"[^"]*"' | tail -n 1)
  [ -n "$at" ] && printf '{"id":"%s",%s,"record":%s,%s,"running":%s}\n' "$id" "$cwd" "$title" "$at" "$running"
done | jq -cR 'fromjson? | {id, cwd, title: (.record.customTitle // .record.aiTitle), at: (.timestamp | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601), running}'
