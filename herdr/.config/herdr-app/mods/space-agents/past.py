"""Claude Code's past sessions, read from its own files (undocumented: recheck if a Claude update empties the list).

  past.py <stamp>  a stamp line, then one JSON line per session: { id, cwd, title, at (seconds), running }.
                   Nothing at all when the stamp is still <stamp>. `running`: in the background, so it may be
                   in a terminal; one open in a terminal of its own isn't listed.
"""
import glob
import json
import os
import re
import sys
import zlib
from datetime import datetime

ROOT = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
CACHE = os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"), "claude-past.json")
MOST = 200  # the latest files: a long history isn't listed whole
TAIL = 400_000  # bytes: the title and the last message are near the end, but not always
TITLE = re.compile(rb'^\{"type":"(custom|ai)-title".*$', re.M)
SAID = re.compile(rb'^.*"type":"(?:user|assistant)".*$', re.M)
AT = re.compile(rb'"timestamp":"([^"]*)"')


def alive(pid):
    try:
        os.kill(int(pid), 0)
    except PermissionError:
        return True
    except (OSError, ValueError):
        return False
    return True


def live():
    """Session id -> kind, of the sessions whose Claude still runs."""
    found = {}
    for path in glob.glob(f"{ROOT}/sessions/*.json"):
        if alive(os.path.basename(path)[:-5]):
            try:
                with open(path) as f:
                    session = json.load(f)
                found[session["sessionId"]] = session.get("kind")
            except (OSError, ValueError, KeyError):
                pass
    return found


def last(pattern, end, path, wanted=lambda line: True):
    """The last wanted match in the file's end, else in all of it."""
    def find(data):
        found = None
        for match in pattern.finditer(data):
            if wanted(match.group(0)):
                found = match.group(0)
        return found
    found = find(end)
    if not found and os.path.getsize(path) > len(end):
        with open(path, "rb") as f:
            found = find(f.read())
    return found


def record(path):
    """What a transcript says of its session, or None for one with no title or message."""
    with open(path, "rb") as f:
        start = f.read(100_000)
        f.seek(max(0, os.path.getsize(path) - TAIL))
        end = f.read()
    cwd = re.search(rb'"cwd":("[^"]*")', start)
    # No title: a script's (`claude -p`), or one that ended before it began.
    title, said = last(TITLE, end, path), last(SAID, end, path, AT.search)
    if not (cwd and title and said):
        return None
    title = json.loads(title)
    if title["type"] == "ai-title":  # a name the person gave wins, wherever it is in the end
        named = [json.loads(m.group(0)) for m in TITLE.finditer(end) if m.group(1) == b"custom"]
        title = named[-1] if named else title
    stamp = AT.findall(said)[-1].decode()
    at = int(datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp())
    return {"cwd": json.loads(cwd.group(1)), "title": title.get("customTitle") or title.get("aiTitle"), "at": at}


def main(known):
    running = live()
    files = []
    for path in glob.glob(f"{ROOT}/projects/*/*.jsonl"):
        try:
            info = os.stat(path)
        except OSError:
            continue
        files.append((info.st_mtime, info.st_size, path, os.path.basename(path)[:-6]))
    # The running ones are written to all the time, so they don't count for the stamp.
    stamp = str(zlib.crc32(repr((sorted(running.items(), key=str), sorted(f for f in files if f[3] not in running))).encode()))
    if stamp == known:
        return
    print(stamp)
    try:
        with open(CACHE) as f:
            cache = json.load(f)
    except (OSError, ValueError):
        cache = {}
    kept = {}
    for mtime, size, path, session in sorted(files, reverse=True)[:MOST]:
        kind = running.get(session)
        if session in running and kind != "bg":
            continue
        entry = cache.get(path)
        if not entry or entry[:2] != [mtime, size]:
            try:
                entry = [mtime, size, record(path)]
            except (OSError, ValueError, KeyError):
                continue
        kept[path] = entry
        found = entry[2]
        # The folder it was started in, which is where it can be resumed. A deleted one (a worktree) can't.
        if found and found["title"] and os.path.isdir(found["cwd"]):
            print(json.dumps({"id": session, **found, "running": kind == "bg"}))
    if kept != cache:
        os.makedirs(os.path.dirname(CACHE), exist_ok=True)
        with open(f"{CACHE}.{os.getpid()}", "w") as f:
            json.dump(kept, f)
        os.replace(f.name, CACHE)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "")
