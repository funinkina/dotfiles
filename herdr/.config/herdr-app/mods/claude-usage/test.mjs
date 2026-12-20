// node test.mjs: the limits' maths, and the statusline saving the newest ones.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stubs = { "gpui-kit": "export class View {} export const div = null, image = null;", "gpui-base": "export const h_flex = null, v_flex = null;",
  herdr: "export const home = () => '/x', layout = null, readTextFile = null, theme = null, window = null;" };
registerHooks({
  resolve: (name, context, next) => (name in stubs ? { url: `stub:${name}`, shortCircuit: true } : next(name, context)),
  load: (url, context, next) => (url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, context)),
});
const { parse, until, clock } = await import("./main.js");

const now = new Date(2026, 11, 21, 12, 0).getTime(), s = now / 1000;
const [five, week] = parse(`7d 29 ${s + 86400 * 3.5}\n5h 9.7 ${s + 3600}\n`, now);
assert.deepEqual([five.used, Math.round(five.elapsed), until(five.left), clock(five.resets, now)], [9, 80, "1h 0m", "13:00"]);
assert.deepEqual([week.used, Math.round(week.elapsed), until(week.left), clock(week.resets, now)], [29, 50, "3d 12h", "Fri 00:00"]);
assert.deepEqual(parse(`5h 90 ${s - 1}`, now), [{ name: "5h", used: 0 }, { name: "7d", used: null }, { name: "Fable", used: null }]);
assert.deepEqual(parse(null, now).map((l) => l.used), [null, null, null]);

const top = mkdtempSync(join(tmpdir(), "claude-usage-"));
try {
  const line = (rate_limits) => execFileSync("bash", [join(import.meta.dirname, "../../../../../claude/.claude/statusline.sh")], { input: JSON.stringify({ rate_limits }), env: { ...process.env, HOME: top } });
  const limit = (used_percentage, resets_at) => ({ used_percentage, resets_at });
  const saved = () => readFileSync(join(top, ".cache/claude-limits"), "utf8").trim().split("\n").sort();
  line({ five_hour: limit(8, 1000), seven_day: limit(29, 9000) });
  line({ five_hour: limit(3, 1000), seven_day: limit(30, 9000) }); // a session that lags on one
  assert.deepEqual(saved(), ["5h 8 1000", "7d 30 9000"]);
  line({ seven_day: limit(30, 9000) }); // no 5-hour window yet
  line({});
  assert.deepEqual(saved(), ["5h 8 1000", "7d 30 9000"]);
  line({ five_hour: limit(1, 2000) }); // a new window
  assert.deepEqual(saved(), ["5h 1 2000", "7d 30 9000"]);
  writeFileSync(join(top, ".claude.json"), JSON.stringify({ cachedUsageUtilization: { utilization: { limits: [{ percent: 30, scope: null },
    { percent: 18, resets_at: "1970-01-01T02:30:00+00:00", scope: { model: { display_name: "Fable" } } }] } } }));
  line({ seven_day: limit(30, 9000) });
  assert.deepEqual(saved(), ["5h 1 2000", "7d 30 9000", "Fable 18 9000"]);
} finally { rmSync(top, { recursive: true, force: true }); }
console.log("ok");
