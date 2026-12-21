#!/bin/sh
# Claude Code's subagents, read from its own files (undocumented: recheck if a Claude update empties the list).
#   scan.sh live <terminal>  the Claude session in that terminal, then its subagents (running, or ended in the last
#                            10 minutes) and the agents it started with `hc run`, which have a `terminal` and, if
#                            they're Claude, a `file`: one JSON line each
#   scan.sh past <terminal>  that session's 50 latest subagents
#   scan.sh shells <terminal>  that session's shells (shells.py)
#   scan.sh context <terminal>  what statusline.sh saved of that session's context, for the pane header
#   scan.sh show <file>      a transcript's last 300 steps, one JSON line each
root=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
# Raw `"type":"x"` only matches real entries: inside message text the quotes are escaped.
entries() { grep -E '"type":"(user|assistant)"' "$1"; }
steps='def summary: .description // .file_path // .command // .pattern // .query // .url // .prompt // ([.[] | strings] | first) // "";
  def plain: if type == "string" then . else [.[]? | .text? // empty] | join("\n") end;
  def steps: .type as $who | (.message.content | if type == "string" then [{type: "text", text: .}] else . end)[]
    | if .type == "tool_use" and .name == "SubagentHandback" then {kind: "text", who: "assistant", text: (.input.message // "" | tostring)[:8000]}
      elif .type == "tool_use" then {kind: "tool", id, name, text: (.input | summary | tostring)[:300]}
      elif .type == "tool_result" then {kind: "result", id: .tool_use_id, error: (.is_error == true), text: (if .is_error == true then (.content | plain)[:300] else "" end)}
      elif .type == "text" and (.text | test("\\A\\s*(<system-reminder>|\\z)") | not) then {kind: "text", who: $who, text: (.text | if $who == "user" then gsub("</?(pasted_content|hc)( [^>]*)?>"; "") | sub("\\A\\s+"; "") else . end)[:8000]}
      else empty end;'

if [ "$1" = show ]; then
  entries "$2" | tail -n 1000 | jq -cR "$steps"' fromjson? | steps?' | tail -n 300
  exit 0
fi

# describe <file> <session file> <past>: past ones are over, so an unfinished one counts as stopped.
describe() {
  file=$1 meta=${1%.jsonl}.meta.json
  [ -f "$file" ] && [ -f "$meta" ] || return 0
  # Its first message, not its first line: that can be an older one of the main session's.
  { entries "$file" | head -n 1; entries "$file" | tail -n 6; } | jq -cRn --arg file "$file" --argjson bytes "$(wc -c < "$file")" \
    --slurpfile session "$2" --slurpfile meta "$meta" --argjson past "$3" "$steps"'
    def ms: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601 * 1000;
    [inputs | fromjson?] as $all | $session[0] as $s | $meta[0] as $m | [$all[] | .timestamp // empty | ms] as $times
    | [$all[1:][] | steps?] as $steps | ($steps | last) as $last
    | (if $m.finished then "done" elif $past or ($last.text // "" | startswith("[Request interrupted")) then "stopped" else "running" end) as $state
    | select($times | length > 0)
    | select($past or (
        # An unfinished one from before this session was resumed died with the old process.
        ($state == "done" or ($times | max) >= ($s.startedAt // 0) - 1000)
        # shortcut: one that died without a trace looks like one in a long silent step, so 30 quiet minutes drops both; use a real end marker if Claude adds one.
        and ($times | max) > (now - (if $state == "running" then 1800 else 600 end)) * 1000))
    | {file: $file, bytes: $bytes, state: $state, title: ($m.description // "Subagent"), type: ($m.agentType // ""),
       model: ($m.model // "" | sub("^claude-"; "")), started: ($times | min), updated: ($times | max),
       step: ([$steps[] | select(.kind == "tool")] | last | if . then .name + " " + .text else "" end)}'
}

# session_of <terminal>: the file in sessions/ of the Claude it runs.
session_of() {
  info=$(hc get "$1" --json 2>/dev/null)
  leader=$(printf '%s' "$info" | jq -r '.foreground.pid // empty')
  [ -n "$leader" ] || return
  # A reopened session (`claude --resume` in a new tab) runs under the shell that started it, in its process group.
  for pid in "$leader" $(ps -axo pid=,pgid= | awk -v group="$leader" '$2 == group { print $1 }'); do
    if [ -f "$root/sessions/$pid.json" ]; then echo "$root/sessions/$pid.json"; return; fi
  done
  # A background session runs outside the terminal. Its status last changed at the very moment the terminal's did;
  # should that be changing right now, its name is the terminal's title.
  at=$(printf '%s' "$info" | jq 'select((.foreground.argv // []) | any(. == "claude" or endswith("/claude"))) | .status_ms // 0')
  [ -n "$at" ] || return
  title=$(printf '%s' "$info" | jq -r '.title // empty')
  for session in "$root"/sessions/*.json; do
    [ -f "$session" ] && kill -0 "$(basename "$session" .json)" 2>/dev/null || continue
    jq -r --argjson at "$at" --arg title "$title" --arg file "$session" 'select(.kind == "bg") | (.statusUpdatedAt == $at) as $same
      | select($same or ($title != "" and .name == $title)) | "\(if $same then 1 else 0 end) \(.updatedAt // 0) \($file)"' "$session"
  done | sort -k 1,1rn -k 2,2rn | head -n 1 | cut -d ' ' -f 3-
}

current=$(session_of "$2")
id=$([ -n "$current" ] && jq -r '.sessionId // empty' "$current")

if [ "$1" = context ]; then [ -z "$id" ] || cat "$HOME/.cache/claude-context/$id" 2>/dev/null; exit 0; fi

if [ "$1" = shells ]; then exec python3 "$(dirname "$0")/shells.py" list "$id"; fi

if [ "$1" = past ]; then
  [ -n "$id" ] || exit 0
  find "$root"/projects/*/"$id"/subagents -name 'agent-*.jsonl' -exec ls -t {} + 2>/dev/null | head -n 50 | while IFS= read -r file; do
    describe "$file" "$current" true
  done
  exit 0
fi

jq -cn --arg session "$id" '{session: $session}'

hc ls --json 2>/dev/null | jq -c --arg parent "$2" '.terminals[] | select(.parent == $parent and .state == "live" and .status)' | while IFS= read -r helper; do
  terminal=$(printf '%s' "$helper" | jq -r .address)
  session=$(session_of "$terminal")
  file= bytes=0
  if [ -f "$session" ]; then
    for found in "$root"/projects/*/"$(jq -r .sessionId "$session")".jsonl; do
      [ -f "$found" ] && file=$found bytes=$(wc -c < "$found")
    done
  else session=/dev/null; fi
  printf '%s' "$helper" | jq -c --arg file "$file" --argjson bytes "$bytes" --slurpfile session "$session" \
    '$session[0] as $s | {file: $file, bytes: $bytes, terminal: .address, state: (if .status == "working" then "running" else .status end),
      title: (.name // .title // .address), type: (.template // .agent // ""), model: "", started: ($s.startedAt // 0), updated: ($s.statusUpdatedAt // 0), step: ""}'
done

[ -n "$id" ] || exit 0
for dir in "$root"/projects/*/"$id"/subagents; do
  [ -d "$dir" ] || continue
  {
    find "$dir" -name 'agent-*.meta.json' -exec grep -LE '"finished": *true' {} + | sed 's/\.meta\.json$/.jsonl/'
    find "$dir" -name 'agent-*.jsonl' -mmin -10
  } | sort -u | while IFS= read -r file; do
    describe "$file" "$current" false
  done
done
