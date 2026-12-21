"""Claude Code's background shells, read from its own files (undocumented: recheck if a Claude update empties the list).

  shells.py list <session>  the session, then its running and 50 latest ended shells, one JSON line each
  shells.py show <file>     the end of a shell's output as plain text
"""
import glob
import json
import os
import re
import subprocess
import sys
from datetime import datetime

ROOT = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
CACHE = os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"), "claude-shells")
MOST = 50
TAIL = 200_000  # bytes
# How a shell's end is told. Escaped, as it is in the raw line; a Monitor's events have no <status>.
END = re.compile(r"<task-id>(\w+)</task-id>(?:(?!</task-notification>).)*?<status>(\w+)</status>(?:(?!</task-notification>).)*?(?:\(exit code (\d+)\)|exit code (\d+)|</task-notification>)")
STATES = {"completed": "done", "failed": "error"}  # the rest: stopped


def ms(stamp):
    return int(datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp() * 1000)


def note(entry, path, shells):
    """Adds what one line tells: a shell's start, or its end."""
    kind, result, at = entry.get("type"), entry.get("toolUseResult"), entry.get("timestamp")
    if not at or kind not in ("user", "queue-operation", "attachment"):
        return
    at = ms(at)
    if isinstance(result, dict):
        content = (entry.get("message") or {}).get("content")
        tool = content[0].get("tool_use_id") if isinstance(content, list) and content else None
        name = result.get("backgroundTaskId") or (result.get("taskId") if "timeoutMs" in result else None)
        if name and tool:
            # A part can be read twice, by scans that overlap: what is known of the shell stays.
            shells.setdefault(name, {"id": name, "tool": tool, "started": at, "file": result.get("backgroundOutputPath") or "", "by": path})
        elif result.get("task_type") == "local_bash" and result.get("task_id") in shells:
            shells[result["task_id"]].update(state="stopped", ended=at)
        return
    for name, status, *codes in END.findall(json.dumps(entry, ensure_ascii=False)):
        if name in shells and "ended" not in shells[name]:
            shells[name].update(state=STATES.get(status, "stopped"), code=next((int(c) for c in codes if c), None), ended=at)


def read(path, offset, shells):
    """Adds what a transcript says of shells from `offset` on; returns where to go on from."""
    with open(path, "rb") as f:
        f.seek(offset)
        data = f.read()
    data = data[:data.rfind(b"\n") + 1]  # not a line still being written
    for line in data.split(b"\n"):
        started = b'"backgroundTaskId":"' in line or b'"taskId":"' in line
        if not (started or b"</task-id>" in line or b'"task_type":"local_bash"' in line):
            continue
        try:
            note(json.loads(line), path, shells)
        except (ValueError, TypeError, AttributeError, KeyError):
            continue  # not a shape known here: one odd line mustn't hide every shell
    # The command is in the call, before the result: maybe in a part read earlier, so in all of the file.
    wanted = [s for s in shells.values() if s["by"] == path and "command" not in s]
    if wanted:
        with open(path, "rb") as f:
            whole = f.read()
        for shell in wanted:
            shell["command"] = shell["title"] = ""
            for found in re.finditer(re.escape(b'"id":"' + shell["tool"].encode() + b'"'), whole):
                line = whole[whole.rfind(b"\n", 0, found.start()) + 1:whole.find(b"\n", found.start())]
                call, at = call_in(line, shell["tool"])
                if call:
                    shell["command"] = str(call.get("command") or call.get("ws") or "")[:4000]
                    shell["title"] = str(call.get("description") or "")
                    shell["started"] = at  # one moved to the background had run for a while
                    break
    return offset + len(data)


def call_in(line, tool):
    try:
        entry = json.loads(line)
        return next(c["input"] for c in entry["message"]["content"] if c.get("type") == "tool_use" and c.get("id") == tool), ms(entry["timestamp"])
    except (ValueError, KeyError, TypeError, StopIteration, AttributeError):
        return None, None


def written(files):
    """Those of `files` that a process still writes to."""
    if not files:
        return set()
    try:
        out = subprocess.run(["lsof", "-nPw", "-Fan", "--", *files], capture_output=True, text=True).stdout
    except FileNotFoundError:
        return set(files)
    found, access = set(), ""
    for field in out.split("\n"):
        if field[:1] == "a":
            access = field[1:]
        elif field[:1] == "n" and access.strip() in ("w", "u"):
            found.add(field[1:])
    return found


def shells_of(session):
    # The session's own last: it can tell the end of a subagent's shell.
    paths = glob.glob(f"{ROOT}/projects/*/{session}/subagents/**/*.jsonl", recursive=True) + glob.glob(f"{ROOT}/projects/*/{session}.jsonl")
    # Transcripts grow to 100 MB and this runs every second or two: only what is new is read.
    cache = f"{CACHE}/{session}.json"
    try:
        with open(cache) as f:
            known = json.load(f)
    except (OSError, ValueError):
        known = {"files": {}, "shells": {}}
    offsets, shells, before = known["files"], known["shells"], json.dumps(known)
    for path in paths:
        offset = offsets.get(path, 0)
        size = os.path.getsize(path)
        if size != offset:
            offsets[path] = read(path, offset if size > offset else 0, shells)
    if json.dumps(known) != before:
        os.makedirs(CACHE, mode=0o700, exist_ok=True)
        with open(f"{cache}.{os.getpid()}", "w", opener=lambda p, flags: os.open(p, flags, 0o600)) as f:
            json.dump(known, f)
        os.replace(f.name, cache)

    tasks = next((os.path.dirname(s["file"]) for s in shells.values() if s["file"]), None)
    for shell in shells.values():
        # A Monitor's result doesn't name its file.
        if not shell["file"] and tasks:
            shell["file"] = f"{tasks}/{shell['id']}.output"
        shell["real"] = os.path.realpath(shell["file"]) if os.path.isfile(shell["file"]) else None
    live = written([s["real"] for s in shells.values() if s["real"] and "ended" not in s])
    rows = []
    for shell in shells.values():
        real = shell["real"]
        info = os.stat(real) if real else None
        running = "ended" not in shell and real in live
        rows.append({"id": shell["id"], "file": real or "", "bytes": info.st_size if info else 0,
                     # One that ended without a word, with Claude itself or a restart.
                     "state": "running" if running else shell.get("state", "ended"), "code": shell.get("code"),
                     "title": shell["title"] or shell["command"].split("\n")[0][:200] or shell["id"], "command": shell["command"],
                     "subagent": "/subagents/" in shell["by"], "started": shell["started"],
                     "ended": None if running else shell.get("ended") or (int(info.st_mtime * 1000) if info else shell["started"])})
    rows.sort(key=lambda s: (s["state"] != "running", -s["started"]))
    return rows[:max(MOST, sum(s["state"] == "running" for s in rows))]


def plain(data, cut):
    """Output as a terminal would leave it: no colors, and of a line redrawn in place, its last state."""
    text = data.decode("utf-8", "replace")
    if cut:
        text = text[text.find("\n") + 1:]
    text = re.sub(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_()][0-9A-B]?", "", text).replace("\r\n", "\n")
    text = "\n".join(line.rstrip("\r").rsplit("\r", 1)[-1] for line in text.split("\n"))
    return re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", text)


if __name__ == "__main__":
    if sys.argv[1] == "show":
        with open(sys.argv[2], "rb") as f:
            size = f.seek(0, 2)
            f.seek(max(0, size - TAIL))
            sys.stdout.buffer.write((("… (only the end is here)\n" if size > TAIL else "") + plain(f.read(), size > TAIL)).encode())
    else:
        print(json.dumps({"session": sys.argv[2]}))
        for row in shells_of(sys.argv[2]) if sys.argv[2] else []:
            print(json.dumps(row))
