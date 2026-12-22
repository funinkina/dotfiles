// node test.mjs: what the statusline saves in Herdr, as the header reads it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const el = new Proxy(() => el, { get: (_t, k) => (k === "when" ? (on, then) => (on && then(el), el) : k === "children" ? (list) => (drawn.push(...list), el) : el) });
globalThis.el = el; globalThis.drawn = [];
const stubs = { "gpui-kit": "export class View {} export const div = el, svg = el, image = el;", "gpui-base": "export const h_flex = el;",
  herdr: "export const run = null, spaces = () => [], theme = () => ({}), window = null, panes = () => fake.panes, props = () => ({ pane: 'p' }), home = () => '~', shared = () => fake.context;" };
registerHooks({
  resolve: (name, ctx, next) => (name in stubs ? { url: `stub:${name}`, shortCircuit: true } : next(name, ctx)),
  load: (url, ctx, next) => (url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, { ...ctx, format: "module" })),
});
globalThis.fake = { context: { t1k: "80 319745 1000000 true -" } };
const { default: Pane, context } = await import("./main.js");

// What the sidebar read for the pane's terminal; a shell there, or a session it has nothing of, shows none.
for (const [terminal, app, parts] of [["t1k", "claude-code", 3], ["t9", "claude-code", 0], ["t1k", "fish", 0]]) {
  fake.panes = [{ pane: "p", app, terminal }]; drawn.length = 0;
  new Pane().render();
  assert.equal(drawn.length, parts);
}

const top = mkdtempSync(join(tmpdir(), "pane-header-")), now = Date.now(), s = Math.floor(now / 1000);
try {
  const line = (prompt_cache, HC_TERMINAL_ID = "t2", current_dir = "/w") => execFileSync("bash", [join(import.meta.dirname, "../../../../../claude/.claude/statusline.sh")], {
    input: JSON.stringify({ session_id: "s-1", workspace: { current_dir, project_dir: "/w" }, model: { display_name: "M" }, context_window: { used_percentage: 61.5, total_input_tokens: 231400, context_window_size: 1000000 }, exceeds_200k_tokens: true, prompt_cache }),
    env: { ...process.env, HOME: top, HC_TERMINAL_ID },
  }).toString();
  const shown = () => context(readFileSync(join(top, ".cache/claude-context/s-1"), "utf8"), now).map(([text]) => text);
  assert.equal(line({ warm: true, expires_at: s + 3600 }).replace(/\x1b\[[\d;]*m/g, ""), "M\n"); // the folder is in the header
  assert.deepEqual(shown(), ["61%", "231.4k/1M", "›200k", "cache 60m"]);
  line({ warm: false, expires_at: s + 3600 });
  assert.equal(shown().at(-1), "cache cold");
  line(undefined);
  assert.equal(shown().at(-1), "›200k");
  assert.deepEqual(readdirSync(join(top, ".cache/claude-context")), ["s-1"]);
  assert.match(line({ warm: true, expires_at: s + 3600 }, ""), /\n.*61%.*5h.*7d.*cache/); // elsewhere: as before
  assert.match(line({}, "t2", "/w/api"), /\/w\/api/); // the folder, once it isn't the header's
  assert.match(line({}, ""), /\/w/);
  assert.deepEqual(context(null, now), []);
  console.log("ok");
} finally { rmSync(top, { recursive: true, force: true }); }
