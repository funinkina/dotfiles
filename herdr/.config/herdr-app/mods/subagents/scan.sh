#!/bin/sh
# Claude Code's subagents, read from its own files (undocumented: recheck if a Claude update empties the list).
#   scan.sh live <terminal>  the Claude session in that terminal, then its subagents (running, or ended in the last
#                            10 minutes) and the agents it started with `hc run`, which have a `terminal` and, if
#                            they're Claude, a `file`: one JSON line each
#   scan.sh past <terminal>  that session's 50 latest subagents
#   scan.sh shells <terminal>  that session's shells (shells.py)
#   scan.sh id <terminal>    that session's id, for when the terminal's own program isn't Claude itself
#   scan.sh counts <terminal>  how many of its subagents and of its shells run: "<n> <n>", for the tab bar
#   scan.sh last <terminal>  what that session asks, or said last: one line, for the notification
#   scan.sh about <session id> <status>  for the sidebar: the line of `last`, or else what it was last told.
#                            <status> is the terminal's report as JSON, so nothing is asked of hc.
#   scan.sh subs <session id>  for the sidebar: that session's subagents as `live` lists them, without the `hc run` ones
#   scan.sh show <file>      a transcript's last 300 steps, one JSON line each
root=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
# Raw `"type":"x"` only matches real entries: inside message text the quotes are escaped.
entries() { grep -E '"type":"(user|assistant)"' "$@"; }
# The last $2 MB of file $1, from a 1 MB boundary. Not `tail -c`: on macOS it takes 100 ms on a 100 MB transcript.
ending() { [ -f "$1" ] || return 0; dd if="$1" bs=1048576 skip=$(( $(wc -c < "$1") / 1048576 > $2 ? $(wc -c < "$1") / 1048576 - $2 : 0 )) 2>/dev/null; }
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
       model: ([$all[].message.model? // empty | select(startswith("claude-"))] | last // $m.model // ""), started: ($times | min), updated: ($times | max),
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

if [ "$1" = about ]; then id=$2 status=$3
elif [ "$1" = subs ]; then id=$2 current=$(grep -lF "\"sessionId\":\"$2\"" "$root"/sessions/*.json 2>/dev/null | head -n 1); : "${current:=/dev/null}"
else
  current=$(session_of "$2")
  id=$([ -n "$current" ] && jq -r '.sessionId // empty' "$current")
fi

if [ "$1" = id ]; then echo "$id"; exit 0; fi

if [ "$1" = last ] || [ "$1" = about ]; then
  [ "$1" = about ] || status=$(hc get "$2" --json 2>/dev/null | jq -c '.status // {}')
  [ -n "$status" ] || status='{}'
  told= file=/dev/null
  for found in "$root"/projects/*/"${id:-none}".jsonl; do [ ! -f "$found" ] || file=$found; done
  # What it is doing now says enough for the sidebar, which asks often.
  if [ "$1" = about ] && printf '%s' "$status" | jq -e '.state == "working" and (.msg // "") != ""' >/dev/null; then file=/dev/null; fi
  # Only a transcript's end: a long session's is 100 MB.
  [ "$1" != about ] || told=$(ending "$file" 4 | grep '"type":"last-prompt"' | tail -n 1 | jq -r '.lastPrompt // ""')
  ending "$file" 4 | entries | tail -n 40 | jq -rRn --argjson status "$status" --arg told "$told" "$steps"'
    def line: gsub("\\[(?<text>[^\\]]*)\\]\\([^)]*\\)"; .text) | gsub("[*`]"; "") | sub("^[^\\p{L}\\p{N}]+"; "") | sub("^result: "; "")
      | if length > 200 then .[:199] + "…" else . end;
    [inputs | fromjson? | select(.isSidechain != true)] as $all
    # Asked: the last tool call without a result.
    | ([$all[] | .message.content | arrays[] | select(.type == "tool_result") | .tool_use_id]) as $answered
    | ([$all[] | .message.content | arrays[] | select(.type == "tool_use" and (.id | IN($answered[]) | not))] | last) as $call
    # Said: only when that is the last entry, or the transcript lags behind.
    | ($all | last | if .type == "assistant" then .message.content | plain else "" end | [splits("\n") | select(test("[\\p{L}\\p{N}]"))] | last // "") as $said
    | if $status.state == "blocked" and $call then
        if $call.name == "AskUserQuestion" then $call.input.questions[0].question
        elif $call.name == "ExitPlanMode" then "Its plan is ready for you"
        else "Allow \($call.name): \($call.input | summary | tostring | split("\n")[0])" end
      elif $status.state != "blocked" and ($said | test("\\?\\W*$")) then $said
      else $status.msg // $said end
    | if . == "" then $told | split("\n")[0] // "" else . end | line'
  exit 0
fi

if [ "$1" = shells ]; then exec python3 "$(dirname "$0")/shells.py" list "$id"; fi

if [ "$1" = past ]; then
  [ -n "$id" ] || exit 0
  find "$root"/projects/*/"$id"/subagents -name 'agent-*.jsonl' -exec ls -t {} + 2>/dev/null | head -n 50 | while IFS= read -r file; do
    describe "$file" "$current" true
  done
  exit 0
fi

live() {
  jq -cn --arg session "$id" '{session: $session}'

  hc ls --json 2>/dev/null | jq -c --arg parent "$1" '.terminals[] | select(.parent == $parent and .state == "live" and .status)' | while IFS= read -r helper; do
    terminal=$(printf '%s' "$helper" | jq -r .address)
    session=$(session_of "$terminal")
    file= bytes=0 model=
    if [ -f "$session" ]; then
      for found in "$root"/projects/*/"$(jq -r .sessionId "$session")".jsonl; do
        [ -f "$found" ] && file=$found bytes=$(wc -c < "$found") model=$(ending "$found" 1 | grep -oE '"model":"claude-[^"]*"' | tail -n 1 | cut -d '"' -f 4)
      done
    else session=/dev/null; fi
    printf '%s' "$helper" | jq -c --arg file "$file" --arg model "$model" --argjson bytes "$bytes" --slurpfile session "$session" \
      '$session[0] as $s | {file: $file, bytes: $bytes, terminal: .address, state: (if .status == "working" then "running" else .status end),
        title: (.name // .title // .address), type: (.template // .agent // ""), $model, started: ($s.startedAt // 0), updated: ($s.statusUpdatedAt // 0), step: ""}'
  done

  recent
}

# The session's subagents that run, or ended in the last 10 minutes.
recent() {
  [ -n "$id" ] || return 0
  for dir in "$root"/projects/*/"$id"/subagents; do
    [ -d "$dir" ] || continue
    {
      find "$dir" -name 'agent-*.meta.json' -exec grep -LE '"finished": *true' {} + | sed 's/\.meta\.json$/.jsonl/'
      find "$dir" -name 'agent-*.jsonl' -mmin -10
    } | sort -u | while IFS= read -r file; do
      describe "$file" "$current" false
    done
  done
}

if [ "$1" = subs ]; then recent; exit 0; fi

if [ "$1" = counts ]; then
  shells=$([ -z "$id" ] || python3 "$(dirname "$0")/shells.py" list "$id" | grep -c '"state": "running"')
  echo "$(live "$2" | grep -c '"state":"running"') ${shells:-0}"
  exit 0
fi

live "$2"
