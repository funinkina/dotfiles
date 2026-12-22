// node test.mjs: runs scan.sh and shells.py on made-up Claude files.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, chmodSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "subagents-")), now = Date.now();
const scan = (...args) => execFileSync("sh", [join(import.meta.dirname, "scan.sh"), ...args], { encoding: "utf8", env: { ...process.env, HOME: root, CLAUDE_CONFIG_DIR: root, XDG_CACHE_HOME: join(root, "cache"), PATH: `${root}/bin:${process.env.PATH}` } })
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
    say("assistant", 40, tool("t2", "Bash", { command: "sleep 9", description: "Wait \"a bit\"" })).replace('"content"', '"model":"claude-haiku-5-5","content"'), '{"type":"assistant","half wri']);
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
  assert.deepEqual({ type, model, step }, { type: "Explore", model: "claude-haiku-5-5", step: 'Bash Wait "a bit"' });
  assert.equal(found.done.model, "haiku"); // no reply names it: as it was asked for
  assert.ok(Math.abs(started - (now - 60e3)) < 1001);
  // The sidebar's: the same, by session id, without the `hc run` ones.
  assert.deepEqual(scan("subs", "live").map((a) => [a.title, a.state]).sort(), Object.values(found).map((a) => [a.title, a.state]).sort());
  assert.deepEqual(scan("subs", "nobody"), []);

  // The session a terminal shows, and how many of its subagents and shells run.
  const ask = (...args) => execFileSync("sh", [join(import.meta.dirname, "scan.sh"), ...args], { encoding: "utf8", env: { ...process.env, HOME: root, CLAUDE_CONFIG_DIR: root, XDG_CACHE_HOME: join(root, "cache"), PATH: `${root}/bin:${process.env.PATH}` } });
  assert.deepEqual(["t2", "t1", "t3"].map((terminal) => ask("id", terminal)), ["other\n", "live\n", "\n"]);
  assert.deepEqual(["t1", "t3"].map((terminal) => ask("counts", terminal)), ["2 0\n", "0 0\n"]);

  // The notification's line: what is asked, else what was said last.
  const status = (state, msg) => writeFileSync(join(root, "bin", "hc"), readFileSync(join(root, "bin", "hc"), "utf8").replace(/"get t5"\) echo '\{(?:"status":\{[^}]*\},)?/, () => `"get t5") echo '{"status":${JSON.stringify({ state, msg })},`));
  const last = (state, msg, ...lines) => {
    status(state, msg); writeFileSync(join(root, "projects", "a b", "reopened.jsonl"), lines.join("\n") + "\n");
    return execFileSync("sh", [join(import.meta.dirname, "scan.sh"), "last", "t5"], { encoding: "utf8", env: { ...process.env, HOME: root, CLAUDE_CONFIG_DIR: root, PATH: `${root}/bin:${process.env.PATH}` } }).trim();
  };
  const text = (value) => say("assistant", 1, [{ type: "text", text: value }]), ok = say("user", 1, [{ type: "tool_result", tool_use_id: "q0", content: "ok" }]);
  assert.equal(last("done", undefined, start, text("Did it.\n\nresult: **Two** [files](x) changed\n")), "Two files changed");
  assert.equal(last("done", "Two files", start, text("Did it.")), "Two files");
  assert.equal(last("done", "Two files", start, text("Did it.\n\n- Want me to `push`?")), "Want me to push?");
  assert.equal(last("done", undefined, text("Old answer"), start), ""); // the answer isn't written yet
  assert.equal(last("blocked", "x", start, say("assistant", 2, tool("q0", "Read", {})), say("assistant", 1, tool("q1", "AskUserQuestion", { questions: [{ question: "Which?" }] })), ok), "Which?");
  assert.equal(last("blocked", undefined, start, say("assistant", 1, tool("q1", "Bash", { command: "rm x\ny", description: "Remove x" }))), "Allow Bash: Remove x");
  assert.equal(last("blocked", "Needs a login", start, text("Old")), "Needs a login");
  assert.equal(last("done", undefined, text("é".repeat(300))).length, 200);
  // The sidebar's is asked by session, with the terminal's report, and falls back to what the session was told.
  const about = (state, msg, ...lines) => { last(state, msg, ...lines); return ask("about", "reopened", JSON.stringify({ state, msg })); };
  const prompt = JSON.stringify({ type: "last-prompt", lastPrompt: "Do this\nand that" });
  assert.equal(about("working", undefined, prompt, start), "Do this\n");
  assert.equal(about("working", "Reading", prompt, start), "Reading\n");
  assert.equal(about("working", undefined, start), "\n");
  assert.equal(about("blocked", undefined, start, say("assistant", 1, tool("q1", "AskUserQuestion", { questions: [{ question: "Which?" }] }))), "Which?\n");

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

  // Shells: from the session's own transcript and its subagents', with their ends, read on from where the last read stopped.
  const main = join(root, "projects", "a b", "live.jsonl"), tasks = join(realpathSync(root), "tasks");
  mkdirSync(tasks);
  const call = (id, s, input, name = "Bash") => JSON.stringify({ type: "assistant", timestamp: at(s), message: { content: [{ type: "tool_use", id, name, input }] } });
  const result = (id, s, toolUseResult) => JSON.stringify({ type: "user", timestamp: at(s), message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, toolUseResult });
  const begun = (name) => ({ stdout: "", backgroundTaskId: name, backgroundOutputPath: join(tasks, `${name}.output`) });
  const told = (name, status, text) => `<task-notification>\n<task-id>${name}</task-id>\n<status>${status}</status>\n<summary>Background command "x" ${text}</summary>\n</task-notification>`;
  const queued = (s, content) => JSON.stringify({ type: "queue-operation", operation: "enqueue", timestamp: at(s), content });
  const add = (...lines) => appendFileSync(main, lines.join("\n") + "\n");
  const shells = () => scan("shells", "t1").slice(1).map((s) => [s.id, s.state, s.code, s.title]);
  for (const [name, text] of [["b1", "one\n"], ["b2", "\x1b[31mred\x1b[0m\r\n10%\r50%\rdone\n\ttab é"], ["b3", ""], ["b4", ""]]) writeFileSync(join(tasks, `${name}.output`), text);
  add(result("u0", 100, begun("b0")).replace(/"timestamp":"[^"]*"/, '"timestamp":"soon"'), '{"type":"user","timestamp":"x","toolUseResult":{"backgroundTaskId":"b0"},"message":{"content":["odd"]}}');
  add(call("u1", 100, { command: "make\nmore", description: "Build it" }), result("u1", 99, begun("b1")), call("u2", 90, { command: "sleep 9\nx" }), result("u2", 20, begun("b2")),
    call("u3", 80, { command: "serve" }), result("u3", 79, begun("b3")), call("u4", 70, { command: "tail -f x", description: "Watch" }, "Monitor"), result("u4", 69, { taskId: "b4", timeoutMs: 5, persistent: false }),
    call("u5", 60, { command: "gone" }), result("u5", 59, begun("b5")), queued(50, told("b1", "failed", "failed with exit code 2")), queued(49, told("b4", "", "event").replace(/<status>.*<\/status>/, "<event>hi</event>")));
  agent("live", "with-shell", [start, call("v1", 10, { command: "inner" }), result("v1", 9, begun("b6"))], { finished: true });
  const writer = spawn("sleep", ["60"], { stdio: ["ignore", openSync(join(tasks, "b2.output"), "a"), "ignore"] });
  try {
    assert.deepEqual(shells(), [["b2", "running", null, "sleep 9"], ["b6", "ended", null, "inner"], ["b5", "ended", null, "gone"], ["b4", "ended", null, "Watch"], ["b3", "ended", null, "serve"], ["b1", "error", 2, "Build it"]]);
    const [, b2, b6, b5] = scan("shells", "t1");
    assert.ok(Math.abs(b2.started - (now - 90e3)) < 5); // since the call, not since it was moved to the background
    assert.deepEqual([b2.ended, b2.file, b2.command, b6.subagent, b2.subagent, b5.file], [null, join(tasks, "b2.output"), "sleep 9\nx", true, false, ""]);
  } finally { writer.kill(); }
  // Read twice, as when both panels' scans overlap: nothing changes.
  const once = scan("shells", "t1"), cache = join(root, "cache/claude-shells/live.json");
  writeFileSync(cache, JSON.stringify({ ...JSON.parse(readFileSync(cache, "utf8")), files: {} }));
  assert.deepEqual(scan("shells", "t1"), once);
  // Later: one ends, one is stopped, one's result comes in a later read than its call. A half-written line waits.
  add(call("u7", 8, { command: "late", description: "Late" })); shells();
  const half = queued(5, told("b7", "completed", "completed (exit code 0)"));
  add(queued(7, told("b2", "completed", "completed (exit code 0)")), result("w", 6, { message: "Successfully stopped task: b3 (serve)", task_id: "b3", task_type: "local_bash" }), result("u7", 6, begun("b7")));
  appendFileSync(main, half.slice(0, 60));
  assert.deepEqual(shells().map((s) => s.slice(0, 3)), [["b7", "ended", null], ["b6", "ended", null], ["b5", "ended", null], ["b4", "ended", null], ["b3", "stopped", null], ["b2", "done", 0], ["b1", "error", 2]]);
  appendFileSync(main, half.slice(60) + "\n");
  assert.deepEqual(shells()[0], ["b7", "done", 0, "Late"]);
  assert.deepEqual(scan("shells", "t3"), [{ session: "" }]);
  const show = (file) => execFileSync("python3", [join(import.meta.dirname, "shells.py"), "show", file], { encoding: "utf8" });
  assert.equal(show(join(tasks, "b2.output")), "red\ndone\n\ttab é");
  writeFileSync(join(tasks, "b1.output"), "x".repeat(300) + "\n" + "0123456789\n".repeat(20000));
  assert.match(show(join(tasks, "b1.output")), /^… .*\n0123456789\n/);

  // Output is cut at the panel's width; tabs go to every eighth column, and an emoji stays whole.
  registerHooks({
    resolve: (name, ctx, next) => (["gpui-kit", "gpui-base", "herdr"].includes(name) ? { url: `stub:${name}`, shortCircuit: true } : next(name, ctx)),
    load: (url, ctx, next) => (url.startsWith("stub:") ? { format: "module", shortCircuit: true, source: "export class View {} export const appHome = () => ''; export const div = 0, svg = 0, v_flex = 0, h_flex = 0, ScrollHandle = 0, Scrollbar = 0, TextView = 0, VirtualListScrollHandle = 0, v_virtual_list = 0, focused = 0, exec = 0, theme = 0, window = 0, props = 0, run = 0, settings = 0, layout = 0, shared = 0;" } : next(url, { ...ctx, format: "module" })),
  });
  const { wrap, modelName } = await import("./main.js");
  assert.deepEqual(["claude-haiku-4-5-20251001", "claude-fable-5-2", "haiku", ""].map(modelName), ["Haiku 4.5", "Fable 5.2", "Haiku", ""]);
  assert.deepEqual(wrap("abcdef\n\na\tb\n12🙂45\n", 4), ["abcd", "ef", "", "a   ", "    ", "b", "12🙂4", "5"]);
  console.log("ok");
} finally { process.kill(-shell.pid); rmSync(root, { recursive: true, force: true }); }
