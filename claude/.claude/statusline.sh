#!/usr/bin/env bash
# Claude Code status line: reads session JSON on stdin, prints two rows.
# Row 1: model / effort / dir / pr / agent
# Row 2: context % / tokens / rate limits
# Schema: https://code.claude.com/docs/en/statusline
set -uo pipefail
export LC_ALL=C

input=$(cat)
printf '%s\n' "$input" >> /tmp/statusline-inputs.jsonl # TEMP: capture for subagent-view probe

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
]))
' 2>/dev/null
  fi
}

DEFAULTS=("?" "" "false" "$PWD" 0 0 0 200000 0 0 0 0 "" "" "" "")
F=("${DEFAULTS[@]}")
n=0
while IFS= read -r line; do F[$n]=$line; n=$((n + 1)); done < <(printf '%s' "$input" | read_fields)

((n >= 16)) || F=("${DEFAULTS[@]}")

model=${F[0]} effort=${F[1]} fast=${F[2]} dir=${F[3]}
pct=${F[4]} tin=${F[5]} tout=${F[6]} ctxmax=${F[7]}
cost=${F[8]} durms=${F[9]} added=${F[10]} removed=${F[11]}
rl5=${F[12]} rl7=${F[13]} agent=${F[14]} pr=${F[15]}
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
  ((filled > 10)) && filled=10
  (($1 >= 60)) && bg=$'\033[30;43m'
  (($1 >= 85)) && bg=$'\033[30;41m'
  local pad=$(((10 - ${#lbl}) / 2)) txt
  txt=$(printf '%*s%s%*s' "$pad" '' "$lbl" $((10 - pad - ${#lbl})) '')
  printf '%s%s%s%s%s' "$bg" "${txt:0:filled}" $'\033[37;48;5;238m' "${txt:filled}" "$R"
}

heat() { ((  $1 >= 85 )) && printf '%s' "$RED" || { (( $1 >= 60 )) && printf '%s' "$YEL" || printf '%s' "$GRN"; }; }

cols=${COLUMNS:-100}
sep="${D} · ${R}"

# ---------- row 1 ----------
l1="${MAG}${model}${R}"
[[ -n $effort ]]      && l1+="${D}:${effort}${R}"
[[ $fast == true ]]   && l1+=" ${YEL}⚡${R}"
TILDE="~"
l1+="  ${BLU}${dir/#$HOME/$TILDE}${R}"

[[ -n $pr ]]    && l1+="  ${CYN}#${pr}${R}"
[[ -n $agent ]] && l1+="  ${D}[${agent}]${R}"

# ---------- row 2 ----------
hot=$(heat "$pct")
l2="${hot}${pct}%${R}"
l2+="${sep}${CYN}$(human "$tin")${R}${D}/$(human "$ctxmax")${R}"

if ((cols >= 100)); then
  [[ -n $rl5 ]] && l2+="${sep}${D}5h${R} $(line "${rl5%%.*}")"
  [[ -n $rl7 ]] && l2+="${sep}${D}7d${R} $(line "${rl7%%.*}")"
fi

printf '%s\n%s\n' "$l1" "$l2"
