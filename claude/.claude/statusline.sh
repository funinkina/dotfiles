#!/usr/bin/env bash
# Claude Code status line: reads session JSON on stdin, prints two rows.
# Row 1: model / effort / dir / pr / agent
# Row 2: context % / tokens / rate limits (not in Herdr, whose sidebar and pane header show them)
# Schema: https://code.claude.com/docs/en/statusline
set -uo pipefail
export LC_ALL=C

input=$(cat)

# Field extraction: jq when available, python3 otherwise (python3 is the only
# hard dependency this script assumes -- a missing jq used to silently fall
# through to the hardcoded defaults below and freeze the whole status line).
read_fields() {
  if command -v jq >/dev/null 2>&1; then
    jq -r '
      [ .model.display_name                              // "?"
      , .effort.level                                    // ""
      , (.fast_mode                                      // false | tostring)
      , (.workspace.current_dir // .cwd                  // "")
      , (.context_window.used_percentage      // 0 | floor | tostring)
      , (.context_window.total_input_tokens   // 0 | floor | tostring)
      , (.context_window.total_output_tokens  // 0 | floor | tostring)
      , (.context_window.context_window_size  // 200000 | floor | tostring)
      , (.cost.total_cost_usd                 // 0 | tostring)
      , (.cost.total_duration_ms              // 0 | floor | tostring)
      , (.cost.total_lines_added              // 0 | floor | tostring)
      , (.cost.total_lines_removed            // 0 | floor | tostring)
      , (.rate_limits.five_hour.used_percentage  // "" | tostring)
      , (.rate_limits.seven_day.used_percentage  // "" | tostring)
      , .agent.name                                      // ""
      , (.pr.number                              // "" | tostring)
      , (.rate_limits.five_hour.resets_at        // "" | tostring)
      , (.rate_limits.seven_day.resets_at        // "" | tostring)
      , (.prompt_cache.warm                      // "" | tostring)
      , (.prompt_cache.expires_at                // "" | tostring)
      , (.exceeds_200k_tokens                    // false | tostring)
      , .session_id                                      // ""
      , .workspace.project_dir                           // ""
      ] | .[]' 2>/dev/null
  else
    python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(1)
def g(*path, default=None):
    c = d
    for k in path:
        if not isinstance(c, dict):
            return default
        c = c.get(k)
        if c is None:
            return default
    return c
def i(*path, default=0):
    try:
        return int(float(g(*path, default=default)))
    except (TypeError, ValueError):
        return default
print("\n".join([
    str(g("model", "display_name", default="?")),
    str(g("effort", "level", default="")),
    "true" if g("fast_mode", default=False) else "false",
    str(g("workspace", "current_dir") or g("cwd", default="")),
    str(i("context_window", "used_percentage")),
    str(i("context_window", "total_input_tokens")),
    str(i("context_window", "total_output_tokens")),
    str(i("context_window", "context_window_size", default=200000)),
    str(g("cost", "total_cost_usd", default=0)),
    str(i("cost", "total_duration_ms")),
    str(i("cost", "total_lines_added")),
    str(i("cost", "total_lines_removed")),
    str(g("rate_limits", "five_hour", "used_percentage", default="")),
    str(g("rate_limits", "seven_day", "used_percentage", default="")),
    str(g("agent", "name", default="")),
    str(g("pr", "number", default="")),
    str(g("rate_limits", "five_hour", "resets_at", default="")),
    str(g("rate_limits", "seven_day", "resets_at", default="")),
    str(g("prompt_cache", "warm", default="")).lower(),
    str(g("prompt_cache", "expires_at", default="")),
    "true" if g("exceeds_200k_tokens", default=False) else "false",
    str(g("session_id", default="")),
    str(g("workspace", "project_dir", default="")),
]))
' 2>/dev/null
  fi
}

DEFAULTS=("?" "" "false" "$PWD" 0 0 0 200000 0 0 0 0 "" "" "" "" "" "" "" "" false "" "")
F=("${DEFAULTS[@]}")
n=0
while IFS= read -r line; do F[$n]=$line; n=$((n + 1)); done < <(printf '%s' "$input" | read_fields)

((n >= 23)) || F=("${DEFAULTS[@]}")

model=${F[0]} effort=${F[1]} fast=${F[2]} dir=${F[3]}
pct=${F[4]} tin=${F[5]} tout=${F[6]} ctxmax=${F[7]}
cost=${F[8]} durms=${F[9]} added=${F[10]} removed=${F[11]}
rl5=${F[12]} rl7=${F[13]} agent=${F[14]} pr=${F[15]}
rs5=${F[16]} rs7=${F[17]} cwarm=${F[18]} cexp=${F[19]} big=${F[20]} session=${F[21]} home=${F[22]}
now=$(date +%s)
[[ -n $dir ]] || dir=$PWD

R=$'\033[0m'  D=$'\033[2m'
MAG=$'\033[1;35m' BLU=$'\033[1;34m' GRN=$'\033[32m' YEL=$'\033[33m' RED=$'\033[31m' CYN=$'\033[36m'

human() { # tokens -> 842 / 56.2k / 200k / 1M
  local n=$1 whole frac unit
  if   ((n >= 1000000)); then whole=$((n/1000000)) frac=$(((n%1000000)/100000)) unit=M
  elif ((n >= 1000));    then whole=$((n/1000))    frac=$(((n%1000)/100))       unit=k
  else printf '%d' "$n"; return; fi
  ((frac == 0)) && printf '%d%s' "$whole" "$unit" || printf '%d.%d%s' "$whole" "$frac" "$unit"
}

line() { # pct -> 10-cell bar drawn with backgrounds, label centered on top
  local lbl="$1%" filled=$((($1+5)/10)) bg=$'\033[30;42m'
  [[ -z $1 ]] && lbl='--' filled=0 # no rate-limit data yet (before first response)
  ((filled > 10)) && filled=10
  ((${1:-0} >= 60)) && bg=$'\033[30;43m'
  ((${1:-0} >= 85)) && bg=$'\033[30;41m'
  local pad=$(((10 - ${#lbl}) / 2)) txt
  txt=$(printf '%*s%s%*s' "$pad" '' "$lbl" $((10 - pad - ${#lbl})) '')
  printf '%s%s%s%s%s' "$bg" "${txt:0:filled}" $'\033[37;48;5;238m' "${txt:filled}" "$R"
}

left() { # epoch -> time until it: 42m / 2h14m / 3d4h
  local s=$(($1 - now))
  ((s < 0)) && s=0
  if   ((s >= 86400)); then printf '%dd%dh' $((s/86400)) $(((s%86400)/3600))
  elif ((s >= 3600));  then printf '%dh%dm' $((s/3600)) $(((s%3600)/60))
  else printf '%dm' $(((s+59)/60)); fi
}

heat() { ((  $1 >= 85 )) && printf '%s' "$RED" || { (( $1 >= 60 )) && printf '%s' "$YEL" || printf '%s' "$GRN"; }; }

sep="${D} · ${R}"

# Save the limits for Herdr's sidebar. Each session only knows them as of its own last reply,
# so the later reset wins, then the higher use.
# shortcut: if Anthropic lowers use mid-window, the old figure stays until the reset; store a timestamp if that matters.
limits=$HOME/.cache/claude-limits
if [[ -n $rl5$rl7 ]] && mkdir -p "${limits%/*}"; then
  # Fable's weekly limit isn't in the status line input, only in Claude's own (undocumented) cache.
  fable=$(jq -r '.cachedUsageUtilization.utilization.limits[]? | select(.scope.model.display_name == "Fable")
    | "Fable \(.percent) \(.resets_at[:19] + "Z" | fromdateiso8601)"' "$HOME/.claude.json" 2>/dev/null)
  { printf '5h %s %s\n7d %s %s\n%s\n' "$rl5" "$rs5" "$rl7" "$rs7" "$fable"; cat "$limits" 2>/dev/null || true; } |
    awk 'NF == 3 && (!($1 in r) || $3 > r[$1] || ($3 == r[$1] && $2 > u[$1])) { u[$1] = $2; r[$1] = $3 }
      END { for (w in r) print w, u[w], r[w] }' > "$limits.$$" && mv "$limits.$$" "$limits"
fi

# ---------- row 1 ----------
l1="${MAG}${model}${R}"
[[ -n $effort ]]      && l1+="${D}:${effort}${R}"
[[ $fast == true ]]   && l1+=" ${YEL}⚡${R}"
TILDE="~"
# Herdr's pane header has the folder the session started in.
[[ -n ${HC_TERMINAL_ID:-} && $dir == "$home" ]] || l1+="  ${BLU}${dir/#$HOME/$TILDE}${R}"

[[ -n $pr ]]    && l1+="  ${CYN}#${pr}${R}"
[[ -n $agent ]] && l1+="  ${D}[${agent}]${R}"

# Herdr's pane header shows the session's context and cache, and its sidebar the limits. Saved by session: a
# background one's HC_TERMINAL_ID is the terminal Claude's daemon started in, not the one that shows it.
if [[ -n ${HC_TERMINAL_ID:-} ]]; then
  ctx=$HOME/.cache/claude-context
  [[ -z $cexp || $cwarm == true ]] || cexp=0
  [[ -n $session ]] && mkdir -p "$ctx" && printf '%s %s %s %s %s\n' "$pct" "$tin" "$ctxmax" "$big" "${cexp:--}" > "$ctx/$session.$$" &&
    mv "$ctx/$session.$$" "$ctx/$session"
  printf '%s\n' "$l1"
  exit
fi

# ---------- row 2 ----------
hot=$(heat "$pct")
l2="${hot}${pct}%${R}"
l2+="${sep}${CYN}$(human "$tin")${R}${D}/$(human "$ctxmax")${R}"
[[ $big == true ]] && l2+=" ${YEL}›200k${R}" # past 200k: long-context pricing

l2+="${sep}${D}5h${R} $(line "${rl5%%.*}")"
[[ -n $rs5 ]] && ((${rl5%%.*}+0 >= 85)) && l2+=" ${D}↻$(left "${rs5%%.*}")${R}"
l2+="${sep}${D}7d${R} $(line "${rl7%%.*}")"
[[ -n $rs7 ]] && ((${rl7%%.*}+0 >= 85)) && l2+=" ${D}↻$(left "${rs7%%.*}")${R}"

# prompt cache: time until it goes cold (next message then re-sends the whole context)
if [[ -n $cexp ]]; then
  if [[ $cwarm == true ]] && ((${cexp%%.*} > now)); then
    cc=$D; ((${cexp%%.*} - now < 300)) && cc=$YEL
    l2+="${sep}${cc}cache $(left "${cexp%%.*}")${R}"
  else
    l2+="${sep}${YEL}cache cold${R}"
  fi
fi

printf '%s\n%s\n' "$l1" "$l2"
