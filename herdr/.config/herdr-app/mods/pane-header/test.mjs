// node test.mjs: what the statusline saves in Herdr, as the header reads it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stubs = { "gpui-kit": "export class View {} export const div = null, svg = null, image = null;", "gpui-base": "export const h_flex = null;",
  herdr: "export const panes = null, props = null, run = null, theme = null, home = null, readTextFile = null, window = null;" };
registerHooks({
  resolve: (name, ctx, next) => (name in stubs ? { url: `stub:${name}`, shortCircuit: true } : next(name, ctx)),
  load: (url, ctx, next) => (url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, { ...ctx, format: "module" })),
});
const { context } = await import("./main.js");

const top = mkdtempSync(join(tmpdir(), "pane-header-")), now = Date.now(), s = Math.floor(now / 1000);
try {
  const line = (prompt_cache, HC_TERMINAL_ID = "t2") => execFileSync("bash", [join(import.meta.dirname, "../../../../../claude/.claude/statusline.sh")], {
    input: JSON.stringify({ model: { display_name: "M" }, context_window: { used_percentage: 61.5, total_input_tokens: 231400, context_window_size: 1000000 }, exceeds_200k_tokens: true, prompt_cache }),
    env: { ...process.env, HOME: top, HC_TERMINAL_ID },
  }).toString();
  const shown = () => context(readFileSync(join(top, ".cache/claude-context/t2"), "utf8"), now).map(([text]) => text);
  assert.equal(line({ warm: true, expires_at: s + 3600 }).trim().split("\n").length, 1);
  assert.deepEqual(shown(), ["61%", "231.4k/1M", "›200k", "cache 60m"]);
  line({ warm: false, expires_at: s + 3600 });
  assert.equal(shown().at(-1), "cache cold");
  line(undefined);
  assert.equal(shown().at(-1), "›200k");
  assert.deepEqual(readdirSync(join(top, ".cache/claude-context")), ["t2"]);
  assert.match(line({ warm: true, expires_at: s + 3600 }, ""), /\n.*61%.*5h.*7d.*cache/); // elsewhere: as before
  assert.deepEqual(context(null, now), []);
  console.log("ok");
} finally { rmSync(top, { recursive: true, force: true }); }
