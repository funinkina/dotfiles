#!/bin/sh
# Claude Code's subagents, read from its own files (undocumented: recheck if a Claude update empties the list).
#   scan.sh              one JSON line per subagent of a live session (running, or ended in the last 10 minutes)
#                        and per agent started with `hc run`, which has a `terminal` and, if it's Claude, a `file`
#   scan.sh show <file>  a transcript's last 300 steps, one JSON line each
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

hc ls --json 2>/dev/null | jq -c '.terminals[] | select(.parent and .state == "live" and .status)' | while IFS= read -r helper; do
  terminal=$(printf '%s' "$helper" | jq -r .address)
  session=$root/sessions/$(hc get "$terminal" --json 2>/dev/null | jq -r '.foreground.pid // "none"').json
  file= bytes=0
  if [ -f "$session" ]; then
    for found in "$root"/projects/*/"$(jq -r .sessionId "$session")".jsonl; do
      [ -f "$found" ] && file=$found bytes=$(wc -c < "$found")
    done
  else session=/dev/null; fi
  printf '%s' "$helper" | jq -c --arg file "$file" --argjson bytes "$bytes" --slurpfile session "$session" \
    '$session[0] as $s | {file: $file, bytes: $bytes, terminal: .address, state: (if .status == "working" then "running" else .status end), session: "",
      title: (.name // .title // .address), type: (.template // .agent // ""), model: "", started: ($s.startedAt // 0), updated: ($s.statusUpdatedAt // 0), step: ""}'
done

for session in "$root"/sessions/*.json; do
  [ -f "$session" ] && kill -0 "$(basename "$session" .json)" 2>/dev/null || continue
  id=$(jq -r '.sessionId // empty' "$session")
  for dir in "$root"/projects/*/"${id:-none}"/subagents; do
    [ -d "$dir" ] || continue
    {
      find "$dir" -name 'agent-*.meta.json' -exec grep -LE '"finished": *true' {} + | sed 's/\.meta\.json$/.jsonl/'
      find "$dir" -name 'agent-*.jsonl' -mmin -10
    } | sort -u | while IFS= read -r file; do
      meta=${file%.jsonl}.meta.json
      [ -f "$file" ] && [ -f "$meta" ] || continue
      { head -n 1 "$file"; entries "$file" | tail -n 6; } | jq -cRn --arg file "$file" --argjson bytes "$(wc -c < "$file")" \
        --slurpfile session "$session" --slurpfile meta "$meta" "$steps"'
        def ms: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601 * 1000;
        [inputs | fromjson?] as $all | $session[0] as $s | $meta[0] as $m | [$all[] | .timestamp // empty | ms] as $times
        | [$all[1:][] | steps?] as $steps | ($steps | last) as $last
        | (if $m.finished then "done" elif ($last.text // "" | startswith("[Request interrupted")) then "stopped" else "running" end) as $state
        | select($times | length > 0)
        # An unfinished one from before this session was resumed died with the old process.
        | select($state == "done" or ($times | max) >= ($s.startedAt // 0) - 1000)
        # shortcut: one that died without a trace looks like one in a long silent step, so 30 quiet minutes hides both; use a real end marker if Claude adds one.
        | select($state != "running" or ($times | max) > (now - 1800) * 1000)
        | select($state == "running" or ($times | max) > (now - 600) * 1000)
        | {file: $file, bytes: $bytes, state: $state, session: ($s.name // ""), title: ($m.description // "Subagent"), type: ($m.agentType // ""),
           model: ($m.model // "" | sub("^claude-"; "")), started: ($times | min), updated: ($times | max),
           step: ([$steps[] | select(.kind == "tool")] | last | if . then .name + " " + .text else "" end)}'
    done
  done
done
