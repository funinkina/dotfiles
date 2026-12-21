// node test.mjs: runs scan.sh on made-up Claude files.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "subagents-")), now = Date.now();
const scan = (...args) => execFileSync("sh", [join(import.meta.dirname, "scan.sh"), ...args], { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: root, PATH: `${root}/bin:${process.env.PATH}` } })
  .split("\n").filter(Boolean).map((line) => JSON.parse(line));
const at = (s) => new Date(now - s * 1000).toISOString();
const say = (type, s, content) => JSON.stringify({ type, timestamp: at(s), message: { content } });
const tool = (id, name, input) => [{ type: "tool_use", id, name, input }];
const dirs = {};
const session = (pid, id, kind = "interactive", more = {}) => {
  mkdirSync(join(root, "sessions"), { recursive: true });
  writeFileSync(join(root, "sessions", `${pid}.json`), JSON.stringify({ sessionId: id, kind, name: `name ${id}`, startedAt: now - 3600e3, ...more }));
  mkdirSync(dirs[id] = join(root, "projects", "a b", id, "subagents"), { recursive: true });
};
const agent = (id, name, lines, meta = {}) => {
  writeFileSync(join(dirs[id], `agent-${name}.jsonl`), lines.join("\n") + "\n");
  writeFileSync(join(dirs[id], `agent-${name}.meta.json`), JSON.stringify({ description: name, agentType: "Explore", model: "haiku", ...meta }));
};

// A shell with a child, in a process group of their own, as in the tab of a reopened session.
const shell = spawn("sh", ["-c", "sleep 60 & echo $!; wait"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
const under = Number(await new Promise((done) => shell.stdout.once("data", done)));

try {
  session(process.pid, "live"); session(process.ppid, "other", "bg"); session(999999999, "dead", "bg");
  session(under, "reopened");
  const start = say("user", 60, "\n<pasted_content id=\"1\">\n<hc from=\"t1\">Do it</hc>");
  agent("live", "running", [JSON.stringify({ type: "attachment", timestamp: at(900), attachment: { type: "queued_command" } }), start, say("user", 59, "<system-reminder>\nnoise\n\nmore</system-reminder>"), say("user", 58, [{ type: "text", text: null }]), say("assistant", 50, tool("t1", "Read", { file_path: "/x" })), say("user", 49, [{ type: "tool_result", tool_use_id: "t1", content: "nope", is_error: true }]),
    say("assistant", 40, tool("t2", "Bash", { command: "sleep 9", description: "Wait \"a bit\"" })), '{"type":"assistant","half wri']);
  agent("live", "done", [start, say("assistant", 30, tool("t1", "SubagentHandback", { message: "All good" }))], { finished: true });
  agent("live", "stopped", [start, say("user", 20, [{ type: "text", text: "[Request interrupted by user for tool use]" }])]);
  agent("live", "long-done", [say("user", 5000, "Do it"), say("assistant", 4000, "ok")], { finished: true });
  agent("live", "before-resume", [say("user", 9000, "Do it"), say("assistant", 8000, tool("t1", "Read", { file_path: "/x" }))]);
  agent("live", "silent", [say("user", 3000, "Do it"), say("assistant", 2000, tool("t1", "Read", { file_path: "/x" }))]);
  agent("other", "elsewhere", [start]);
  agent("dead", "orphan", [start]);

  // A stand-in `hc`: one Claude helper, one other agent, one of another session, two ordinary terminals.
  mkdirSync(join(root, "bin"));
  const terminal = { state: "live", status: "working", agent: "claude-code" };
  const listed = { terminals: [{ ...terminal, address: "t8", parent: "t1", name: "helper", template: "reviewer" }, { ...terminal, address: "t9", parent: "t1", status: "done", agent: "pi" }, { ...terminal, address: "t7", parent: "t2" }, { ...terminal, address: "t1" }] };
  writeFileSync(join(root, "bin", "hc"), `#!/bin/sh\ncase "$1 $2" in "ls --json") echo '${JSON.stringify(listed)}';; "get t1"|"get t8") echo '{"foreground":{"pid":${process.pid}}}';; "get t5") echo '{"title":"name other","foreground":{"pid":${shell.pid},"argv":["fish","-lic","command $argv","fish","claude","--resume","x"]}}';; "get t6") echo '{"title":"not named yet","status_ms":5,"foreground":{"pid":1,"argv":["claude"]}}';; "get t2") echo '{"title":"name other","foreground":{"pid":1,"argv":["claude"]}}';; "get t4") echo '{"title":"name other","foreground":{"pid":1,"argv":["fish"]}}';; "get t3") echo '{"title":"name dead","foreground":{"pid":1,"argv":["claude"]}}';; *) echo '{"foreground":null}';; esac\n`);
  chmodSync(join(root, "bin", "hc"), 0o755);
  writeFileSync(join(root, "projects", "a b", "live.jsonl"), start + "\n");
  const helpers = scan("live", "t1").filter((a) => a.terminal);
  assert.deepEqual(helpers.map((a) => [a.terminal, a.title, a.state, a.type, a.file.split("/").pop()]), [["t8", "helper", "running", "reviewer", "live.jsonl"], ["t9", "t9", "done", "pi", ""]]);

  // A background session is found by its name in the terminal's title; a dead one isn't, nor one a shell's leftover title names.
  const titles = (...args) => scan(...args).map((a) => a.title ?? `session ${a.session}`);
  assert.deepEqual(titles("live", "t2"), ["session other", "t7", "elsewhere"]);
  assert.deepEqual(titles("live", "t3"), ["session "]);
  assert.deepEqual(titles("live", "t4"), ["session "]);
  assert.deepEqual(titles("past", "t3"), []);
  // A reopened one is the shell's child. A background one whose name isn't the title yet: by when its status changed.
  assert.deepEqual(titles("live", "t5"), ["session reopened"]);
  assert.deepEqual(titles("live", "t6"), ["session "]);
  session(process.ppid, "other", "bg", { statusUpdatedAt: 5 });
  assert.deepEqual(titles("live", "t6"), ["session other", "elsewhere"]);

  const found = Object.fromEntries(scan("live", "t1").slice(1).filter((a) => !a.terminal).map((a) => [a.title, a]));
  assert.deepEqual(Object.fromEntries(Object.entries(found).map(([k, a]) => [k, a.state])), { running: "running", done: "done", stopped: "stopped" });
  const { type, model, step, started } = found.running;
  assert.deepEqual({ type, model, step }, { type: "Explore", model: "haiku", step: 'Bash Wait "a bit"' });
  assert.ok(Math.abs(started - (now - 60e3)) < 1001);

  // History: this session only, nothing still "running".
  const past = Object.fromEntries(scan("past", "t1").map((a) => [a.title, a]));
  assert.deepEqual(Object.fromEntries(Object.entries(past).map(([k, a]) => [k, a.state])),
    { running: "stopped", done: "done", stopped: "stopped", "long-done": "done", "before-resume": "stopped", silent: "stopped" });

  assert.deepEqual(scan("show", found.running.file), [
    { kind: "text", who: "user", text: "Do it" },
    { kind: "tool", id: "t1", name: "Read", text: "/x" }, { kind: "result", id: "t1", error: true, text: "nope" },
    { kind: "tool", id: "t2", name: "Bash", text: 'Wait "a bit"' },
  ]);
  assert.equal(scan("show", found.done.file).at(-1).text, "All good");
  console.log("ok");
} finally { process.kill(-shell.pid); rmSync(root, { recursive: true, force: true }); }
