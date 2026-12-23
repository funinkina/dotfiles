// src/rows.js
import { View, div } from "gpui-kit";
var LISTS = /* @__PURE__ */ new Map();
var Row = class extends View {
  init({ list, key: key2 }) {
    this.row = LISTS.get(list)?.get(key2);
  }
  render() {
    return this.row?.build() ?? div();
  }
};
var Rows = class {
  constructor(cx) {
    this.gen = 0;
    this.parts = /* @__PURE__ */ new Map();
    const list = `${Date.now()}-${LISTS.size}`;
    LISTS.set(list, this.parts);
    this.wake = () => {
      this.woken = true;
      this.resume?.();
    };
    cx.spawn(async (cx2) => {
      for (let failed2 = 0; failed2 < 3; ) {
        while (!this.woken) await new Promise((resume) => {
          this.resume = resume;
        });
        this.woken = false;
        try {
          const made = [];
          for (const view of this.lost?.splice(0) ?? []) try {
            view.release();
          } catch {
          }
          for (const [key2, part] of this.parts) {
            if (!part.used) {
              part.view?.release();
              this.parts.delete(key2);
            } else if (!part.view) made.push([part, cx2.new(Row, { list, key: key2 }), part.next, key2]);
            else if (part.sig !== part.next) {
              cx2.notify(part.view);
              part.sig = part.next;
            }
          }
          if (made.length) await cx2.sleep(0);
          for (const [part, view, sig, key2] of made) if (this.parts.get(key2) === part) Object.assign(part, { view, sig });
          else view.release();
          if (made.length) cx2.timer.after(500, (cx3) => {
            for (const [part, view, , key2] of made) if (this.parts.get(key2) === part && part.view === view) cx3.notify(view);
          });
        } catch {
          failed2++;
          for (const part of this.parts.values()) try {
            part.view?.release();
          } catch {
          }
          this.parts.clear();
          this.gen++;
          cx2.notify();
        }
      }
      this.wake = null;
    });
  }
  // Around one drawing of the list.
  // `all`: what every row shows. A change in it draws them all again.
  begin(all) {
    if (this.drawing) {
      this.lost = [...this.lost ?? [], ...[...this.parts.values()].map((p) => p.view).filter(Boolean)];
      this.parts.clear();
      this.gen++;
    }
    this.drawing = true;
    const same = all === this.all;
    this.all = all;
    if (!same) this.gen++;
    for (const part of this.parts.values()) {
      part.used = false;
      if (!same) part.sig = void 0;
    }
    this.due = false;
  }
  end() {
    this.drawing = false;
    if (this.lost?.length) this.due = true;
    if (this.due) return this.wake?.();
    for (const part of this.parts.values()) if (!part.used) return this.wake?.();
  }
  // Draws `draw()`, which asks for rows. Herdr can release a row's view while it is kept here, and mounting one then
  // throws: `draw` runs again with every row drawn in place, and the views are made again.
  guard(draw) {
    try {
      return draw();
    } catch (e) {
      if (!String(e?.message).includes("has been released")) throw e;
      this.lost = [...this.lost ?? [], ...[...this.parts.values()].map((p) => p.view).filter(Boolean)];
      this.parts.clear();
      this.gen++;
      return draw();
    }
  }
  // A row's view, once it shows what `sig` (a string) says; until then (one frame) the row is drawn in place.
  row(key2, sig, build) {
    if (!this.wake) return build();
    let part = this.parts.get(key2);
    if (part?.used) return build();
    if (!part) this.parts.set(key2, part = {});
    part.used = true;
    part.next = sig;
    part.build = build;
    if (part.view && part.sig === sig) return part.view;
    this.due = true;
    return build();
  }
};

// src/main.js
import { View as View2, div as div5, svg as svg2, image } from "gpui-kit";
import { v_flex as v_flex4, h_flex as h_flex4, ScrollHandle as ScrollHandle2 } from "gpui-base";
import { spaces as spaces2, panes as panes2, focused as focused2, exec as exec5, watchFolder, pickFiles, theme as theme4, settings as settings3, window as window6, props as props4, layout, openOverlay as openOverlay3, notify as notify4, nextCommand, keys, checking, run as run4, shared as shared3, setShared as setShared3 } from "herdr";

// src/menu.js
import { div as div3, svg } from "gpui-kit";
import { v_flex as v_flex2, h_flex as h_flex2, ScrollHandle } from "gpui-base";
import { appHome as appHome2, props as props2, closeOverlay as closeOverlay2, openOverlay as openOverlay2, readTextFile as readTextFile2, theme as theme2, run as run2 } from "herdr";

// src/ops.js
import { exec as exec3, focused, notify as notify2, panes, run, settings as settings2, shared, setShared, window as window3 } from "herdr";

// src/external-apps.js
import { appHome, exec, home, notify, readTextFile, window } from "herdr";

// src/app-config.js
var DEFAULT = "default";
var REVEAL = "reveal";
var labels = { macos: "Reveal in Finder", windows: "Show in File Explorer", linux: "Show in File Manager" };
var code = { command: "code", args: ["{repo}", "{path}"], at: ["{repo}", "--goto", "{path}:{line}:{column}"] };
var presets = {
  vscode: { id: "vscode", label: "VS Code", targets: ["file", "folder"], launch: {
    macos: [code, { bundle: "com.microsoft.VSCode", name: "Visual Studio Code", repo: true }],
    linux: [code],
    windows: [code]
  } },
  obsidian: { id: "obsidian", label: "Obsidian", targets: ["file", "folder"], launch: {
    macos: [{ bundle: "md.obsidian", name: "Obsidian" }],
    linux: [{ protocol: "obsidian" }],
    windows: [{ protocol: "obsidian" }]
  } },
  textedit: { id: "textedit", label: "TextEdit", targets: ["file"], launch: {
    macos: [{ bundle: "com.apple.TextEdit", name: "TextEdit" }]
  } }
};
var defaults = Object.values(presets);
var words = (list) => Array.isArray(list) && list.every((s) => typeof s === "string" && s.length > 0);
function config(text) {
  if (text === null) return defaults;
  const { apps } = JSON.parse(text);
  if (!Array.isArray(apps)) throw new Error('Expected an "apps" array');
  const ids2 = /* @__PURE__ */ new Set([DEFAULT, REVEAL]);
  return apps.map((entry, i) => {
    const preset = typeof entry === "string" && Object.hasOwn(presets, entry) ? presets[entry] : null;
    const { id, label, targets, launch, extensions } = preset ?? entry ?? {};
    if (typeof id !== "string" || !/^[\w-]+$/.test(id) || ids2.has(id)) throw new Error(`Entry ${i + 1} needs a unique app ID or a preset name`);
    ids2.add(id);
    if (preset) return preset;
    if (typeof label !== "string" || !label.trim() || !words(targets) || !targets.length || targets.some((t) => t !== "file" && t !== "folder")) {
      throw new Error(`${id} needs a label and at least one target, file or folder`);
    }
    if (extensions !== void 0 && (!words(extensions) || extensions.some((s) => !s.startsWith(".")))) throw new Error(`${id} needs extensions starting with a dot`);
    if (!launch || typeof launch !== "object" || !Object.keys(launch).length) throw new Error(`${id} needs a launch entry for at least one OS`);
    const plans = Object.entries(launch).map(([os, spec]) => {
      if (!Object.hasOwn(labels, os) || !spec) throw new Error(`${id} has an invalid launch platform`);
      if (os === "macos" && typeof spec.bundle === "string" && spec.bundle && !spec.command) return [os, [{ bundle: spec.bundle }]];
      if (typeof spec.command !== "string" || !spec.command.trim() || !words(spec.args) || spec.at !== void 0 && !words(spec.at)) throw new Error(`${id} needs a command and an arguments array for ${os}`);
      return [os, [{ command: spec.command, args: spec.args, at: spec.at }]];
    });
    return { id, label: label.trim(), targets, extensions: extensions?.map((s) => s.toLowerCase()), launch: Object.fromEntries(plans) };
  });
}

// src/external-apps.js
var FILE = "external-apps.json";
var DEFAULT2 = "default";
var REVEAL2 = "reveal";
var notes = [".md", ".markdown", ".canvas", ".base"];
var probeCache = /* @__PURE__ */ new Map();
var configError = "";
var psQuote = (s) => `'${s.replace(/['‘’‚‛]/g, "$&$&")}'`;
var powershell = (script) => exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`]);
var succeeds = (promise) => promise.then((r) => r.code === 0, () => false);
async function probe(key2, check) {
  const old = probeCache.get(key2);
  if (old && Date.now() < old.until) return old.ok;
  const ok = await check();
  probeCache.set(key2, { ok, until: Date.now() + 3e4 });
  return ok;
}
function commandExists(command, platform) {
  return probe(`command:${command}`, () => platform === "windows" ? succeeds(powershell(`Get-Command -CommandType Application -Name ${psQuote(command)} | Out-Null`)) : succeeds(exec("sh", ["-c", 'p=$(command -v -- "$1") && [ -f "$p" ] && [ -x "$p" ]', "external-apps", command])));
}
async function bundlePath(launcher) {
  const { bundle, name } = launcher;
  let path;
  const script = 'ObjC.import("AppKit"); function run(argv) { const u = $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(argv[0]); return u.isNil() ? "" : ObjC.unwrap(u.path); }';
  const result = await exec("osascript", ["-l", "JavaScript", "-e", script, bundle], { timeout: 4e3 }).catch(() => null);
  if (result?.code === 0) path = result.stdout.trim();
  if (path) return path;
  if (name) {
    for (const root of ["/Applications", "/System/Applications", `${home()}/Applications`]) {
      path = `${root}/${name}.app`;
      if (await succeeds(exec("test", ["-d", path]))) return path;
    }
  }
  return null;
}
async function usable(launcher, platform, desktop) {
  if (launcher.bundle) {
    const path = await probe(`bundle:${launcher.bundle}`, () => bundlePath(launcher));
    return path ? { ...launcher, path } : null;
  }
  if (launcher.protocol) {
    if (!desktop) return null;
    const ok = await probe("protocol:obsidian", async () => {
      if (platform === "windows") return succeeds(powershell("if (!(Test-Path -LiteralPath 'Registry::HKEY_CLASSES_ROOT\\obsidian\\shell\\open\\command')) { exit 1 }"));
      const r = await exec("xdg-mime", ["query", "default", "x-scheme-handler/obsidian"]).catch(() => null);
      return r?.code === 0 && Boolean(r.stdout.trim());
    });
    return ok ? launcher : null;
  }
  return await commandExists(launcher.command, platform) ? launcher : null;
}
var nativePath = (path, platform) => platform === "windows" ? path.replace(/\//g, "\\") : path;
var matchPath = (path, platform) => (platform === "windows" ? path.replace(/\\/g, "/").toLowerCase() : path).replace(/\/+$/, "");
async function vaults(platform) {
  let dirs;
  if (platform === "macos") dirs = [`${home()}/Library/Application Support/obsidian`];
  else if (platform === "windows") {
    const r = await powershell("[Console]::Write($env:APPDATA)").catch(() => null);
    dirs = [`${r?.stdout.trim() || `${home()}\\AppData\\Roaming`}\\obsidian`];
  } else {
    const r = await exec("sh", ["-c", 'printf %s "${XDG_CONFIG_HOME:-$HOME/.config}"']).catch(() => null);
    dirs = [`${r?.stdout || `${home()}/.config`}/obsidian`, `${home()}/.var/app/md.obsidian.Obsidian/config/obsidian`];
  }
  const found2 = [];
  for (const dir of dirs) {
    try {
      const data = JSON.parse(await readTextFile(nativePath(`${dir}/obsidian.json`, platform)) ?? "{}");
      for (const [id, v] of Object.entries(data.vaults ?? {})) {
        if (typeof v?.path === "string" && v.path) found2.push({ id, path: matchPath(v.path, platform) });
      }
    } catch {
    }
  }
  return found2.sort((a, b) => b.path.length - a.path.length);
}
async function load(on) {
  const platform = window()?.platform;
  if (on || !platform) return null;
  let apps;
  try {
    apps = config(await readTextFile(`${appHome()}/${FILE}`));
    configError = "";
  } catch (e) {
    const message = String(e?.message ?? e);
    if (configError !== message) notify({ title: `Couldn't read ${FILE}`, body: `${message}. Using the built-in apps.`, level: "error" });
    configError = message;
    apps = defaults;
  }
  const desktop = platform !== "linux" || await commandExists("xdg-open", platform);
  const select = platform !== "linux" || await commandExists("gdbus", platform);
  const installed = await Promise.all(apps.map(async (app) => {
    for (const plan2 of app.launch[platform] ?? []) {
      const launcher = await usable(plan2, platform, desktop);
      if (launcher) return { ...app, launcher };
    }
    return null;
  }));
  const available = installed.filter(Boolean);
  const settingsInstalled = await readTextFile(`${appHome()}/mods/powertools-settings/mod.json`).then((text) => text != null, () => false);
  return { platform, settingsInstalled, apps: available, desktop, select, vaults: available.some((app) => app.id === "obsidian") ? await vaults(platform) : [] };
}
function planFor(state, app, target) {
  const { path, dir } = target;
  const { platform } = state;
  if (!app.targets.includes(dir ? "folder" : "file")) return null;
  if (app.id === "obsidian" && (app.launcher.protocol || app.launcher.bundle === "md.obsidian")) {
    const p = matchPath(path, platform);
    const vault = state.vaults.find((v) => p === v.path || p.startsWith(`${v.path}/`));
    if (vault) return { uri: `obsidian://open?${dir ? "vault" : "path"}=${encodeURIComponent(dir ? vault.id : nativePath(path, platform))}` };
    if (platform !== "macos" || dir || !notes.some((ext) => p.toLowerCase().endsWith(ext))) return null;
  }
  if (!dir && app.extensions && !app.extensions.some((ext) => path.toLowerCase().endsWith(ext))) return null;
  return app.launcher;
}
function choices(state, target, { reveal: reveal2 = true } = {}) {
  if (!state || !target.path) return [];
  const rows2 = state.apps.filter((app) => planFor(state, app, target)).map(({ id, label }) => ({ id, label: `Open in ${label}` }));
  if (!target.dir && state.desktop) rows2.push({ id: DEFAULT2, label: "Open with Default App" });
  if (reveal2 && (state.desktop || state.select)) rows2.push({ id: REVEAL2, label: labels[state.platform] });
  return rows2;
}
var isReveal = (id) => id === REVEAL2;
function systemOpen(path, platform) {
  if (platform === "windows") return powershell(`Start-Process -FilePath ${psQuote(path)}`);
  return exec(platform === "macos" ? "open" : "xdg-open", [path]);
}
async function reveal(path, state) {
  if (state.platform === "macos") return exec("open", ["-R", path]);
  if (state.platform === "windows") {
    if (/^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+\\?)$/i.test(path)) return systemOpen(path, state.platform);
    return powershell(`Start-Process -FilePath 'explorer.exe' -ArgumentList ${psQuote(`/select,"${path}"`)}`);
  }
  if (state.select) {
    const uri = `file://${path.split("/").map(encodeURIComponent).join("/").replace(/'/g, "%27")}`;
    const shown = await exec("gdbus", ["call", "--session", "--dest", "org.freedesktop.FileManager1", "--object-path", "/org/freedesktop/FileManager1", "--method", "org.freedesktop.FileManager1.ShowItems", `['${uri}']`, "''"], { timeout: 4e3 }).catch(() => null);
    if (shown?.code === 0 || !state.desktop && shown) return shown;
  }
  return systemOpen(path.slice(0, path.lastIndexOf("/")) || "/", state.platform);
}
async function open(id, target) {
  const failure = (label2, error) => ({ error, title: id === REVEAL2 ? "Couldn't show it in the file manager" : `Couldn't open it${label2 ? ` in ${label2}` : ""}` });
  let label;
  try {
    const state = await load(target.on);
    if (!state) return failure(label, "Only local paths can be opened by desktop apps");
    const { platform } = state;
    const path = nativePath(target.path, platform);
    const repo = target.repo && !target.dir && matchPath(target.path, platform).startsWith(`${matchPath(target.repo, platform)}/`) ? nativePath(target.repo, platform) : null;
    let result;
    if (id === REVEAL2) result = await reveal(path, state);
    else if (id === DEFAULT2 && !target.dir) result = await systemOpen(path, platform);
    else {
      const app = state.apps.find((app2) => app2.id === id);
      label = app?.label;
      const plan2 = app && planFor(state, app, target);
      if (!plan2) return failure(label, "This app is unavailable for this item");
      if (plan2.uri) result = await systemOpen(plan2.uri, platform);
      else if (plan2.bundle) result = await exec("open", ["-a", plan2.path, ...plan2.repo && repo ? [repo] : [], path]);
      else {
        const args = target.line && plan2.at ? plan2.at : plan2.args;
        const values = { path, repo: repo ?? "", line: String(target.line ?? ""), column: String(target.column ?? 1) };
        result = await exec(plan2.command, args.filter((arg) => arg !== "{repo}" || repo).map((arg) => arg.replace(/\{(path|repo|line|column)\}/g, (_match, key2) => values[key2])));
      }
    }
    return result.code === 0 ? {} : failure(label, result.stderr.trim() || `Launcher exited with code ${result.code}`);
  } catch (e) {
    return failure(label, String(e?.message ?? e));
  }
}

// src/sh.js
import { exec as exec2, settings, window as window2 } from "herdr";
var BOOT = 'PATH="/usr/bin:$PATH"; MSYS_NO_PATHCONV=1; MSYS2_ARG_CONV_EXCL="*"; export PATH MSYS_NO_PATHCONV MSYS2_ARG_CONV_EXCL; b=${1# }; shift; for a do shift; a=${a# }; set -- "$@" "${a//"$b"_/"$b"}"; done; exec sh "$@"';
var windowsArgs = (args) => [" \\", ...args.map((a) => ` ${String(a).replaceAll("\\", "\\_")}`)];
var found = null;
async function works(path) {
  try {
    return (await exec2(path, ["-c", "exit 0"], { timeout: 1e4 })).code === 0;
  } catch {
    return false;
  }
}
async function search() {
  const places = [];
  try {
    const r = await exec2("git", ["--exec-path"], { timeout: 1e4 });
    const at2 = r.code === 0 ? r.stdout.trim().replace(/\\/g, "/") : "";
    const root = at2.replace(/\/[^/]+\/libexec\/git-core\/?$/i, "");
    if (root && root !== at2) places.push(`${root}/usr/bin/sh.exe`, `${root}/bin/sh.exe`);
  } catch {
  }
  places.push("C:/Program Files/Git/usr/bin/sh.exe", "C:/Program Files (x86)/Git/usr/bin/sh.exe");
  for (const p of places) if (await works(p)) return p;
  return null;
}
var needsGit = (on) => !on && window2()?.platform === "windows" && !settings()?.wsl;
async function sh(args, options = {}) {
  if (!needsGit(options.on)) return exec2("sh", args, options);
  found ??= await search();
  if (!found) return exec2("sh", args, options);
  return exec2(found, ["-c", BOOT, "sh", ...windowsArgs(args)], options);
}

// src/ops.js
var KEY = "file-explorer.request";
var FRESH = 1e4;
var join = (dir, name) => dir ? `${dir}/${name}` : name;
var under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
var parent = (path) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
var base = (path) => path.slice(path.lastIndexOf("/") + 1);
var within = (path, dir) => path === dir || path.startsWith(`${dir}/`);
function copyPath(cx, root, path, relative = false) {
  const text = relative ? path : path ? under(root, path) : root;
  cx.write_to_clipboard(text);
  const name = path ? base(path) : root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || root;
  notify2({ title: `Copied the ${relative ? "relative path" : "path"} of “${name}”`, body: text });
  return text;
}
function copyPaths(cx, root, paths, relative = false) {
  if (paths.length === 1) return copyPath(cx, root, paths[0], relative);
  const text = paths.map((p) => relative ? p : under(root, p)).join("\n");
  cx.write_to_clipboard(text);
  notify2({ title: `Copied the ${relative ? "relative paths" : "paths"} of ${paths.length} items`, body: text });
  return text;
}
function openPane(mod, tab, request2) {
  if (!tab) return;
  const selected = focused()?.pane, here = panes().filter((p) => p.tab === tab);
  const existing = here.find((p) => p.mod === mod), beside = here.find((p) => p.pane === selected) ?? here[0];
  if (!beside) return;
  setShared(`${mod}.open`, { ...request2, tab, at: Date.now() });
  if (existing) run("pane.focus", { pane: existing.pane });
  else run("pane.split", { pane: beside.pane, direction: "right", mod, props: { tab } });
}
function request(r) {
  setShared(KEY, { ...r, at: Date.now() });
}
var waiting = () => Boolean(shared(KEY));
function take() {
  const r = shared(KEY);
  if (!r) return null;
  setShared(KEY, null);
  return Date.now() - (r.at ?? 0) < FRESH ? r : null;
}
function nameError(name) {
  if (!name) return "";
  if (name === "." || name === "..") return "That name is reserved";
  if (name.includes("/")) return "A name can't contain a slash";
  if (/[\x00-\x1f\x7f]/.test(name)) return "A name can't contain control characters";
  return null;
}
var MOVE = 'if { [ -e "$2" ] || [ -L "$2" ]; } && ! { [ "$3" = case ] && [ "$1" -ef "$2" ]; }; then exit 17; fi; [ -e "$1" ] || [ -L "$1" ] || exit 18; mv -- "$1" "$2"';
var MAKE = 'if [ -e "$1" ] || [ -L "$1" ]; then exit 17; fi; [ -d "$2" ] || exit 20; if [ "$3" = dir ]; then mkdir -- "$1"; else ( set -C; : > "$1" ); fi';
var COPY = 'src=$1; dir=$2; stem=$3; ext=$4; n=$5; [ -e "$src" ] || [ -L "$src" ] || exit 18; [ -d "$dir" ] || exit 20; folder() { [ -d "$src" ] && [ ! -L "$src" ]; }; if folder; then a=$(cd "$src" && pwd -P) && b=$(cd "$dir" && pwd -P) || exit 21; case "$b/" in "$a"/*) exit 22;; esac; fi; while :; do case $n in 0) name=$stem$ext;; 1) name="$stem copy$ext";; *) name="$stem copy $n$ext";; esac; t=$dir/$name; if folder; then mkdir "$t" 2>/dev/null && break; else ( set -C; : > "$t" ) 2>/dev/null && break; fi; [ -e "$t" ] || [ -L "$t" ] || exit 19; [ "$n" = 0 ] && exit 17; n=$((n+1)); [ "$n" -gt 999 ] && exit 19; done; if folder; then cp -pPR "$src/." "$t"; else cp -pPR "$src" "$t"; fi || { rm -rf "$t"; exit 21; }; printf %s "$name"';
var COPY_TIMEOUT = 6e5;
var ERASE = 'for p do case $p in ""|/) exit 2;; esac; done; failed=0; for p do if [ -e "$p" ] || [ -L "$p" ]; then rm -rf -- "$p" || failed=1; fi; done; exit $failed';
var plainPath = (p) => typeof p === "string" && p.length > 0 && p.split("/").every((s) => s && s !== "." && s !== "..");
function copyName(name, dir) {
  const dot = dir ? -1 : name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
  const again = /^(.+) copy(?: (\d+))?$/.exec(stem);
  return again ? { stem: again[1], ext, n: Number(again[2] ?? 1) + 1 } : { stem, ext, n: 1 };
}
function trashedPath(out) {
  const line = out.split("\n").find((l) => l.startsWith('# Moved "') && l.endsWith('"')) ?? "";
  const at2 = line.lastIndexOf('" to "');
  const path = at2 < 0 ? "" : line.slice(at2 + 6, -1);
  return path.startsWith("/") ? path : null;
}
var windows = () => window3()?.platform === "windows" && !settings2()?.wsl;
var macos = () => window3()?.platform === "macos";
var canTrash = (on) => !on && (macos() || windows());
var canShare = canTrash;
var trashName = () => window3()?.platform === "windows" ? "Recycle Bin" : "Trash";
var filesApp = () => window3()?.platform === "windows" ? "File Explorer" : "Finder";
var absolute = (p) => typeof p === "string" && (windows() ? /^(?:[a-z]:[\\/]|\\\\[^\\]+\\)/i.test(p) : p.startsWith("/"));
var slashes = (p) => windows() ? p.replace(/\\/g, "/") : p;
async function hasLocalCopy(path) {
  if (!macos() || !absolute(path) || path.split("/").includes("..")) return false;
  return exec3("/bin/test", ["-f", path], { timeout: 2e3 }).then((r) => r.code === 0, () => false);
}
var psQuote2 = (s) => `'${s.replace(/['‘’‚‛]/g, "$&$&")}'`;
var powershell2 = (script) => exec3("powershell.exe", [
  "-NoProfile",
  "-NonInteractive",
  "-Command",
  `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`
], { timeout: 6e4 });
var RECYCLE = (path) => `$p = [IO.Path]::GetFullPath(${psQuote2(path)})
if (-not (Test-Path -LiteralPath $p)) { exit 18 }
$root = [IO.Path]::GetPathRoot($p)
if ($root.StartsWith('\\\\') -or (New-Object IO.DriveInfo $root).DriveType -ne 'Fixed') { exit 23 }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HerdrRecycleBin {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Op { public IntPtr hwnd; public uint func; public string from; public string to; public ushort flags; public int aborted; public IntPtr mappings; public string title; }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHFileOperation(ref Op op);
  public static int Recycle(string path) {
    Op op = new Op();
    op.func = 3; // FO_DELETE
    op.from = path + "\\0"; // a list, ended by an empty name
    op.flags = 0x4 | 0x10 | 0x40 | 0x400 | 0x4000; // SILENT, NOCONFIRMATION, ALLOWUNDO, NOERRORUI, WANTNUKEWARNING
    int r = SHFileOperation(ref op);
    return r == 0 && op.aborted != 0 ? 1223 : r;
  }
}
'@
$since = [DateTime]::UtcNow.AddSeconds(-5)
$r = [HerdrRecycleBin]::Recycle($p)
if ($r -eq 1223) { exit 24 }
if ($r -ne 0) { [Console]::Error.Write("Windows refused it (error $r)"); exit 1 }
$bin = Join-Path ([IO.Path]::GetPathRoot($p)) ('$Recycle.Bin\\' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
foreach ($i in @(Get-ChildItem -LiteralPath $bin -Force -Filter '$I*' -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTimeUtc -ge $since } | Sort-Object LastWriteTimeUtc -Descending)) {
  $b = [IO.File]::ReadAllBytes($i.FullName)
  if ($b.Length -lt 28) { continue }
  if ([BitConverter]::ToInt64($b, 0) -eq 2) { $o = [Text.Encoding]::Unicode.GetString($b, 28, [Math]::Max(0, [BitConverter]::ToInt32($b, 24) * 2 - 2)) }
  else { $o = [Text.Encoding]::Unicode.GetString($b, 24, [Math]::Min(520, $b.Length - 24)).TrimEnd([char]0) }
  if ($o -ieq $p) { [Console]::Out.Write((Join-Path $bin ('$R' + $i.Name.Substring(2)))); exit 0 }
}`;
var recordOf = (trashed) => trashed.replace(/([\\/])\$R([^\\/]*)$/, "$1$$I$2");
var inRecycleBin = (path) => /[\\/]\$Recycle\.Bin[\\/]/i.test(path);
var WIN_CLIP_WRITE = (paths) => `Add-Type -AssemblyName System.Windows.Forms
$c = New-Object System.Collections.Specialized.StringCollection
${paths.map((p) => `[void]$c.Add([IO.Path]::GetFullPath(${psQuote2(p)}))`).join("\n")}
[System.Windows.Forms.Clipboard]::SetFileDropList($c)
[Console]::Out.Write('true')`;
var WIN_CLIP_READ = `Add-Type -AssemblyName System.Windows.Forms
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject @([System.Windows.Forms.Clipboard]::GetFileDropList())))`;
var CLIP = 'ObjC.import("AppKit"); function run(argv) { const pb = $.NSPasteboard.generalPasteboard; if (argv[0] === "write") { pb.clearContents; const urls = $.NSMutableArray.alloc.init; for (const p of argv.slice(1)) urls.addObject($.NSURL.fileURLWithPath(p)); return String(pb.writeObjects(urls)); } const urls = pb.readObjectsForClassesOptions($.NSArray.arrayWithObject($.NSURL), $()), out = []; for (let i = 0; i < (urls.isNil() ? 0 : urls.count); i++) { const u = urls.objectAtIndex(i); if (u.isFileURL) out.push(ObjC.unwrap(u.path)); } return JSON.stringify(out); }';
var clip = (...args) => windows() ? powershell2(args[0] === "write" ? WIN_CLIP_WRITE(args.slice(1)) : WIN_CLIP_READ) : exec3("osascript", ["-l", "JavaScript", "-e", CLIP, ...args]);
async function clipboardFiles() {
  try {
    const done = await clip("read");
    if (done.code !== 0) return { error: done.stderr.trim() || "The clipboard could not be read" };
    const paths = JSON.parse(done.stdout || "[]");
    return { paths: Array.isArray(paths) ? paths.filter(absolute) : [] };
  } catch (e) {
    return { error: String(e?.message ?? e) };
  }
}
async function perform(r) {
  try {
    if (r.op === "open") {
      if (r.localCopy && !await hasLocalCopy(r.path)) {
        return { title: "Local copy unavailable", error: r.path };
      }
      if (r.app === "default" && !r.on && window3()?.platform === "windows" && settings2()?.wsl) {
        const host = await exec3("wslpath", ["-w", r.path]);
        const path = host.stdout.replace(/\r?\n$/, "");
        if (host.code !== 0 || !path) return { title: "Couldn't open it", error: host.stderr.trim() || "Could not resolve the Windows path" };
        return await open(r.app, { ...r, path });
      }
      return await open(r.app, r);
    }
    const abs = (path) => under(r.root, path);
    const taken = (path) => ({ error: `“${base(path)}” already exists in ${parent(path) || "the top folder"}` });
    if (r.op === "move") {
      const recase = r.from !== r.to && r.from.toLowerCase() === r.to.toLowerCase() && parent(r.from) === parent(r.to);
      const done = await sh(["-c", MOVE, "file-explorer", abs(r.from), abs(r.to), recase ? "case" : "move"], { on: r.on });
      if (done.code === 17) return taken(r.to);
      if (done.code === 18) return { error: `“${base(r.from)}” is no longer there` };
      return done.code === 0 ? {} : { error: done.stderr.trim() || "It could not be moved" };
    }
    if (r.op === "copy" || r.op === "add") {
      const add = r.op === "add", from = add ? slashes(r.source) : abs(r.from), name = base(from);
      if (add && !canShare(r.on)) return { error: "Only folders on this computer can take files from it" };
      const { stem, ext, n } = add ? { stem: name, ext: "", n: 0 } : copyName(name, r.dir);
      const into = add ? r.to ? abs(r.to) : r.root : parent(from);
      const done = await sh(["-c", COPY, "file-explorer", from, into, stem, ext, String(n)], { on: r.on, timeout: COPY_TIMEOUT });
      if (done.code === 17) return taken(join(r.to, name));
      if (done.code === 18) return { error: `“${name}” is no longer there` };
      if (done.code === 19) return { error: "No free name could be made for the copy" };
      if (done.code === 20) return { error: "The folder it was going to is no longer there" };
      if (done.code === 22) return { error: "A folder can't be copied into itself" };
      return done.code === 0 ? { name: done.stdout } : { error: done.stderr.trim() || "It could not be copied" };
    }
    if (r.op === "make") {
      const done = await sh(["-c", MAKE, "file-explorer", abs(r.to), parent(abs(r.to)), r.dir ? "dir" : "file"], { on: r.on });
      if (done.code === 17) return taken(r.to);
      if (done.code === 20) return { error: "The folder it was going to is no longer there" };
      return done.code === 0 ? {} : { error: done.stderr.trim() || "It could not be created" };
    }
    if (r.op === "clip") {
      if (!canShare(r.on)) return { error: "Only files on this computer can go on its clipboard" };
      const done = await clip("write", ...(Array.isArray(r.paths) ? r.paths : [r.from]).map(abs));
      return done.code === 0 && done.stdout.trim() === "true" ? {} : { error: done.stderr.trim() || "The clipboard didn't take it" };
    }
    if (r.op === "trash") {
      if (!canTrash(r.on)) return { error: `Only files on this computer can go to the ${trashName()}` };
      if (windows()) {
        const done2 = await powershell2(RECYCLE(abs(r.from)));
        if (done2.code === 18) return { error: `“${base(r.from)}” is no longer there` };
        if (done2.code === 23) return { error: `Its drive has no Recycle Bin, so Windows would delete “${base(r.from)}” for good: it was left as it is` };
        if (done2.code === 24) return { title: `Kept “${base(r.from)}”`, error: "Nothing was deleted" };
        return done2.code === 0 ? { trashed: done2.stdout.trim() || null } : { error: done2.stderr.trim() || "It could not be moved to the Recycle Bin" };
      }
      const done = await exec3("/usr/bin/trash", ["-v", abs(r.from)]);
      return done.code === 0 ? { trashed: trashedPath(`${done.stdout}
${done.stderr}`) } : { error: done.stderr.trim() || "It could not be moved to the Trash" };
    }
    if (r.op === "delete") {
      const paths = Array.isArray(r.paths) ? r.paths : [];
      if (!paths.length || !paths.every(plainPath)) return { error: "Nothing to delete" };
      const done = await sh(["-c", ERASE, "file-explorer", ...paths.map(abs)], { on: r.on, timeout: COPY_TIMEOUT });
      return done.code === 0 ? {} : { error: done.stderr.trim() || "It could not be deleted" };
    }
    if (r.op === "restore") {
      const done = await sh(["-c", MOVE, "file-explorer", r.trashed, abs(r.to), "move"], { on: r.on });
      if (done.code === 17) return taken(r.to);
      if (done.code === 18) return { error: `“${base(r.to)}” is no longer in the ${trashName()}` };
      if (done.code === 0 && !r.on && inRecycleBin(r.trashed)) await sh(["-c", 'rm -f -- "$1"', "file-explorer", recordOf(r.trashed)]).catch(() => null);
      return done.code === 0 ? {} : { error: done.stderr.trim() || "It could not be put back" };
    }
    return { error: `Unknown request “${r.op}”` };
  } catch (e) {
    const error = String(e?.message ?? e);
    return r.op === "open" ? { title: "Couldn't open it", error } : { error };
  }
}

// src/confirm.js
import { div as div2 } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, openOverlay, theme, window as window4 } from "herdr";

// src/selection.js
function toggle(selection, path, seed) {
  const next = new Set(selection);
  if (!next.size && seed && seed !== path) next.add(seed);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  return next;
}
function range(tree, anchor, to) {
  const a = tree.indexOf(anchor), b = tree.indexOf(to);
  if (b < 0) return /* @__PURE__ */ new Set();
  if (a < 0) return /* @__PURE__ */ new Set([to]);
  return new Set(tree.slice(Math.min(a, b), Math.max(a, b) + 1));
}
var ordered = (tree, selection) => tree.filter((path) => selection.has(path));
function prune(selection, tree) {
  if (!selection.size) return selection;
  const drawn = new Set(tree), kept = [...selection].filter((path) => drawn.has(path));
  return kept.length === selection.size ? selection : new Set(kept);
}
var outermost = (paths) => paths.filter((p) => !paths.some((q) => q !== p && within(p, q)));
function landing(items, dir) {
  if (dir === null || dir === void 0 || !items.length) return false;
  if (items.some((i) => i.dir && within(dir, i.path))) return false;
  return items.some((i) => parent(i.path) !== dir);
}
function plan(items, dir, listing, fold = false) {
  if (items.some((i) => i.dir && within(dir, i.path))) return { error: "A folder can't be moved into itself" };
  const key2 = (name) => fold ? name.toLowerCase() : name;
  const moving = items.filter((i) => parent(i.path) !== dir), names2 = /* @__PURE__ */ new Map();
  for (const i of moving) {
    if (names2.has(key2(i.name))) return { error: `Two of them are named “${i.name}”: they can't both go in ${dir || "the top folder"}` };
    names2.set(key2(i.name), i);
  }
  for (const entry of listing ?? []) {
    if (names2.has(key2(entry.name))) return { error: `“${entry.name}” already exists in ${dir || "the top folder"}` };
  }
  return { moves: moving.map((i) => ({ from: i.path, to: join(dir, i.name) })) };
}
function steps(r) {
  const { moves, paths, steps: batch, ...one } = r;
  if (r.op === "batch") return batch ?? [];
  if (r.op === "move" && Array.isArray(moves)) return moves.map((m) => ({ ...one, from: m.from, to: m.to }));
  if (r.op === "trash" && Array.isArray(paths)) return paths.map((from) => ({ ...one, from }));
  return [r];
}
function undoOf(done, reverse2) {
  const back = done.map(({ step, result }) => reverse2(step, result)).filter(Boolean).reverse();
  return back.length === 0 ? null : back.length === 1 ? back[0] : { op: "batch", undo: true, steps: back };
}
function names(paths, most = 4) {
  const quoted = paths.map((p) => `“${base(p)}”`);
  if (quoted.length <= most) return quoted.length < 2 ? quoted.join("") : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}`;
  return `${quoted.slice(0, most - 1).join(", ")} and ${quoted.length - most + 1} more`;
}

// src/shortcut.js
function formatShortcut(keys2, mac) {
  const labels2 = mac ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" } : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = /* @__PURE__ */ new Map([
    ["ctrl", "control"],
    ["alt", "alt"],
    ["shift", "shift"],
    ["fn", "function"],
    ["cmd", "platform"],
    ["super", "platform"],
    ["win", "platform"],
    ["secondary", mac ? "platform" : "control"]
  ]);
  const keyLabels = new Map([...Object.entries(labels2), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return (keys2 ?? "").split(/\p{White_Space}+/u).filter(Boolean).map((stroke) => {
    const parts = stroke.split("-");
    const held2 = /* @__PURE__ */ new Set();
    let key2;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held2.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held2.add("shift");
        key2 = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key2 = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key2 = part;
        i++;
      } else {
        return stroke;
      }
    }
    if (key2 === void 0) {
      key2 = ["shift", "control", "alt", "platform", "function"].find((mod) => held2.has(mod));
      if (key2 === void 0) return stroke;
      held2.delete(key2);
    }
    const first = [...key2][0] ?? "";
    const label = keyLabels.get(key2) ?? first.toUpperCase() + key2.slice(first.length);
    return [...Object.keys(labels2).filter((mod) => held2.has(mod)).map((mod) => labels2[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

// src/confirm.js
var MOD = "file-explorer";
function deleteQuestion(root, on, items) {
  const paths = items.map((i) => i.path), one = paths.length === 1;
  const folders = items.some((i) => i.dir);
  return {
    title: one ? `Delete “${base(paths[0])}” permanently?` : `Delete ${paths.length} items permanently?`,
    detail: [
      one ? null : `${names(paths)}.`,
      folders ? one && items[0].dir ? "The folder and everything in it are deleted." : "Folders are deleted with everything in them." : null,
      "There is no Trash here: this can't be undone."
    ].filter(Boolean).join(" "),
    button: "Delete Permanently",
    danger: true,
    request: { op: "delete", root, on, paths }
  };
}
function askToDelete(root, on, items) {
  if (!items.length) return;
  openOverlay({ mod: MOD, kind: "dialog", width: 440, height: 196, props: { confirm: deleteQuestion(root, on, items) } });
}
var Confirm = class {
  init(cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
  }
  yes() {
    const p = props();
    closeOverlay(p.overlay);
    request(p.confirm.request);
  }
  render() {
    const t = theme();
    const p = props() ?? {}, c = p.confirm ?? {};
    const button = (id, label, bg, fg, onClick) => h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1().border_color(id === "no" ? t.input : bg).bg(bg).text_color(fg).cursor_pointer().hover((s) => s.opacity(0.88)).on_click(onClick).child(label);
    return v_flex().id("confirm").track_focus(this.handle).on_key_down((e, cx) => {
      if (e.key === "enter") {
        if (!e.is_held) this.yes();
      } else if (e.key === "escape") closeOverlay(p.overlay);
      else return;
      cx.stop_propagation();
    }).size_full().min_h(0).p(18).gap(12).rounded(8).bg(t.popover).text_size(13).child(h_flex().items_center().gap(8).child(div2().flex_1().min_w(0).truncate().text_size(15).font_semibold().text_color(t.foreground).child(c.title ?? "Are you sure?")).child(div2().flex_none().text_size(11).text_color(t.dim).child(formatShortcut("escape", window4()?.platform === "macos")))).child(div2().flex_1().min_h(0).text_color(t.muted).child(c.detail ?? "")).child(
      h_flex().justify_end().gap(8).text_size(12).child(button("no", "Cancel", t.raised, t.foreground, () => closeOverlay(p.overlay))).child(c.danger ? button("yes", c.button ?? "Delete", t.ansi1, t.background, () => this.yes()) : button("yes", c.button ?? "Confirm", t.solid, t.solid_foreground, () => this.yes()))
    );
  }
};

// src/menu.js
var MOD2 = "file-explorer";
var DIFF = "git-diff";
var ROW = 31;
var ICON = {
  settings: "mods/workspace-chrome/settings.svg",
  open: `mods/${MOD2}/open.svg`,
  trash: `mods/${MOD2}/trash.svg`,
  copy: `mods/${MOD2}/copy.svg`,
  paste: `mods/${MOD2}/clipboard.svg`,
  file: `mods/${MOD2}/file-plus.svg`,
  folder: "mods/workspace-chrome/folder-plus.svg",
  rename: "mods/workspace-chrome/square-pen.svg",
  duplicate: "mods/workspace-chrome/layers.svg",
  reveal: "mods/workspace-chrome/folder.svg",
  history: "mods/workspace-chrome/clock.svg",
  add: "mods/workspace-chrome/files.svg",
  diff: "mods/workspace-chrome/git-compare.svg"
};
function rows(m, apps, diffInstalled, localCopy) {
  const out = [];
  const opening2 = (target) => choices(apps, target).map(({ id, label }) => ({
    label,
    icon: isReveal(id) ? "reveal" : "open",
    act: () => request({ op: "open", app: id, repo: m.repo, on: m.on, ...target })
  }));
  const paste = (to, rule) => ({ label: `Paste in “${base(to || m.root)}”`, icon: "paste", rule, act: () => request({ op: "paste", root: m.root, on: m.on, to }) });
  const add = (to) => ({ label: "Add Files…", icon: "add", act: () => request({ op: "pick", root: m.root, on: m.on, to }) });
  const naming = (n) => openOverlay2({ mod: MOD2, kind: "dialog", width: 440, height: 214, props: { naming: { root: m.root, on: m.on, ...n } } });
  const create = (into, rule) => [
    { label: "New File…", icon: "file", rule, act: () => naming({ into, make: "file" }) },
    { label: "New Folder…", icon: "folder", act: () => naming({ into, make: "folder" }) }
  ];
  const copyPath2 = (path, relative, rule) => ({
    label: relative ? "Copy Relative Path" : "Copy Path",
    icon: "copy",
    rule,
    act: (cx) => copyPath(cx, m.root, path, relative)
  });
  const share = canShare(m.on);
  const remove = (items, rule) => canTrash(m.on) ? { label: `Move to ${trashName()}`, icon: "trash", rule, act: () => request(items.length === 1 ? { op: "trash", root: m.root, on: m.on, from: items[0].path } : { op: "trash", root: m.root, on: m.on, paths: items.map((i) => i.path) }) } : { label: "Delete Permanently…", icon: "trash", rule, act: () => askToDelete(m.root, m.on, items) };
  if (m.paths?.length > 1) {
    const paths = m.paths, outer = m.selection ?? paths.map((path) => ({ path, dir: false }));
    out.push({ section: `${paths.length} items` });
    if (share) out.push({ label: "Copy", icon: "copy", act: () => request(outer.length === 1 ? { op: "clip", root: m.root, on: m.on, from: outer[0].path } : { op: "clip", root: m.root, on: m.on, paths: outer.map((i) => i.path) }) });
    out.push(
      { label: "Copy Path", icon: "copy", rule: share, act: (cx) => copyPaths(cx, m.root, paths, false) },
      { label: "Copy Relative Path", icon: "copy", act: (cx) => copyPaths(cx, m.root, paths, true) },
      remove(outer, true)
    );
    return out;
  }
  if (m.path) {
    const name = base(m.path), abs = under(m.root, m.path);
    const actions = opening2({ path: abs, dir: m.dir });
    if (!m.dir && m.tab && m.history && diffInstalled) actions.unshift({
      label: "Open History",
      icon: "history",
      act: () => openPane(DIFF, m.tab, { root: m.history.root, on: m.on ?? null, source: { kind: "history", path: m.history.path } })
    });
    if (!m.dir && m.tab && m.diff && diffInstalled) actions.unshift({
      label: "Open Diff",
      icon: "diff",
      act: () => openPane(DIFF, m.tab, { ...m.diff, on: m.on ?? null, source: { kind: "work" } })
    });
    out.push({ section: name }, ...actions);
    out.push(...create(m.dir ? m.path : parent(m.path), actions.length > 0));
    out.push({ label: "Rename…", icon: "rename", rule: true, act: () => naming({ path: m.path }) });
    out.push({ label: "Duplicate", icon: "duplicate", act: () => request({ op: "copy", root: m.root, on: m.on, from: m.path, dir: m.dir }) });
    if (share) {
      out.push({ label: "Copy", icon: "copy", rule: true, act: () => request({ op: "clip", root: m.root, on: m.on, from: m.path }) });
      out.push(paste(m.dir ? m.path : parent(m.path)), add(m.dir ? m.path : parent(m.path)));
    }
    out.push(copyPath2(m.path, false, true), copyPath2(m.path, true));
    out.push(remove([{ path: m.path, dir: m.dir }], true));
    if (m.on && !m.dir && localCopy === abs) {
      const open2 = (app) => request({ op: "open", app, path: abs, dir: false, on: null, localCopy: true });
      out.push(
        { section: "Local copy on this Mac", rule: true },
        { label: "Open with Default App", icon: "open", act: () => open2("default") },
        { label: "Reveal in Finder", icon: "reveal", act: () => open2("reveal") }
      );
    }
  }
  const project = m.project ? opening2({ path: m.project, dir: true }) : [];
  if (project.length) out.push({ section: `Project · ${base(m.project)}`, rule: Boolean(m.path) }, ...project);
  if (!m.path && m.root) {
    out.push({ section: base(m.root), rule: out.length > 0 }, ...create(""));
    if (share) out.push(paste(""), add(""));
    out.push(copyPath2("", false, true));
  }
  if (apps?.settingsInstalled) out.push({
    label: "Configure external apps…",
    icon: "settings",
    rule: true,
    act: () => run2("mod.open", { name: "powertools-settings" })
  });
  return out;
}
var any = (m) => rows(m).some((r) => r.act);
var Menu = class {
  init(cx) {
    this.at = 0;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.handle.focus();
    const menu = props2()?.menu;
    if (menu?.tab && (menu.diff || menu.history)) cx.spawn(async (cx2) => {
      this.diffInstalled = await readTextFile2(`${appHome2()}/mods/${DIFF}/mod.json`).then((text) => text != null, () => false);
      this.at = 0;
      cx2.notify();
    });
    if (menu && !menu.on) cx.spawn(async (cx2) => {
      this.apps = await load(menu.on);
      this.at = 0;
      cx2.notify();
    });
    if (menu?.on && menu.path && !menu.dir && !menu.paths) cx.spawn(async (cx2) => {
      const path = under(menu.root, menu.path);
      if (await hasLocalCopy(path)) {
        this.localCopy = path;
        cx2.notify();
      }
    });
  }
  render() {
    const t = theme2();
    const p = props2() ?? {};
    const list = rows(p.menu ?? {}, this.apps, this.diffInstalled, this.localCopy);
    const choices2 = list.filter((r) => r.act);
    const choose = (r, cx) => {
      closeOverlay2(p.overlay);
      r.act(cx);
    };
    const draw = (r, i) => v_flex2().flex_none().when(Boolean(r.rule), (el) => el.child(div3().mx(7).my(4).h(1).bg(t.border))).child(r.section ? div3().px(8).pt(3).pb(4).text_size(11).text_color(t.dim).truncate().child(r.section) : h_flex2().id(`mi-${i}`).h(ROW).px(8).gap(9).rounded(7).items_center().text_color(t.foreground).when(choices2[this.at] === r, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => choose(r, cx)).child(svg(ICON[r.icon]).size(14).flex_none().text_color(t.muted)).child(div3().flex_1().min_w(0).truncate().child(r.label)));
    const long = list.reduce((h, r) => h + (r.rule ? 9 : 0) + (r.section ? 24 : ROW), 10) > 620;
    const items = list.map(draw);
    return v_flex2().id("menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8).on_key_down((e, cx) => {
      if (e.key === "down") this.at = (this.at + 1) % choices2.length;
      else if (e.key === "up") this.at = (this.at + choices2.length - 1) % choices2.length;
      else if (e.key === "enter") {
        if (choices2[this.at]) choose(choices2[this.at], cx);
      } else if (e.key === "escape") closeOverlay2(p.overlay);
      else return;
      if (long && (e.key === "up" || e.key === "down")) this.scroll.scroll_to_item(list.indexOf(choices2[this.at]));
      cx.notify();
    }).children(long ? [v_flex2().id("menu-rows").h(610).overflow_y_scrollbar().track_scroll(this.scroll).children(items)] : items);
  }
};

// src/naming.js
import { div as div4 } from "gpui-kit";
import { v_flex as v_flex3, h_flex as h_flex3, InputState, Input } from "gpui-base";
import { props as props3, closeOverlay as closeOverlay3, theme as theme3, window as window5 } from "herdr";
var Naming = class {
  init(cx) {
    const n = props3()?.naming ?? {};
    this.make = n.make ?? null;
    this.was = this.make ? "" : base(n.path ?? "");
    this.text = this.was;
    this.input = InputState.new({ value: this.text, placeholder: "Name" });
    const dot = this.was.lastIndexOf(".");
    if (this.text) this.input.set_selected_range({ start: 0, end: dot > 0 ? dot : this.was.length });
    this.input.on("change", (_e, cx2) => {
      this.text = this.input.value();
      cx2.notify();
    });
    this.input.on("submit", () => this.submit());
    this.inputFocused = true;
    this.input.on("focus", (_e, cx2) => {
      this.inputFocused = true;
      cx2.notify();
    });
    this.input.on("blur", (_e, cx2) => {
      this.inputFocused = false;
      cx2.notify();
    });
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.handle = cx.focus_handle();
  }
  submit() {
    const p = props3(), n = p.naming ?? {};
    const name = this.text.trim();
    if (nameError(name) !== null) return;
    if (this.make) request({ op: "make", root: n.root, on: n.on, to: join(n.into ?? "", name), dir: this.make === "folder" });
    else if (name !== this.was) request({ op: "move", root: n.root, on: n.on, from: n.path, to: join(parent(n.path), name) });
    closeOverlay3(p.overlay);
  }
  render() {
    const t = theme3();
    const p = props3() ?? {}, n = p.naming ?? {};
    const title = this.make ? `New ${this.make} in “${base(n.into || n.root || "")}”` : `Rename “${this.was}”`;
    const error = nameError(this.text.trim());
    const ok = error === null;
    const button = (id, text, primary, action) => h_flex3().id(id).h(32).px(14).items_center().rounded(8).border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer().when(primary && !ok, (el) => el.opacity(0.5)).hover((s) => s.opacity(0.88)).on_click(action).child(text);
    return v_flex3().id("naming").track_focus(this.handle).on_key_down((e, cx) => {
      if (e.key === "escape") {
        closeOverlay3(p.overlay);
        cx.stop_propagation();
      }
    }).w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground).child(h_flex3().items_center().gap(8).child(div4().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(title)).child(div4().flex_none().text_size(11).text_color(t.dim).child(formatShortcut("escape", window5()?.platform === "macos")))).child(div4().pt(16).pb(7).text_size(11.5).text_color(t.dim).child("Name")).child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(error ? t.blocked : this.inputFocused ? t.accent : t.input).bg(t.background).text_size(12.8).text_color(t.foreground)).child(div4().h(18).pt(5).text_size(11).text_color(t.blocked).child(error ?? "")).child(h_flex3().pt(14).gap(8).justify_end().child(button("nm-cancel", "Cancel", false, () => closeOverlay3(p.overlay))).child(button("nm-save", this.make ? "Create" : "Rename", true, () => this.submit())));
  }
};

// src/map.js
var FILE2 = "text";
var FOLDER = "folder";
var NAMES = { ".arcconfig": "config", ".babelrc": "config", ".babelrc.cjs": "config", ".babelrc.js": "config", ".babelrc.json": "config", ".bash_aliases": "shell", ".bash_login": "shell", ".bash_logout": "shell", ".bash_profile": "shell", ".bashrc": "shell", ".bazelrc": "bazelConfig", ".bazelversion": "bazelConfig", ".browserslistrc": "config", ".bzrignore": "ignored", ".c8rc": "config", ".caddy": "caddy", ".cfignore": "ignored", ".clang-format": "clangFormat", ".clang-tidy": "config", ".clangd": "config", ".commitlintrc": "config", ".commitlintrc.cjs": "config", ".commitlintrc.js": "config", ".commitlintrc.json": "config", ".commitlintrc.ts": "config", ".commitlintrc.yaml": "config", ".commitlintrc.yml": "config", ".containerignore": "ignored", ".coveragerc": "config", ".cursorignore": "ignored", ".czrc": "config", ".dockerignore": "ignored", ".dvcignore": "ignored", ".editorconfig": "editorConfig", ".env": "env", ".env.db": "env", ".env.development": "env", ".env.development.local": "env", ".env.example": "env", ".env.local": "env", ".env.production": "env", ".env.production.local": "env", ".env.test": "env", ".env.test.local": "env", ".envrc": "shell", ".eslintignore": "eslint", ".eslintrc": "eslint", ".eslintrc.cjs": "eslint", ".eslintrc.js": "eslint", ".eslintrc.json": "eslint", ".eslintrc.ts": "eslint", ".eslintrc.yaml": "eslint", ".eslintrc.yml": "eslint", ".fdignore": "ignored", ".flake8": "config", ".flaskenv": "env", ".gcloudignore": "ignored", ".gemrc": "config", ".git-blame-ignore-revs": "gitignore", ".gitattributes": "gitignore", ".gitconfig": "gitignore", ".gitignore": "ignored", ".gitignore_global": "gitignore", ".gitkeep": "gitignore", ".gitmodules": "gitignore", ".graphqlrc": "graphqlConfig", ".graphqlrc.js": "graphqlConfig", ".graphqlrc.json": "graphqlConfig", ".graphqlrc.ts": "graphqlConfig", ".graphqlrc.yaml": "graphqlConfig", ".graphqlrc.yml": "graphqlConfig", ".helmignore": "ignored", ".hgignore": "ignored", ".hgrc": "config", ".huskyrc": "config", ".ignore": "ignored", ".irbrc": "ruby", ".jshintrc": "jsHint", ".kshrc": "shell", ".lintstagedrc": "config", ".lintstagedrc.cjs": "config", ".lintstagedrc.js": "config", ".lintstagedrc.json": "config", ".lintstagedrc.mjs": "config", ".lintstagedrc.yaml": "config", ".lintstagedrc.yml": "config", ".luacheckrc": "lua", ".mailmap": "gitignore", ".markdownlintrc": "config", ".markdownlintrc.json": "config", ".markdownlintrc.yaml": "config", ".markdownlintrc.yml": "config", ".node-version": "nodejs", ".npmignore": "npm", ".npmrc": "npm", ".nvmrc": "nodejs", ".nycrc": "config", ".pnpmfile.cjs": "pnpm", ".postcssrc": "postcss", ".postcssrc.json": "postcss", ".prettierignore": "ignored", ".prettierrc": "prettier", ".prettierrc.cjs": "prettier", ".prettierrc.cts": "prettier", ".prettierrc.js": "prettier", ".prettierrc.json": "prettier", ".prettierrc.json5": "prettier", ".prettierrc.mjs": "prettier", ".prettierrc.mts": "prettier", ".prettierrc.toml": "prettier", ".prettierrc.ts": "prettier", ".prettierrc.yaml": "prettier", ".prettierrc.yml": "prettier", ".profile": "shell", ".pryrc": "ruby", ".pylintrc": "config", ".pypirc": "config", ".python-version": "config", ".releaserc": "config", ".renovaterc": "config", ".replit": "toml", ".rgignore": "ignored", ".rprofile": "r", ".ruby-version": "config", ".slugignore": "ignored", ".stylelintignore": "ignored", ".stylelintrc": "stylelint", ".stylelintrc.cjs": "stylelint", ".stylelintrc.js": "stylelint", ".stylelintrc.json": "stylelint", ".stylelintrc.mjs": "stylelint", ".stylelintrc.yaml": "stylelint", ".stylelintrc.yml": "stylelint", ".swcrc": "config", ".swcrc.json": "config", ".terraformrc": "terraform", ".tool-versions": "config", ".vscodeignore": "ignored", ".watchmanconfig": "config", ".worktreeinclude": "gitignore", ".yarnrc": "yarn", ".yarnrc.yml": "yarn", ".zlogin": "shell", ".zlogout": "shell", ".zprofile": "shell", ".zshenv": "shell", ".zshrc": "shell", "__init__.py": "pythonConsole", "_clang-format": "clangFormat", "angular.json": "angularJS", "apkbuild": "shell", "appfile": "ruby", "artisan": "php", "babel.config.json": "config", "bb.edn": "clojure", "brewfile": "ruby", "bsdmakefile": "makefile", "build": "bazel", "build.bazel": "bazel", "build.gradle": "gradle", "build.pl": "perl", "bun.lock": "lock", "bun.lockb": "lock", "cabal.project": "haskell", "caddyfile": "caddy", "capfile": "ruby", "cargo.lock": "cargoLock", "cargo.toml": "cargo", "chart.lock": "helm", "chart.yaml": "helm", "citation.cff": "yaml", "cmakecache.txt": "config", "cmakelists.txt": "CMake", "cmakepresets.json": "CMake", "cmakeuserpresets.json": "CMake", "compose.dev.yaml": "docker", "compose.dev.yml": "docker", "compose.local.yaml": "docker", "compose.local.yml": "docker", "compose.override.yaml": "docker", "compose.override.yml": "docker", "compose.prod.yaml": "docker", "compose.prod.yml": "docker", "compose.production.yaml": "docker", "compose.production.yml": "docker", "compose.staging.yaml": "docker", "compose.staging.yml": "docker", "compose.test.yaml": "docker", "compose.test.yml": "docker", "compose.yaml": "docker", "compose.yml": "docker", "conftest.py": "pythonTests", "containerfile": "docker", "containerfile.dev": "docker", "containerfile.prod": "docker", "containerfile.test": "docker", "copying": "license", "copyright": "license", "cpanfile": "perl", "credentials": "config", "dangerfile": "ruby", "deno.lock": "lock", "deps.edn": "clojure", "dev-requirements.txt": "requirements", "directory.build.props": "properties", "directory.build.targets": "properties", "directory.packages.props": "properties", "docker-compose.dev.yaml": "docker", "docker-compose.dev.yml": "docker", "docker-compose.local.yaml": "docker", "docker-compose.local.yml": "docker", "docker-compose.override.yaml": "docker", "docker-compose.override.yml": "docker", "docker-compose.prod.yaml": "docker", "docker-compose.prod.yml": "docker", "docker-compose.production.yaml": "docker", "docker-compose.production.yml": "docker", "docker-compose.staging.yaml": "docker", "docker-compose.staging.yml": "docker", "docker-compose.test.yaml": "docker", "docker-compose.test.yml": "docker", "docker-compose.yaml": "docker", "docker-compose.yml": "docker", "dockerfile": "docker", "dockerfile.alpine": "docker", "dockerfile.backend": "docker", "dockerfile.base": "docker", "dockerfile.build": "docker", "dockerfile.ci": "docker", "dockerfile.debug": "docker", "dockerfile.dev": "docker", "dockerfile.frontend": "docker", "dockerfile.local": "docker", "dockerfile.postgres": "docker", "dockerfile.prod": "docker", "dockerfile.production": "docker", "dockerfile.release": "docker", "dockerfile.staging": "docker", "dockerfile.test": "docker", "dune": "dune", "dune-project": "dune", "eslint.config.cjs": "eslint", "eslint.config.cts": "eslint", "eslint.config.js": "eslint", "eslint.config.mjs": "eslint", "eslint.config.mts": "eslint", "eslint.config.ts": "eslint", "fastfile": "ruby", "gemfile": "rubyGems", "gemfile.lock": "rubyGems", "gnumakefile": "makefile", "go.mod": "goMod", "go.sum": "goSum", "go.work": "goWork", "go.work.sum": "goSum", "gradle-wrapper.properties": "gradle", "gradle.properties": "gradle", "gradlew": "gradle", "gradlew.bat": "gradle", "graphql.config.cjs": "graphqlConfig", "graphql.config.js": "graphqlConfig", "graphql.config.json": "graphqlConfig", "graphql.config.mjs": "graphqlConfig", "graphql.config.ts": "graphqlConfig", "graphql.config.yaml": "graphqlConfig", "graphql.config.yml": "graphqlConfig", "guardfile": "ruby", "hgrc": "config", "jenkinsfile": "jenkins", "jest.config.cjs": "jest", "jest.config.cts": "jest", "jest.config.js": "jest", "jest.config.json": "jest", "jest.config.mjs": "jest", "jest.config.mts": "jest", "jest.config.ts": "jest", "jsconfig.json": "config", "justfile": "config", "kbuild": "makefile", "licence": "license", "licence.md": "license", "licence.txt": "license", "license": "license", "license-apache": "license", "license-mit": "license", "license.md": "license", "license.txt": "license", "main.go": "goRunApplication", "makefile": "makefile", "makefile.am": "makefile", "makefile.in": "makefile", "makefile.pl": "perl", "manifest.mf": "manifest", "meson.build": "meson", "meson.options": "meson", "meson_options.txt": "meson", "module.bazel": "bazel", "mvnw": "maven", "mvnw.cmd": "maven", "mypy.ini": "config", "npm-shrinkwrap.json": "npm", "openapi.json": "openApi", "openapi.yaml": "openApi", "openapi.yml": "openApi", "package-lock.json": "npm", "package.json": "npm", "package.resolved": "lock", "pipfile": "toml", "pkgbuild": "shell", "pnpm-lock.yaml": "pnpm", "pnpm-workspace.yaml": "pnpm", "podfile": "cocoaPods", "podfile.lock": "cocoaPods", "pom.xml": "maven", "postcss.config.cjs": "postcss", "postcss.config.js": "postcss", "postcss.config.mjs": "postcss", "postcss.config.mts": "postcss", "postcss.config.ts": "postcss", "prettier.config.cjs": "prettier", "prettier.config.cts": "prettier", "prettier.config.js": "prettier", "prettier.config.mjs": "prettier", "prettier.config.mts": "prettier", "prettier.config.ts": "prettier", "procfile": "config", "project.clj": "clojure", "pylintrc": "config", "pyproject.toml": "toml", "pytest.ini": "config", "rakefile": "rakeTask", "readme": "readme", "readme.txt": "readme", "requirements-ci.txt": "requirements", "requirements-dev.txt": "requirements", "requirements-docs.txt": "requirements", "requirements-lint.txt": "requirements", "requirements-prod.txt": "requirements", "requirements-test.txt": "requirements", "requirements.ci.txt": "requirements", "requirements.dev.in": "requirements", "requirements.docs.txt": "requirements", "requirements.in": "requirements", "requirements.lint.txt": "requirements", "requirements.prod.txt": "requirements", "requirements.txt": "requirements", "rust-toolchain": "cargo", "rust-toolchain.toml": "cargo", "sconscript": "python", "sconstruct": "python", "settings.gradle": "gradle", "setup.cfg": "config", "snakefile": "python", "steepfile": "ruby", "stylelint.config.cjs": "stylelint", "stylelint.config.js": "stylelint", "stylelint.config.mjs": "stylelint", "stylelint.config.ts": "stylelint", "swagger.json": "openApi", "swagger.yaml": "openApi", "swagger.yml": "openApi", "tailwind.config.cjs": "tailwind", "tailwind.config.js": "tailwind", "tailwind.config.mjs": "tailwind", "tailwind.config.mts": "tailwind", "tailwind.config.ts": "tailwind", "terraform.rc": "terraform", "tox.ini": "config", "tsconfig.app.json": "config", "tsconfig.base.json": "config", "tsconfig.build.json": "config", "tsconfig.json": "config", "tsconfig.lib.json": "config", "tsconfig.node.json": "config", "tsconfig.spec.json": "config", "tsconfig.test.json": "config", "unlicense": "license", "vagrantfile": "ruby", "vite.config.cjs": "vite", "vite.config.cts": "vite", "vite.config.js": "vite", "vite.config.mjs": "vite", "vite.config.mts": "vite", "vite.config.ts": "vite", "workspace": "bazel", "workspace.bazel": "bazel", "yarn.lock": "yarn" };
var EXTS = { "7z": "archive", "a": "binaryData", "aab": "archive", "aar": "archive", "accdb": "dbms", "adoc": "asciidoc", "apk": "archive", "app.src": "erlang", "arb": "json", "as": "actionScript", "asciidoc": "asciidoc", "ash": "shell", "asm": "asm", "astro": "astro", "atom": "xml", "avif": "image", "avsc": "json", "axaml": "xml", "bash": "shell", "bat": "microsoftWindows", "bats": "shell", "bazel": "bazel", "bb": "clojure", "bbx": "latex", "beam": "beam", "bib": "latex", "bin": "binaryData", "bmp": "image", "bpmn": "schema", "bz2": "archive", "bzl": "bazel", "c": "c", "c++": "cpp", "c++m": "cpp", "caddy": "caddy", "cbx": "latex", "cc": "cpp", "ccm": "cpp", "cfg": "config", "cgi": "perl", "cjs": "javaScript", "class": "javaClass", "clj": "clojure", "cljc": "clojure", "cljd": "clojure", "cljs": "clojure", "cls": "latex", "cmake": "CMake", "cmd": "microsoftWindows", "cnf": "config", "code-snippets": "json", "code-workspace": "json", "command": "shell", "conf": "config", "config": "config", "config.cjs": "config", "config.cts": "config", "config.js": "config", "config.mjs": "config", "config.mts": "config", "config.ts": "config", "containerfile": "docker", "cpp": "cpp", "cppm": "cpp", "crx": "archive", "cs": "cs", "cshtml": "cshtml", "csproj": "csproj", "css": "css", "csv": "csv", "csx": "cs", "cts": "typeScript", "cu": "cu", "cuh": "cuh", "cxx": "cpp", "cxxm": "cpp", "d": "d", "dart": "dart", "dash": "shell", "dat": "binaryData", "db": "dbms", "db3": "dbms", "dbf": "dbms", "ddl": "sql", "deb": "archive", "desktop": "config", "di": "d", "diff": "patch", "djhtml": "html", "dll": "microsoftWindows", "dmg": "archive", "dml": "sql", "doc": "documentation", "dockerfile": "docker", "dockerignore": "ignored", "docx": "documentation", "dot": "graphviz", "dtx": "latex", "dylib": "binaryData", "ear": "archive", "edn": "clojure", "eex": "eex", "egg": "archive", "entitlements": "xml", "env": "env", "env.ci": "env", "env.db": "env", "env.defaults": "env", "env.dev": "env", "env.development": "env", "env.development.local": "env", "env.example": "env", "env.local": "env", "env.preview": "env", "env.prod": "env", "env.production": "env", "env.production.local": "env", "env.qa": "env", "env.sample": "env", "env.stage": "env", "env.staging": "env", "env.template": "env", "env.test": "env", "env.test.local": "env", "env.vault": "env", "eot": "font", "erb": "erbFile", "erl": "erlang", "escript": "erlang", "ex": "elixir", "exe": "application", "exs": "elixir", "feature": "cucumber", "fish": "shell", "frm": "dbms", "fs": "fsharp", "fsi": "fsharp", "fsproj": "xml", "fsx": "fsharp", "ftl": "freemarker", "ftlh": "freemarker", "ftlx": "freemarker", "fxml": "xml", "gd": "gdscript", "gdshader": "gdshader", "gdshaderinc": "gdshader", "gem": "rubyGems", "gemspec": "rubyGems", "geojson": "json", "gif": "image", "gitignore": "ignored", "gleam": "gleam", "go": "go", "godot": "godot", "gohtml": "goTemplate", "gotmpl": "goTemplate", "gql": "graphql", "gradle": "gradle", "gradle.kts": "kotlinGradleScript", "graphql": "graphql", "graphqls": "graphql", "groovy": "groovy", "gsh": "groovy", "gv": "graphviz", "gvy": "groovy", "gy": "groovy", "gz": "archive", "h": "h", "h++": "h", "haml": "haml", "har": "json", "hcl": "hcl", "heex": "eex", "heic": "image", "hh": "h", "hpp": "h", "hrl": "erlang", "hs": "haskell", "hs-boot": "haskell", "hsig": "haskell", "htm": "html", "html": "html", "html.j2": "jinja", "html.tmpl": "html", "http": "http", "hxx": "h", "ibd": "dbms", "icns": "image", "ico": "image", "idl": "idl", "iml": "xml", "import": "godot", "inf": "config", "ini": "config", "inl": "cpp", "ino": "ino", "ins": "latex", "ipa": "archive", "ipp": "cpp", "ipynb": "jupyter", "iso": "archive", "ixx": "cpp", "j2": "jinja", "jar": "archive", "java": "java", "jbuilder": "ruby", "jinja": "jinja", "jinja2": "jinja", "jl": "julia", "jnlp": "xml", "jpeg": "image", "jpg": "image", "js": "javaScript", "json": "json", "json5": "json", "jsonc": "json", "jsonl": "json", "jsp": "jsp", "jspf": "jsp", "jsph": "jsp", "jspx": "jspx", "jsx": "jsx", "ksh": "shell", "kt": "kotlin", "kts": "kotlinScript", "leex": "eex", "less": "less", "lhs": "haskell", "lib": "binaryData", "lock": "lock", "lockb": "lock", "log": "log", "ltx": "latex", "lua": "lua", "luau": "lua", "m": "m", "mak": "makefile", "make": "makefile", "map": "sourceMap", "markdown": "markdown", "md": "markdown", "mdb": "dbms", "mdown": "markdown", "mdwn": "markdown", "mdx": "mdx", "mill": "scala", "mjs": "javaScript", "mk": "makefile", "mkd": "markdown", "mkdn": "markdown", "ml": "ocaml", "mli": "ocaml", "mll": "ocaml", "mly": "ocaml", "mm": "m", "msi": "microsoftWindows", "mts": "typeScript", "mustache": "handlebars", "mysql": "sql", "ndf": "dbms", "ndjson": "json", "neon": "config", "neon.dist": "config", "nim": "anyType", "nix": "nix", "nomad": "hcl", "nupkg": "archive", "nuspec": "xml", "o": "binaryData", "ods": "csv", "odt": "documentation", "opam": "opam", "ora": "dbms", "otf": "font", "patch": "patch", "pcss": "postcss", "pdf": "pdf", "pgsql": "sql", "phar": "archive", "php": "php", "php3": "php", "php4": "php", "php5": "php", "phps": "php", "phpt": "php", "phtml": "php", "pkg": "archive", "pkr.hcl": "hcl", "pl": "perl", "plist": "xml", "pm": "perl", "png": "image", "pod": "perl", "podspec": "cocoaPods", "pom": "xml", "postcss": "postcss", "prefs": "properties", "prisma": "prisma", "properties": "properties", "props": "xml", "proto": "protoFile", "ps1": "powershell", "psd1": "powershell", "psgi": "perl", "psm1": "powershell", "psql": "sql", "psrc": "powershell", "pssc": "powershell", "pxd": "python", "py": "python", "pyc": "python", "pyd": "binaryData", "pyi": "python", "pyw": "python", "pyx": "python", "r": "r", "rake": "rakeTask", "rar": "archive", "razor": "cshtml", "rb": "ruby", "rbi": "ruby", "reg": "config", "regexp": "regexp", "rego": "rego", "rej": "patch", "rest": "http", "resx": "xml", "rhtml": "ruby", "rockspec": "lua", "ronn": "markdown", "rpm": "archive", "rprofile": "r", "rs": "rustFile", "rss": "xml", "rst": "rst", "rtf": "documentation", "ru": "ruby", "s": "asm", "sass": "sass", "sbt": "scala", "sc": "scala", "scala": "scala", "schema.json": "jsonSchema", "scss": "sass", "service": "config", "sh": "shell", "shtml": "html", "slim": "slim", "slint": "slint", "sln": "solution", "slnf": "solution", "slnx": "solution", "so": "binaryData", "socket": "config", "sol": "anyType", "spec.js": "jsTest", "spec.jsx": "jsxTest", "spec.ts": "tsTest", "spec.tsx": "tsxTest", "sql": "sql", "sqlite": "dbms", "sqlite3": "dbms", "stories.js": "storybook", "stories.jsx": "storybook", "stories.mdx": "storybook", "stories.svelte": "storybook", "stories.ts": "storybook", "stories.tsx": "storybook", "stories.vue": "storybook", "storyboard": "xml", "stringsdict": "xml", "sty": "latex", "styl": "stylus", "sv": "anyType", "svelte": "svelte", "svg": "image", "swift": "swift", "swiftinterface": "swift", "tag": "jsp", "tagf": "jsp", "tagx": "jsp", "tar": "archive", "targets": "xml", "test.js": "jsTest", "test.jsx": "jsxTest", "test.ts": "tsTest", "test.tsx": "tsxTest", "tex": "latex", "text": "text", "tf": "terraform", "tftest.hcl": "terraform", "tfvars": "terraform", "tgz": "archive", "tif": "image", "tiff": "image", "timer": "config", "tld": "xml", "tmpl": "goTemplate", "tofu": "terraform", "toml": "toml", "topojson": "json", "tpl": "goTemplate", "tpp": "cpp", "tres": "godot", "ts": "typeScript", "tscn": "godot", "tsv": "csv", "tsx": "react", "ttf": "font", "txt": "text", "typ": "typst", "url": "config", "v": "anyType", "vbproj": "xml", "vsix": "archive", "vue": "vueJs", "war": "archive", "wasm": "binaryData", "wat": "anyType", "webmanifest": "json", "webp": "image", "whl": "archive", "wit": "anyType", "woff": "font", "woff2": "font", "workbook": "markdown", "wsdl": "wsdl", "xaml": "xml", "xcconfig": "config", "xcscheme": "xml", "xcstrings": "json", "xhtml": "xhtml", "xib": "xml", "xlf": "xml", "xliff": "xml", "xls": "csv", "xlsx": "csv", "xml": "xml", "xml.dist": "xml", "xsd": "xsd", "xsl": "xml", "xslt": "xml", "xz": "archive", "yaml": "yaml", "yaml.dist": "yaml", "yml": "yaml", "yml.dist": "yaml", "zig": "zig", "zip": "archive", "zon": "zig", "zsh": "shell", "zst": "archive" };
var FOLDERS = { ".agents": "folder_idea", ".angular": "folder_excluded", ".antigravity": "folder_idea", ".antigravitycli": "folder_idea", ".astro": "folder_excluded", ".aws-sam": "folder_excluded", ".build": "folder_excluded", ".cache": "folder_excluded", ".claude": "folder_idea", ".codearts": "folder_idea", ".codegeex": "folder_idea", ".codegraph": "folder_idea", ".codex": "folder_idea", ".comate": "folder_idea", ".config": "folder_settings", ".cursor": "folder_idea", ".dart_tool": "folder_excluded", ".docusaurus": "folder_excluded", ".eggs": "folder_excluded", ".expo": "folder_excluded", ".fittencode": "folder_idea", ".gigacode": "folder_idea", ".git": "folder_git", ".gitee": "folder_git", ".githooks": "folder_git", ".github": "folder_github", ".gitlab": "folder_git", ".gradle": "folder_excluded", ".husky": "folder_git", ".hypothesis": "folder_excluded", ".idea": "folder_idea", ".iflycode": "folder_idea", ".ipynb_checkpoints": "folder_excluded", ".joycoder": "folder_idea", ".lingma": "folder_idea", ".marscode": "folder_idea", ".mvn": "folder_maven", ".mypy_cache": "folder_excluded", ".netlify": "folder_excluded", ".next": "folder_excluded", ".nox": "folder_excluded", ".nuxt": "folder_excluded", ".nyc_output": "folder_excluded", ".omo": "folder_idea", ".opencode": "folder_idea", ".output": "folder_excluded", ".parcel-cache": "folder_excluded", ".pnpm-store": "folder_excluded", ".pytest_cache": "folder_excluded", ".qoder": "folder_idea", ".ruff_cache": "folder_excluded", ".run": "folder_run", ".sass-cache": "folder_excluded", ".serverless": "folder_excluded", ".sisyphus": "folder_idea", ".svelte-kit": "folder_excluded", ".swiftpm": "folder_excluded", ".terraform": "folder_excluded", ".tox": "folder_excluded", ".trae": "folder_idea", ".turbo": "folder_excluded", ".venv": "folder_excluded", ".vercel": "folder_excluded", ".vite": "folder_excluded", ".vscode": "folder_idea", ".windsurf": "folder_idea", ".workbuddy": "folder_idea", ".wrangler": "folder_excluded", ".zed": "folder_idea", "__fixtures__": "folder_test_resources_root", "__generated__": "folder_generated", "__mocks__": "folder_test_resources_root", "__pycache__": "folder_excluded", "__snapshots__": "folder_test_resources_root", "__tests__": "folder_test_root", "android": "folder_android", "asset": "folder_resources", "assets": "folder_resources", "bower_components": "folder_excluded", "build": "folder_excluded", "cache": "folder_excluded", "classes": "folder_compiled", "cmd": "folder_project", "conf": "folder_settings", "config": "folder_settings", "configs": "folder_settings", "configuration": "folder_settings", "coverage": "folder_excluded", "database": "folder_database", "db": "folder_database", "deriveddata": "folder_excluded", "dist": "folder_excluded", "doc": "folder_docs", "docs": "folder_docs", "documentation": "folder_docs", "e2e": "folder_test_root", "fixtures": "folder_test_resources_root", "framework": "folder_framework", "frameworks": "folder_framework", "gen": "folder_generated", "generated": "folder_generated", "git": "folder_git", "github": "folder_github", "helper": "folder_helpers", "helpers": "folder_helpers", "htdocs": "folder_www", "htmlcov": "folder_excluded", "integration": "folder_test_root", "internal": "folder_module", "ios": "folder_ios", "jspm_packages": "folder_excluded", "lib": "folder_library", "libs": "folder_library", "log": "folder_log", "logs": "folder_log", "macos": "folder_ios", "migration": "folder_migrations", "migrations": "folder_migrations", "mocks": "folder_test_resources_root", "node_modules": "folder_excluded", "obj": "folder_excluded", "out": "folder_excluded", "packages": "folder_package", "pkg": "folder_package", "pods": "folder_excluded", "public": "folder_resources_root", "public_html": "folder_www", "qoder": "folder_idea", "res": "folder_resources", "resources": "folder_resources_root", "run": "folder_run", "script": "folder_run", "scripts": "folder_run", "server": "folder_server", "settings": "folder_settings", "source": "folder_source_root", "sources": "folder_source_root", "spec": "folder_test_root", "specs": "folder_test_root", "src": "folder_source_root", "static": "folder_resources_root", "target": "folder_excluded", "temp": "folder_excluded", "template": "folder_templates", "templates": "folder_templates", "test": "folder_test_root", "testdata": "folder_test", "tests": "folder_test_root", "tmp": "folder_excluded", "util": "folder_helpers", "utils": "folder_helpers", "vendor": "folder_vendor", "venv": "folder_excluded", "web": "folder_www", "windows": "folder_windows", "workbuddy": "folder_idea", "www": "folder_www", "wwwroot": "folder_www", "xcuserdata": "folder_excluded" };

// src/icons.js
var at = (icon, dark) => `mods/file-explorer/icons/${icon}_${dark ? "dark" : "light"}.svg`;
var find = (table, name) => Object.hasOwn(table, name) ? table[name] : null;
function fileIcon(name, dark) {
  const n = name.toLowerCase();
  let icon = find(NAMES, n);
  for (let dot = n.indexOf("."); !icon && dot !== -1; dot = n.indexOf(".", dot + 1)) icon = find(EXTS, n.slice(dot + 1));
  return at(icon ?? FILE2, dark);
}
var folderIcon = (name, dark) => at(find(FOLDERS, name.toLowerCase()) ?? FOLDER, dark);

// ../repo-changes/open.js
import { spaces, shared as shared2, setShared as setShared2, run as run3, exec as exec4, notify as notify3 } from "herdr";

// ../repo-changes/src/markdown.js
var isMarkdown = (path) => /\.(md|markdown|mdx)$/i.test(path);

// ../repo-changes/open.js
var MOD3 = "repo-changes";
var SHOWN = `${MOD3}.shown`;
var tabs = (s) => (s?.tabs ?? []).map((t) => t.id);
var opening = /* @__PURE__ */ new Set();
async function openFile({ root, path, on = null, range: range2 = null, changes = false, file = `${root}/${path}` }) {
  const key2 = range2 ? `${range2.from}..${range2.to}` : changes && isMarkdown(path) ? "changes" : null, shown = shared2(SHOWN) ?? {};
  const open2 = tabs(spaces().find((s) => s.active)).find((tab) => shown[tab]?.path === file && shown[tab].on === on && (shown[tab].range ?? null) === key2);
  if (open2) return run3("tab.select", { id: open2 });
  const id = JSON.stringify([file, on, key2]);
  if (opening.has(id)) return;
  opening.add(id);
  try {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const r = await exec4("herdr-app", ["do", "tab.new", JSON.stringify({ mod: MOD3, name: range2 ? `${name} @ ${range2.title}` : name, props: { diff: { root, path, on, ...range2 ? { range: range2 } : {}, ...key2 === "changes" ? { changes } : {} } } })]);
    if (r.code !== 0) throw new Error(r.stderr || r.stdout);
    const live = new Set(spaces().flatMap(tabs));
    setShared2(SHOWN, { ...Object.fromEntries(Object.entries(shared2(SHOWN) ?? {}).filter(([tab]) => live.has(tab))), [JSON.parse(r.stdout).tab]: { path: file, on, range: key2 } });
  } catch (e) {
    notify3({ title: "Couldn't open it", body: String(e?.message ?? e), level: "error" });
  } finally {
    opening.delete(id);
  }
}

// src/main.js
var MOD4 = "file-explorer";
var EDITOR = "repo-changes";
var CLEAR = "#00000000";
var DRAG_FROM = 2;
var HEAD = 43;
var BARE_HEAD = 32;
var UNDO_FOR = 5 * 6e4;
var NONE = /* @__PURE__ */ new Set();
async function doubleClickMs(platform) {
  if (platform === "linux") return 400;
  const result = await (platform === "macos" ? exec5("/usr/bin/osascript", ["-l", "JavaScript", "-e", 'ObjC.import("AppKit"); Math.ceil($.NSEvent.doubleClickInterval * 1000)'], { timeout: 2e3 }) : exec5("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemInformation]::DoubleClickTime"], { timeout: 2e3 })).catch(() => null);
  const ms = Number(result?.stdout);
  return result?.code === 0 && Number.isFinite(ms) && ms > 0 ? ms : 1e3;
}
function inSheet() {
  const walk = (node, inside) => {
    if (!node || typeof node !== "object") return null;
    const here = inside || node.id === "sheet";
    if (node.content?.mod === MOD4) return here;
    for (const child of node.children ?? []) {
      const found2 = walk(child, here);
      if (found2 !== null) return found2;
    }
    return null;
  };
  return walk(layout(), false) === true;
}
var mix = (a, b) => !a || a === b ? b : a === "U" || b === "U" ? "U" : "M";
var markColor = (t, mark) => mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked;
function failed(r) {
  if (r.op === "clip") return "Couldn't copy it to the clipboard";
  if (r.op === "trash") return `Couldn't move it to the ${trashName()}`;
  if (r.op === "copy") return "Couldn't duplicate it";
  if (r.op === "make") return `Couldn't create the ${r.dir ? "folder" : "file"}`;
  if (r.op === "restore") return "Couldn't put it back";
  if (r.op === "delete") return r.paths?.length > 1 ? "Couldn't delete them" : "Couldn't delete it";
  const what = parent(r.from) === parent(r.to) ? "rename" : "move";
  return r.undo ? `Couldn't undo the ${what}` : `Couldn't ${what} it`;
}
function failedMany(r, k, n) {
  const of = `${k} of ${n} items`;
  if (r.op === "trash") return `Couldn't move ${of} to the ${trashName()}`;
  if (r.op === "restore") return `Couldn't put ${of} back`;
  return r.undo ? `Couldn't move ${of} back` : `Couldn't move ${of}`;
}
var secondary = (m) => Boolean(window6()?.platform === "macos" ? m?.platform : m?.control);
function reverse(r, done) {
  if (r.undo) return null;
  if (r.op === "move") return { op: "move", root: r.root, on: r.on, from: r.to, to: r.from, undo: true };
  if (r.op === "trash" && done.trashed) return { op: "restore", root: r.root, on: r.on, trashed: done.trashed, to: r.from, undo: true };
  return null;
}
function keyOf(action) {
  const bound = keys().find((k) => k.action === action && !k.keys.includes(" "));
  return bound ? formatShortcut(bound.keys, window6()?.platform === "macos") : null;
}
var undoKey = () => keyOf(`${MOD4}.undo`);
var held = /* @__PURE__ */ new Map();
function terminalFolder(space, tab) {
  const all = panes2().filter((p) => p.terminal && p.cwd), tabs2 = new Set((space?.tabs ?? []).map((t) => t.id));
  return (all.find((p) => p.tab === tab) ?? all.find((p) => tabs2.has(p.tab)))?.cwd ?? null;
}
function location() {
  const space = spaces2().find((s) => s.active), f = focused2();
  const pane = f?.pane ? panes2().find((p) => p.pane === f.pane) : null;
  const before = pane?.mod && (held.get(pane.tab) ?? held.get(space?.id));
  if (before) return before;
  const on = f?.pane === null ? f.terminal?.includes("/") ? f.terminal.split("/")[0] : null : space?.machine ?? null;
  const at2 = { cwd: pane?.cwd || f?.cwd || terminalFolder(space, pane?.tab ?? f?.tab) || space?.folder, on, space: space?.id };
  if (pane && !pane.mod) held.set(pane.tab, at2).set(space?.id, at2);
  return at2;
}
var key = () => JSON.stringify(location());
var PER_FOLDER = 500;
var TOTAL = 5e3;
async function directory(path, on) {
  const windowsDirectory = async () => {
    const script2 = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
      & { param($p)
        @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object {
          $dir = $_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))
          @{ name=$_.Name; dir=$dir; gitMarker=($dir -and (Test-Path -LiteralPath (Join-Path $_.FullName '.git'))) }
        }) | ConvertTo-Json -Compress
      } '${path.replace(/['‘’‚‛]/g, "$&$&")}'`;
    const r2 = await exec5("powershell", ["-NoProfile", "-Command", script2], { on });
    if (r2.code !== 0) throw new Error(r2.stderr || "Cannot list this folder");
    const result = JSON.parse(r2.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window6()?.platform === "windows" && !settings3()?.wsl) return windowsDirectory();
  const script = `n=0
    for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do
      [ -e "$p" ] || [ -L "$p" ] || continue
      name=\${p##*/}
      [ "$name" = .git ] && continue
      kind=f
      if [ -d "$p" ]; then
        kind=d
        if [ -d "$p/.git" ] || [ -f "$p/.git" ]; then kind=g; fi
      fi
      printf "%s\\0%s\\0" "$kind" "$name"
      n=$((n+1)); [ "$n" -gt 500 ] && break
    done
    test -d "$1"`;
  let r;
  try {
    r = await sh(["-c", script, "files", path], { on });
  } catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] !== "f", gitMarker: fields[i] === "g" });
  return out;
}
async function gitRoot(cwd, on, atRoot = false) {
  const args = ["rev-parse", "--show-toplevel"];
  if (atRoot) args.push("--show-prefix");
  const r = await exec5("git", args, { cwd, on }).catch(() => null);
  if (r?.code !== 0) return null;
  const end = atRoot ? /\r?\n\r?\n$/ : /\r?\n$/;
  return end.test(r.stdout) ? r.stdout.replace(end, "") : null;
}
var scans = globalThis[Symbol.for("file-explorer.repoStatus.v1")] ??= /* @__PURE__ */ new Map();
async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key2, scan] of scans) {
    if (scan.pollAt <= now || !scan.pollAt && scan.task.is_done()) scans.delete(key2);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt && (scan.started >= after || !urgent && Date.now() < scan.watchAt);
    if (!reusable && (!pending || visiting && scan.started !== void 0 && scan.started < after)) {
      if (!allowInactive && window6()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async (cx2) => {
        await cx2.sleep(25);
        if (!allowInactive && window6()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec5("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignored=matching"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(6e4, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(1e4, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue;
    return scan;
  }
  return null;
}
async function lineCounts(root, on, status) {
  const entries = status?.code === 0 ? status.stdout.split("\0").filter((e) => e && !e.startsWith("!!")) : [], lines = /* @__PURE__ */ new Map();
  if (entries.some((e) => !e.startsWith("??"))) {
    const diff = (against) => exec5("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", "diff", against, "--numstat", "-z", "--no-renames"], { cwd: root, on });
    let r = await diff("HEAD");
    if (r.code !== 0) r = await diff("--cached");
    for (const entry of r.stdout.split("\0")) {
      const [add, del, ...path] = entry.split("	");
      if (path.length) lines.set(path.join("	"), { add: Number(add) || 0, del: Number(del) || 0 });
    }
  }
  const fresh = entries.filter((e) => e.startsWith("??") && !e.endsWith("/")).slice(0, 1e3).map((e) => `./${e.slice(3)}`);
  if (fresh.length) {
    const r = await sh(["-c", `find "$@" -type f -size -2048 -exec grep -cI '' /dev/null {} +`, "sh", ...fresh], { cwd: root, on });
    for (const line of r.stdout.split("\n")) {
      const at2 = line.lastIndexOf(":");
      if (line.startsWith("./")) lines.set(line.slice(2, at2), { add: Number(line.slice(at2 + 1)), del: 0 });
    }
  }
  return lines;
}
function gitMarks(status, root, checkout = root, lines = /* @__PURE__ */ new Map()) {
  const marks = {}, changed = {}, ignored = /* @__PURE__ */ new Set();
  let marked = 0, rootMark;
  if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean)) {
    const xy = entry.slice(0, 2), relative = entry.slice(3), path = under(root, relative);
    if (xy === "!!") {
      if (ignored.size < TOTAL) ignored.add(path.replace(/\/$/, ""));
    } else if (marked++ < TOTAL) {
      const mark = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
      marks[path] = { mark, path: relative, group: xy[1] === " " ? "staged" : "unstaged", ...lines.get(relative) };
      rootMark = mix(rootMark, mark);
      for (let dir = parent(path); dir.length > root.length; dir = parent(dir)) changed[dir] = mix(changed[dir], mark);
    }
  }
  return { root, checkout, marks, changed, ignored, rootMark };
}
var EMPTY_GIT = gitMarks(null);
var IDS = /* @__PURE__ */ new WeakMap();
var ids = 0;
var BY_DIR = /* @__PURE__ */ new WeakMap();
function byDir(git) {
  let map = BY_DIR.get(git);
  if (map) return map;
  BY_DIR.set(git, map = /* @__PURE__ */ new Map());
  const note = (path, what) => {
    const dir = parent(path);
    map.set(dir, `${map.get(dir) ?? ""}
${path}${what}`);
  };
  for (const path in git.marks) {
    const m = git.marks[path];
    note(path, `:${m.mark}:${m.add}:${m.del}:${m.path}:${m.group}`);
  }
  for (const path in git.changed) note(path, `/${git.changed[path]}`);
  for (const path of git.ignored) note(path, "!");
  return map;
}
var idOf = (o) => {
  if (!o) return 0;
  let id = IDS.get(o);
  if (!id) IDS.set(o, id = ++ids);
  return id;
};
var Files = class extends View2 {
  init(_props, cx) {
    const p = props4();
    const Other = p?.menu ? Menu : p?.naming ? Naming : p?.confirm ? Confirm : null;
    if (Other) {
      this.other = new Other();
      this.other.init(cx);
      return;
    }
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle2.new();
    this.tree = [];
    this.cursor = null;
    this.kept = /* @__PURE__ */ new Map();
    this.pass = 0;
    this.edits = 0;
    this.saved = /* @__PURE__ */ new Map();
    this.entries = /* @__PURE__ */ new Map();
    this.folders = /* @__PURE__ */ new Set();
    this.pending = /* @__PURE__ */ new Set();
    this.git = EMPTY_GIT;
    this.nestedGit = /* @__PURE__ */ new Map();
    this.inIgnored = false;
    this.top = null;
    this.drag = null;
    this.over = null;
    this.last = null;
    this.lastAt = 0;
    this.turn = 0;
    this.selection = /* @__PURE__ */ new Set();
    this.anchor = null;
    this.refresh(cx);
    if (checking()) return;
    this.list = new Rows(cx);
    cx.timer.every(500, (cx2) => {
      const requested = !p?.overlay && shared3("file-explorer.folder")?.request;
      if (requested && key() !== this.context?.key) this.refresh(cx2);
      else this.refreshIfDue(cx2);
      if (requested) this.publishFolder();
    });
    cx.spawn(async (cx2) => {
      for (; ; ) {
        const command = await nextCommand();
        if (command === "undo") this.undo(cx2);
        if (command === "focus") {
          this.handle.focus();
          cx2.notify();
        }
        if (command === "reveal") this.reveal(cx2);
        if (command === "copy-path" || command === "copy-relative-path") this.copySelected(cx2, command === "copy-relative-path");
        if (command === "delete") this.removeSelected(cx2);
      }
    });
  }
  // Refreshes when it is time to: the window came back to the front after something changed,
  // the folder changed and the last scan's wait is over, or the poll is due. Never while the
  // window isn't active, or while a load runs.
  refreshIfDue(cx) {
    const active = window6()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || context.dirtyAt && now >= context.watchAt || now >= context.pollAt) this.refresh(cx);
  }
  // Watches the folder shown (here only), for as long as it is shown: the watch is the
  // context's, and cancelled when another folder is shown.
  watchRoot(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async (cx2) => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx2);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }
  current(context) {
    return this.context === context && key() === context.key;
  }
  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const cwd = path ? under(root, path) : root;
    let entries = [];
    try {
      entries = await directory(cwd, on);
    } catch (e) {
      if (!path) throw e;
    }
    for (const entry of entries) {
      if (!entry.gitMarker) continue;
      if (!this.current(context) || path && !this.folders.has(path)) return;
      entry.repo = await gitRoot(under(cwd, entry.name), on, true);
    }
    if (!this.current(context) || path && !this.folders.has(path)) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
    this.listDeleted();
  }
  // Puts the files git says are deleted, and their folders, in the lists read from disk.
  listDeleted() {
    for (const [dir, list] of this.entries) this.entries.set(dir, list.filter((e) => !e.gone));
    const added = /* @__PURE__ */ new Set(), top = under(this.root, "");
    for (const { marks } of [this.git, ...this.nestedGit.values()]) for (const [file, { mark }] of Object.entries(marks)) {
      if (mark !== "D" || !file.startsWith(top)) continue;
      for (let path = file.slice(top.length), dir = false; path; path = parent(path), dir = true) {
        const list = this.entries.get(parent(path));
        if (!list || list.some((e) => e.name === base(path))) continue;
        list.push({ name: base(path), dir, gone: true });
        added.add(list);
      }
    }
    for (const list of added) list.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  }
  // A folder's entries as they are on disk, uncut (drop()).
  listFolder(path, on) {
    return directory(path, on);
  }
  entry(path) {
    const name = base(path);
    return this.entries.get(parent(path))?.find((entry) => entry.name === name);
  }
  // `force`: this panel just changed a file (act(), bring()). The scan is then made after the
  // change, also while the window isn't active.
  refresh(cx, force = false) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders });
        this.context.watch?.pending?.cancel();
      }
      this.cursor = this.scrollTo = null;
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 };
      this.root = cwd;
      this.on = on;
      this.entries = /* @__PURE__ */ new Map();
      this.folders = new Set(saved?.folders);
      this.pending = /* @__PURE__ */ new Set();
      this.git = EMPTY_GIT;
      this.nestedGit = /* @__PURE__ */ new Map();
      this.error = null;
      this.limited = false;
      this.inIgnored = false;
      this.top = null;
      this.drag = null;
      this.over = null;
      this.last = null;
      this.selection = /* @__PURE__ */ new Set();
      this.anchor = null;
      this.loading = false;
      this.again = false;
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 1e4;
      return;
    }
    if (this.loading) {
      this.again = this.again === "force" || force ? "force" : true;
      return;
    }
    if (force || context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request2 = {
      after: visiting ? now + 1 : context.dirtyAt,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 1e4;
    if (checking()) return;
    this.loading = true;
    this.limited = false;
    cx.spawn(async (cx2) => {
      try {
        this.watchRoot(cwd, context, cx2);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          if (path && !this.folders.has(path)) continue;
          await this.loadFolder(path, context);
        }
        const root = await gitRoot(cwd, on);
        if (!this.current(context)) return;
        const repos = /* @__PURE__ */ new Map();
        if (root) repos.set("", root);
        for (const [dir, list] of this.entries) for (const e of list) if (e.repo) repos.set(join(dir, e.name), e.repo);
        const nestedGit = /* @__PURE__ */ new Map();
        let git = EMPTY_GIT, watchAt = Infinity, pollAt = Infinity, deferredWatchAt = Infinity;
        let covered = dirtyAtListing;
        for (const [path, repo] of repos) {
          const scan = await repoStatus(repo, on, request2, cx2, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started } = scan;
          pollAt = Math.min(pollAt, scan.pollAt);
          watchAt = Math.min(watchAt, scan.watchAt);
          covered = Math.min(covered, started);
          if (dirtyAtListing > started) deferredWatchAt = Math.min(deferredWatchAt, scan.watchAt);
          if (request2.urgent && request2.after > started) context.catchUp = true;
          const lines = await lineCounts(repo, on, status).catch(() => void 0);
          if (!this.current(context)) return;
          if (path) nestedGit.set(path, gitMarks(status, under(cwd, path), repo, lines));
          else git = gitMarks(status, root, root, lines);
        }
        context.watchAt = Number.isFinite(deferredWatchAt) ? deferredWatchAt : Number.isFinite(watchAt) ? watchAt : Date.now();
        context.pollAt = Number.isFinite(pollAt) ? pollAt : Date.now() + 1e4;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.git = git;
        this.nestedGit = nestedGit;
        this.top = root;
        this.error = null;
        this.listDeleted();
        this.inIgnored = [...git.ignored].some((path) => within(cwd, path));
      } catch (e) {
        if (this.current(context)) this.error = String(e);
      } finally {
        if (this.context === context) {
          this.loading = false;
          if (this.again) {
            const forced = this.again === "force";
            this.again = false;
            this.refresh(cx2, forced);
          }
        }
        cx2.notify();
      }
    });
  }
  // The menu is this mod again, as a popup (menu.js). No entry means the project alone.
  menu(entry) {
    this.pendingPreview = null;
    if (!this.root) return;
    const project = this.top ?? this.root;
    const m = {
      root: this.root,
      on: this.on,
      path: entry?.path ?? null,
      dir: Boolean(entry?.dir),
      project,
      repo: this.top,
      tab: focused2()?.tab ?? null,
      diff: entry?.diff ?? null,
      history: entry?.history ?? null,
      // Several selected: all of them (Copy Path), and the outermost (the Trash, Copy).
      ...entry?.paths ? { paths: entry.paths, selection: entry.selection } : {}
    };
    if (any(m)) openOverlay3({ mod: MOD4, kind: "popup", width: 236, height: 620, props: { menu: m } });
  }
  // Runs what the menu, a dialog, a drop or a key asked for (ops.js), then shows what became of
  // it. A request for several items (several moves, several to the Trash, a batch to take back)
  // is run one item at a time (selection.js `steps()`), and undo takes all of it back at once.
  act(r, cx) {
    if (r.op === "add" || r.op === "paste" || r.op === "pick") return this.bring(r, cx);
    const quiet = r.op === "open" || r.op === "clip";
    if (!quiet && this.changing) return notify4({ title: "Still busy", body: "Wait for the last change in Files to finish" });
    const before = this.last, turn = quiet ? this.turn : ++this.turn;
    if (!quiet) {
      this.last = null;
      this.changing = true;
    }
    const list = steps(r);
    cx.spawn(async (cx2) => {
      try {
        await this.runSteps(r, list, quiet, before, turn, cx2);
      } finally {
        if (!quiet) this.changing = false;
      }
    });
  }
  // act()'s work, one step after another.
  async runSteps(r, list, quiet, before, turn, cx) {
    const done = [], missed = [];
    for (const step of list) {
      const result = await perform(step);
      if (result.error) {
        missed.push({ step, result });
        continue;
      }
      done.push({ step, result });
      if (quiet) continue;
      if (step.root === this.root && (step.on ?? null) === (this.on ?? null)) {
        if (step.op === "move") this.moved(step.from, step.to);
        else if (step.op === "trash") this.gone(step.from);
        else if (step.op === "delete") for (const path of step.paths) this.gone(path);
        else if (step.op === "make") this.made(step.to, Boolean(step.dir));
      }
      if (list.length > 1) cx.notify();
    }
    if (missed.length) {
      const { step, result } = missed[0];
      if (list.length === 1) notify4({ title: result.title ?? failed(step), body: result.error, level: "error" });
      else notify4({ title: failedMany(step, missed.length, list.length), body: `“${base(step.from ?? step.to ?? "")}”: ${result.error}`, level: "error" });
    }
    if (quiet) {
      if (done.length && r.op === "clip") notify4(r.paths?.length > 1 ? { title: `Copied ${r.paths.length} items`, body: `Paste them in ${filesApp()}, or in a folder here` } : { title: `Copied “${base(r.from ?? r.paths?.[0] ?? "")}”`, body: `Paste it in ${filesApp()}, or in a folder here` });
      return cx.notify();
    }
    if (turn === this.turn) {
      if (done.length) {
        this.last = undoOf(done, reverse);
        this.lastAt = Date.now();
      } else if (!r.undo && r.op !== "delete") this.last = before;
    }
    if (done.length) {
      const first = done[0].step;
      if (first.op === "make" && !first.dir && first.root === this.root && (first.on ?? null) === (this.on ?? null)) this.open(first.to, cx);
      this.report(done.map((d) => d.step), turn === this.turn && Boolean(this.last));
    }
    this.refresh(cx, true);
    cx.notify();
  }
  // Says what a change did (`done`: the steps that worked, all of one kind). A drop and the Trash
  // are easy to do by accident: they say what went where, and the undo key when there is
  // something to take back (`undoable`). An undo says what it did.
  report(done, undoable) {
    const r = done[0], n = done.length, key2 = undoable ? undoKey() : null;
    const body = (...parts) => [...parts, key2 && `${key2} to undo`].filter(Boolean).join(" · ");
    const where = parent(r.to ?? "") || base(r.root), name = base(r.to ?? "");
    if (r.op === "trash") {
      const trash = trashName();
      if (n === 1) notify4({ title: `Moved “${base(r.from)}” to the ${trash}`, body: body() });
      else notify4({ title: `Moved ${n} items to the ${trash}`, body: body(names(done.map((d) => d.from))) });
    } else if (r.op === "delete") notify4(r.paths.length === 1 ? { title: `Deleted “${base(r.paths[0])}”`, body: "For good: there is no Trash here" } : { title: `Deleted ${r.paths.length} items`, body: `${names(r.paths)}, for good: there is no Trash here` });
    else if (r.dropped) notify4(n === 1 ? { title: `Moved “${name}”`, body: body(`to ${where}`) } : { title: `Moved ${n} items`, body: body(`to ${where}`) });
    else if (r.op === "restore") notify4(n === 1 ? { title: `Put “${name}” back`, body: `in ${where}` } : { title: `Put ${n} items back`, body: names(done.map((d) => d.to)) });
    else if (r.undo && n > 1) notify4({ title: `Moved ${n} items back`, body: names(done.map((d) => d.to)) });
    else if (r.undo && parent(r.from) === parent(r.to)) notify4({ title: `Renamed “${base(r.from)}” back`, body: `to “${name}”` });
    else if (r.undo) notify4({ title: `Moved “${name}” back`, body: `to ${where}` });
  }
  // Copies files from elsewhere on this computer into the folder `r.to`: the ones dropped from
  // Finder or File Explorer (`r.sources`), the ones on the clipboard ("paste"), or the ones picked
  // in the system's file picker ("pick"). Each keeps its name, and is refused if taken.
  bring(r, cx) {
    cx.spawn(async (cx2) => {
      let sources = r.sources ?? [];
      if (r.op === "paste") {
        const got = await clipboardFiles();
        if (got.error) return notify4({ title: "Couldn't paste", body: got.error, level: "error" });
        if (!got.paths.length) return notify4({ title: "Nothing to paste", body: `The clipboard holds no files: copy some in ${filesApp()} first` });
        sources = got.paths;
      }
      if (r.op === "pick") {
        await cx2.sleep(0);
        let got;
        try {
          got = await pickFiles({ prompt: "Add", multiple: true });
        } catch (e) {
          return notify4({ title: "Couldn't add files", body: String(e?.message ?? e), level: "error" });
        }
        if (!got?.length) return;
        sources = got;
      }
      const made = [], missed = [];
      const before = this.last, turn = ++this.turn;
      this.last = null;
      for (const source of sources) {
        const done = await perform({ op: "add", root: r.root, on: r.on, to: r.to, source });
        if (done.error) missed.push({ name: base(slashes(source)), error: done.error });
        else made.push(done.name);
      }
      if (made.length) {
        if (r.to && r.root === this.root && (r.on ?? null) === (this.on ?? null)) this.folders.add(r.to);
        notify4({ title: made.length === 1 ? `Copied “${made[0]}”` : `Copied ${made.length} items`, body: `to ${r.to || base(r.root)}` });
      } else if (turn === this.turn) this.last = before;
      if (missed.length) notify4({ title: missed.length === 1 ? `Couldn't copy “${missed[0].name}”` : `Couldn't copy ${missed.length} items`, body: missed[0].error, level: "error" });
      this.refresh(cx2, true);
      cx2.notify();
    });
  }
  // Files dragged in from outside the app were let go over the folder `to`.
  dropped(paths, to, cx) {
    this.drag = null;
    this.over = null;
    this.act({ op: "add", root: this.root, on: this.on, to, sources: paths }, cx);
  }
  // The rows a key acts on: the ones selected, in the order drawn, else the keyboard's row.
  // `outer`: a folder selected with something inside it stands for both (what moves or goes).
  chosen(outer) {
    const picked = this.selection?.size ? ordered(this.tree, this.selection) : [];
    if (picked.length) return outer ? outermost(picked) : picked;
    return this.cursor && this.tree.includes(this.cursor) ? [this.cursor] : [];
  }
  // The keys `file-explorer.copy-path` and `file-explorer.copy-relative-path`: the paths of the
  // rows selected (one a line), else of the keyboard's row, as the menu's Copy Path and Copy
  // Relative Path copy them. They count only while the tree has the keyboard: without it,
  // nothing is copied.
  copySelected(cx, relative) {
    if (!this.root || !this.handle.is_focused()) return;
    const paths = this.chosen(false);
    if (paths.length) copyPaths(cx, this.root, paths, relative);
  }
  // The key `file-explorer.delete`: the rows selected, else the keyboard's row, go to the Trash
  // at once, as in Finder (undo brings them back); where there is none (Linux, WSL, another
  // machine) they are deleted for good, after a question. Only while the tree has the keyboard.
  removeSelected(cx) {
    if (!this.root || !this.handle.is_focused()) return;
    this.pendingPreview = null;
    const paths = this.chosen(true);
    if (!paths.length) return;
    if (canTrash(this.on)) this.act(paths.length === 1 ? { op: "trash", root: this.root, on: this.on, from: paths[0] } : { op: "trash", root: this.root, on: this.on, paths }, cx);
    else askToDelete(this.root, this.on, paths.map((path) => ({ path, dir: Boolean(this.entry(path)?.dir) })));
  }
  // Takes back the last move, rename or Trash, once.
  undo(cx) {
    if (this.changing) return notify4({ title: "Still busy", body: "Wait for the last change in Files to finish" });
    const r = this.last;
    this.last = null;
    if (r && Date.now() - this.lastAt < UNDO_FOR) this.act(r, cx);
  }
  // No drag is under way, whatever was pressed before.
  still(cx) {
    if (!this.drag && !this.over) return;
    this.drag = null;
    this.over = null;
    cx.notify();
  }
  // An entry has a new path: what was open in it stays open, and it shows in its new place
  // at once (the reload that follows only confirms it).
  moved(from, to) {
    const swap = (path) => path === from ? to : path.startsWith(from + "/") ? to + path.slice(from.length) : path;
    if (this.cursor) this.cursor = swap(this.cursor);
    if (this.anchor) this.anchor = swap(this.anchor);
    if (this.selection?.size) this.selection = new Set([...this.selection].map(swap));
    const entry = this.take(from);
    this.folders = new Set([...this.folders].map(swap));
    this.entries = new Map([...this.entries].map(([path, list2]) => [swap(path), list2]));
    const list = this.entries.get(parent(to));
    if (entry && list) {
      this.edits++;
      list.push({ ...entry, name: base(to) });
      list.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    }
  }
  // A new entry: the folder it is in opens, so it is seen, and it shows there at once.
  made(path, dir) {
    const into = parent(path), list = this.entries.get(into);
    if (into) this.folders.add(into);
    if (list && !list.some((e) => e.name === base(path))) {
      this.edits++;
      list.push({ name: base(path), dir });
      list.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    }
  }
  gone(path) {
    if (this.cursor && within(this.cursor, path)) this.cursor = parent(path);
    if (this.selection?.size) this.selection = new Set([...this.selection].filter((p) => !within(p, path)));
    this.take(path);
    for (const folder of [...this.folders]) if (within(folder, path)) {
      this.folders.delete(folder);
      this.entries.delete(folder);
    }
  }
  // Takes an entry out of its folder's list, and returns it.
  take(path) {
    const list = this.entries.get(parent(path)), at2 = list?.findIndex((e) => e.name === base(path)) ?? -1;
    this.edits++;
    return at2 < 0 ? null : list.splice(at2, 1)[0];
  }
  // What a press on the row `path` drags: the rows selected when it is one of several, a folder's
  // own contents left out (it takes them with it), else that row alone.
  grab(path, entry) {
    const sel = this.selection ?? NONE;
    const items = sel.size > 1 && sel.has(path) ? outermost(ordered(this.tree, sel)).map((p) => ({ path: p, name: base(p), dir: Boolean(this.entry(p)?.dir) })) : [{ path, name: entry.name, dir: Boolean(entry.dir) }];
    return { path, name: entry.name, dir: entry.dir, items };
  }
  // A left press on a row. Cmd (Ctrl off macOS) adds it to the selection or takes it out, Shift
  // selects the rows from the anchor to it: they only select, the release opens and folds
  // nothing (`select`). A plain press on a row outside the selection selects it alone; on one of
  // several selected it keeps them, for a drag of all of them, and the release of a click (no
  // drag) leaves that row alone. Either way the press begins a drag (see `release()`).
  press(e, path, entry, cx) {
    this.pendingPreview = null;
    const m = e.modifiers ?? {}, flip = secondary(m), extend = Boolean(m.shift) && !flip;
    const sel = this.selection ?? NONE;
    this.scrollTo = null;
    this.handle.focus();
    this.over = null;
    const at2 = { x: e.position.x, y: e.position.y };
    if (flip || extend) {
      const from = sel.size && this.tree.includes(this.anchor) ? this.anchor : this.tree.includes(this.cursor) ? this.cursor : null;
      if (extend) {
        this.selection = range(this.tree, from, path);
        this.anchor = from ?? path;
      } else {
        this.selection = toggle(sel, path, from);
        this.anchor = path;
      }
      this.cursor = path;
      this.drag = this.selection.has(path) ? { ...this.grab(path, entry), ...at2, select: true } : null;
    } else {
      if (!(sel.size > 1 && sel.has(path))) this.selection = /* @__PURE__ */ new Set();
      this.cursor = this.anchor = path;
      this.drag = { ...this.grab(path, entry), ...at2 };
    }
    cx.notify();
  }
  // Every left press bubbles here, including on the header and tree padding. A row
  // already started its own drag on this press. A drag from an earlier press is stale.
  panelPress(e, cx) {
    this.pendingPreview = null;
    const d = this.drag;
    if (d && (d.x !== e.position.x || d.y !== e.position.y)) this.still(cx);
  }
  // A drag is over `dir`. It can land there unless it is where every entry dragged already is,
  // or inside one of them.
  aim(dir, cx) {
    const d = this.drag;
    const next = d && landing(d.items ?? [{ path: d.path, name: d.name, dir: d.dir }], dir) ? dir : null;
    if (next === (this.over?.dir ?? null)) return;
    this.over = next === null ? null : { dir: next };
    cx.notify();
  }
  // The button went up: a drop where the drag was aimed, else a click on what was pressed. A
  // click with Cmd or Shift (`select`) has selected and does nothing more; a plain one leaves the
  // row alone selected (none drawn as selected) and opens or folds it, as it always has.
  release(cx, path, clickCount) {
    const d = this.drag, o = this.over;
    this.drag = null;
    this.over = null;
    if (d && o) this.drop(d, o.dir, cx);
    else if (d && !d.moving && d.path === path && !d.select) {
      this.selection = /* @__PURE__ */ new Set();
      if (d.dir) this.toggle(path, cx);
      else if (this.usesDefaultApp(path)) {
        if (clickCount === 1) this.waitToPreview(path, cx);
        else if (clickCount === 2) {
          this.act({ op: "open", app: "default", path: under(this.root, path), dir: false }, cx);
        }
      } else this.open(path, cx);
    }
    cx.notify();
  }
  usesDefaultApp(path) {
    if (!this.root || this.on) return false;
    const extensions = shared3("file-explorer.externalExtensions");
    if (!Array.isArray(extensions) || !extensions.length) return false;
    const name = base(path).toLowerCase();
    return extensions.some((ext) => typeof ext === "string" && ext.startsWith(".") && name.length > ext.length && name.endsWith(ext));
  }
  waitToPreview(path, cx) {
    const click = this.pendingPreview = { tab: focused2()?.tab, context: this.context };
    const start = Date.now();
    if (!this.clickTiming || start >= this.clickTiming.until) {
      this.clickTiming = { ms: doubleClickMs(window6()?.platform), until: start + 3e4 };
    }
    cx.spawn(async (cx2) => {
      const interval = await this.clickTiming.ms;
      if (this.pendingPreview !== click) return;
      await cx2.sleep(Math.max(0, start + interval - Date.now()));
      if (this.pendingPreview !== click) return;
      this.pendingPreview = null;
      if (focused2()?.tab === click.tab && this.current(click.context) && this.handle.is_focused() && window6()?.active !== false && this.cursor === path && this.tree.includes(path)) this.open(path, cx2);
    });
  }
  // What was dragged lands in `dir`, every entry through MOVE, one at a time. Checked first, all
  // of them (selection.js `plan()`): a name taken, two of one name, a folder into itself refuse
  // the whole drop, so it never stops halfway for a reason seen before it began.
  // Several are checked against the folder as it is on disk, listed again: the tree has no
  // listing of a folded folder, and one cut short at PER_FOLDER. One alone is checked by MOVE.
  drop(d, dir, cx) {
    const items = d.items ?? [{ path: d.path, name: d.name, dir: d.dir }];
    const folds = !this.on && ["macos", "windows"].includes(window6()?.platform);
    const { root, on, context } = this;
    const go = (listing, cx2) => {
      const p = plan(items, dir, listing, folds);
      if (p.error) return notify4({ title: items.length === 1 ? "Couldn't move it" : `Couldn't move ${items.length} items`, body: p.error, level: "error" });
      if (p.moves.length === 1) this.act({ op: "move", root, on, from: p.moves[0].from, to: p.moves[0].to, dropped: true }, cx2);
      else if (p.moves.length) this.act({ op: "move", root, on, moves: p.moves, dropped: true }, cx2);
    };
    if (items.length === 1) return go(this.entries.get(dir), cx);
    cx.spawn(async (cx2) => {
      let listing;
      try {
        listing = await this.listFolder(dir ? under(root, dir) : root, on);
      } catch (e) {
        return notify4({ title: `Couldn't move ${items.length} items`, body: `${dir || "The top folder"} could not be read: ${e}`, level: "error" });
      }
      if (this.context !== context) return;
      go(listing, cx2);
      cx2.notify();
    });
  }
  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async (cx2) => {
          try {
            await this.loadFolder(path, context);
            if (this.current(context) && this.entries.get(path)?.some((e) => e.repo)) this.refresh(cx2);
          } catch (e) {
            if (this.current(context)) this.error = String(e);
          } finally {
            if (this.context === context) this.pending.delete(path);
            cx2.notify();
          }
        });
      }
    }
    cx.notify();
  }
  // Opens a file in a tab of its own, or goes to the one it has in this space. Which tab has
  // which file is kept in shared state, for the next click and for activeFile().
  open(path, cx) {
    if (!this.root) return;
    const file = under(this.root, path);
    const git = [this.git, ...this.nestedGit.values()].filter((g) => g.root && within(file, g.root)).sort((a, b) => b.root.length - a.root.length)[0];
    cx.spawn(() => openFile({ file, root: git?.checkout ?? this.root, path: file.slice(under(git?.root ?? this.root, "").length), on: this.on ?? null }));
  }
  // The row that stands for the file the tab's editor shows (its `file-editor.shown`): the
  // file's own, or the closed folder it is in, the topmost one. A path under the folder shown,
  // or null: the tab has no editor, the editor no file, or the file is not under this folder.
  activeFile() {
    const tab = focused2()?.tab, s = tab ? shared3(`${EDITOR}.shown`)?.[tab] : null;
    if (!this.root || typeof s?.path !== "string" || (s.on ?? null) !== (this.on ?? null)) return null;
    const prefix = this.root.replace(/\/+$/, "") + "/";
    if (!s.path.startsWith(prefix)) return null;
    if (!panes2().some((p) => p.tab === tab && p.mod === EDITOR)) return null;
    return s.path.slice(prefix.length);
  }
  shown(path) {
    if (!path) return null;
    for (let at2 = path.indexOf("/"); at2 >= 0; at2 = path.indexOf("/", at2 + 1)) {
      if (!this.folders.has(path.slice(0, at2))) return path.slice(0, at2);
    }
    return path;
  }
  reveal(cx) {
    const path = this.activeFile();
    if (!path) return notify4({ title: "Cannot reveal this file", body: "The active editor file must be inside the folder shown in Files." });
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) this.folders.add(path.slice(0, i));
    this.handle.focus();
    this.cursor = this.scrollTo = path;
    this.refresh(cx, true);
    cx.notify();
  }
  treeKey(e, cx) {
    if (!this.handle.is_focused()) return;
    this.pendingPreview = null;
    const m = e.modifiers ?? {};
    const at2 = this.tree.indexOf(this.cursor), path = this.tree[at2];
    if (m.shift && !m.control && !m.alt && !m.platform && (e.key === "up" || e.key === "down")) {
      if (!this.tree.length) return;
      const next2 = this.tree[Math.max(0, Math.min(this.tree.length - 1, at2 + (e.key === "down" ? 1 : -1)))];
      const from = this.selection?.size && this.tree.includes(this.anchor) ? this.anchor : path ?? next2;
      this.anchor = from;
      this.selection = range(this.tree, from, next2);
      this.cursor = next2;
      this.scroll.scroll_to_item(this.tree.indexOf(next2));
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (Object.values(m).some(Boolean)) return;
    let next = path;
    if (e.key === "escape") {
      const pane = focused2()?.pane;
      if (pane) run4("pane.focus", { pane });
    } else if (!this.tree.length) return;
    else if (e.key === "down" || e.key === "up") {
      next = this.tree[Math.max(0, Math.min(this.tree.length - 1, at2 + (e.key === "down" ? 1 : -1)))];
    } else if (e.key === "left") {
      if (this.folders.has(path)) this.toggle(path, cx);
      else if (path) next = parent(path) || path;
    } else if (e.key === "right" || e.key === "enter") {
      if (this.entry(path ?? "")?.dir) {
        if (e.key === "enter" || !this.folders.has(path)) this.toggle(path, cx);
        else if (parent(this.tree[at2 + 1] ?? "") === path) next = this.tree[at2 + 1];
      } else if (path && e.key === "enter") this.open(path, cx);
    } else return;
    if (next) {
      this.cursor = next;
      this.scroll.scroll_to_item(this.tree.indexOf(next));
    }
    if (e.key !== "enter" && e.key !== "escape") {
      this.selection = /* @__PURE__ */ new Set();
      this.anchor = this.cursor;
    }
    cx.stop_propagation();
    cx.notify();
  }
  // The rows, each folder's gone through only if something in it changed since it last was.
  listRows(t, highlight, dragAll) {
    let keep = null;
    if (this.list?.wake && this.root) {
      keep = /* @__PURE__ */ new Map();
      const note = (path, what) => {
        const dir = parent(path);
        keep.set(dir, `${keep.get(dir) ?? ""}
${what}${path}`);
      };
      const several = dragAll ? dragAll.join("\n") : "";
      for (const path of this.folders) note(path, "o");
      for (const path of this.selection) note(path, `s${several}`);
      if (highlight) note(highlight, "h");
      if (this.drag?.moving && !this.drag.out) for (const item of this.drag.items ?? [this.drag]) note(item.path, "d");
      const key2 = `${this.list.gen}
${this.edits}
${[...this.nestedGit.values()].map(idOf)}`;
      if (key2 !== this.keptKey) {
        this.kept.clear();
        this.keptKey = key2;
      }
    }
    const list = this.rows("", 0, [], t, { dark: settings3().dark !== false, ignored: this.inIgnored, git: this.git, highlight, dragAll, keep });
    for (const [prefix, seg] of this.kept) if (seg.pass !== this.pass) this.kept.delete(prefix);
    this.pass++;
    return list;
  }
  // `s`: what every row needs. { dark, ignored: it is inside an
  // ignored folder, git: marks from the enclosing repo, shown: the row to highlight (shown()) }
  rows(prefix, depth, out, t, s) {
    if (out.length >= TOTAL || depth > 40) return out;
    const d = this.drag, aim = this.over?.dir ?? null, sel = this.selection ?? NONE;
    const dragged = d?.moving && !d.out ? new Set((d.items ?? [d]).map((i) => i.path)) : NONE;
    const entries = this.entries.get(prefix) ?? [];
    const stamp = s.keep ? `${idOf(entries)} ${depth} ${s.ignored} ${byDir(s.git).get(prefix ? under(this.root, prefix) : this.root.replace(/\/+$/, "")) ?? ""} ${out.length + PER_FOLDER < TOTAL ? "" : out.length} ${s.keep.get(prefix) ?? ""} ${!aim ? "" : within(prefix, aim) ? `in ${aim}` : parent(aim) === prefix ? `at ${aim}` : ""}` : null;
    const kept = stamp && this.kept.get(prefix);
    if (kept?.stamp === stamp) {
      kept.pass = this.pass;
      for (let i = 0; i < kept.parts.length; i++) {
        this.tree.push(kept.paths[i]);
        kept.parts[i].used = true;
        out.push(kept.parts[i].view);
        if (kept.kids[i]) this.rows(kept.paths[i], depth + 1, out, t, { ...s, ...kept.kids[i] });
      }
      return out;
    }
    const seg = { stamp, pass: this.pass, paths: [], parts: [], kids: [] };
    let whole = Boolean(stamp);
    for (const entry of entries) {
      if (out.length >= TOTAL) {
        whole = false;
        break;
      }
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open2 = this.folders.has(path);
      const absolute2 = under(this.root, path);
      const git = s.git, nested = entry.repo ? this.nestedGit.get(path) : null;
      const change = git.marks[absolute2];
      let mark = (entry.dir ? git.changed[absolute2] : null) ?? change?.mark;
      if (nested?.rootMark) mark = mix(mark, nested.rootMark);
      const ignored = s.ignored || git.ignored.has(absolute2);
      const into = entry.dir ? path : prefix;
      const target = aim !== null && aim !== "" && within(path, aim);
      const picked = sel.has(path);
      this.tree.push(path);
      const flags = depth << 12 | (open2 && 1) | (entry.dir && 2) | (entry.gone && 4) | (entry.repo && 8) | (ignored && 16) | (target && (path === aim ? 96 : 32)) | (picked && 128) | (path === s.highlight && 256) | (dragged.has(path) && 512);
      const sig = mark || change || picked && s.dragAll ? `${flags}
${mark}
${change?.add}
${change?.del}
${change?.path}
${change?.group}
${picked && s.dragAll}` : flags;
      const build = () => {
        const icon = entry.dir ? folderIcon(entry.name, s.dark) : fileIcon(entry.name, s.dark);
        return h_flex4().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().when(target, (el) => el.bg(path === aim ? t.selected : t.hover)).when(!target && picked, (el) => el.bg(t.selection)).when(!target && !picked && path === s.highlight, (el) => el.bg(t.selected)).when(!target && !picked && path !== s.highlight, (el) => el.hover((st) => st.bg(t.hover))).when(dragged.has(path), (el) => el.opacity(0.5)).drag_paths(picked && s.dragAll ? s.dragAll : [absolute2], { on: this.on ?? null }).on_mouse_down("left", (e, cx) => this.press(e, path, entry, cx)).on_mouse_move((e, cx) => {
          if (this.drag) {
            this.stir(e, cx);
            this.aim(into, cx);
          }
        }).on_mouse_up("left", (e, cx) => {
          this.aim(into, cx);
          this.release(cx, path, e.click_count);
        }).on_mouse_down("right", (_e, cx) => {
          const sel2 = this.selection ?? NONE;
          if (sel2.size > 1 && sel2.has(path)) {
            const paths = ordered(this.tree, sel2);
            const selection = outermost(paths).map((p) => ({ path: p, dir: Boolean(this.entry(p)?.dir) }));
            return this.menu({ paths, selection });
          }
          if (this.selection?.size) this.selection = /* @__PURE__ */ new Set();
          this.cursor = this.anchor = path;
          cx?.notify();
          const diff = !entry.dir && change ? { root: git.checkout, path: change.path, group: change.group } : null;
          const tracked = !entry.dir && git.root && !ignored && change?.mark !== "A" && absolute2.startsWith(`${git.root}/`);
          const history = tracked ? { root: git.checkout, path: absolute2.slice(git.root.length + 1) } : null;
          this.menu({ path, dir: entry.dir, diff, history });
        }).on_drop((e, cx) => this.dropped(e.paths, into, cx)).child(entry.dir ? svg2(`mods/file-explorer/chevron-${open2 ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div5().w(12).flex_none()).child(image(icon).size(16).flex_none().when(ignored, (el) => el.opacity(0.45))).child(div5().flex_1().min_w(0).truncate().text_color(ignored || entry.gone ? t.dim : t.foreground).child(entry.name)).when(Boolean(entry.repo) && ignored, (el) => el.child(div5().id(`repo-${path}`).size(14).flex_none().tooltip("Nested Git repository · ignored by the enclosing repository").child(image(`mods/file-explorer/icons/gitignore_${s.dark ? "dark" : "light"}.svg`).size(14)))).when(!entry.dir && change?.add > 0, (el) => el.child(div5().flex_none().text_size(11).text_color(t.ansi2).child(`+${change.add}`))).when(!entry.dir && change?.del > 0, (el) => el.child(div5().flex_none().text_size(11).text_color(t.ansi1).child(`−${change.del}`))).when(Boolean(mark), (el) => el.child(entry.dir ? div5().size(7).mx(1).flex_none().rounded(4).bg(markColor(t, mark)) : div5().text_size(11).text_color(markColor(t, mark)).child(mark)));
      };
      const made = this.list ? this.list.row(path, sig, build) : build(), part = this.list?.parts.get(path);
      out.push(made);
      if (!part || made !== part.view) whole = false;
      const kid = entry.dir && open2 ? { ignored: !entry.repo && ignored, git: entry.repo ? nested ?? EMPTY_GIT : git } : null;
      seg.paths.push(path);
      seg.parts.push(part);
      seg.kids.push(kid);
      if (kid) this.rows(path, depth + 1, out, t, { ...s, ...kid });
    }
    if (whole) this.kept.set(prefix, seg);
    else this.kept.delete(prefix);
    return out;
  }
  // The room under the list: a drop there goes to the top folder. Right-click: the project.
  tail() {
    return div5().id("files-tail").flex_1().min_h(24).on_mouse_down("left", () => {
      this.pendingPreview = null;
      this.drag = null;
      this.over = null;
    }).on_mouse_move((e, cx) => {
      if (this.drag) {
        this.stir(e, cx);
        this.aim("", cx);
      }
    }).on_mouse_up("left", (_e, cx) => {
      this.aim("", cx);
      this.release(cx);
    }).on_drop((e, cx) => this.dropped(e.paths, "", cx)).on_mouse_down("right", () => this.menu());
  }
  // The pointer moved, anywhere in the window, with an entry pressed: on_window_mouse_move on
  // the panel's root, so `e.local_position` is against the panel's box (both in window pixels).
  // Only what is drawn follows from where it is: outside the panel, or over its header, nothing
  // is aimed at; outside, nothing is faded. The drag itself goes on, and may come back.
  follow(e, cx) {
    const d = this.drag;
    if (!d) return;
    if (e.pressed_button !== "left") return this.still(cx);
    this.stir(e, cx);
    const l = e.local_position, b = e.bounds;
    const out = l.x < 0 || l.y < 0 || l.x >= b.width || l.y >= b.height;
    if (out || l.y < (this.bare ? BARE_HEAD : HEAD) * (Number(settings3()?.zoom) || 1)) this.aim(null, cx);
    if (out !== Boolean(d.out)) {
      d.out = out;
      cx.notify();
    }
  }
  // The left button went up, anywhere in the window: every drag of this panel ends with it.
  // Herdr's window observers run between GPUI's capture and bubble phases, so this comes before
  // the handlers of the same release in the panel: a row's or the tail's on_mouse_up, which drop
  // or click (release()), and an on_drop, which takes a drop from Finder (dropped()) and stops
  // the release there. Ending the drag here would take it from them. So it ends once the release
  // has been through them, a step later, unless one of them ended it, or a new press began
  // another.
  ended(cx) {
    const d = this.drag;
    if (d) cx.timer.after(0, (cx2) => {
      if (this.drag === d) this.still(cx2);
    });
  }
  // The pointer moved with an entry pressed: far enough from the press, the drag is `moving`,
  // and the entry is faded.
  stir(e, cx) {
    const d = this.drag;
    if (!d.moving && Math.hypot(e.position.x - d.x, e.position.y - d.y) > DRAG_FROM) {
      d.moving = true;
      cx.notify();
    }
  }
  // Answer only a live tab menu. Publish in the same draw as the folder
  // header, or from the panel's normal timer while another panel is shown.
  publishFolder() {
    const folder = shared3("file-explorer.folder");
    if (!folder?.request || folder.tab !== focused2()?.tab) return;
    const root = this.root ?? null, on = this.on ?? null;
    if (folder.root !== root || folder.on !== on) setShared3("file-explorer.folder", { ...folder, root, on });
  }
  render(cx) {
    if (this.other) return this.other.render(cx);
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    if (!props4()?.overlay && !checking()) this.publishFolder();
    if (waiting()) cx.spawn(async (cx2) => {
      await cx2.sleep(0);
      const r = take();
      if (r) this.act(r, cx2);
    });
    const t = theme4();
    const active = this.activeFile(), shown = this.shown(active);
    const reveal2 = shared3("file-explorer.reveal");
    if (reveal2 && reveal2.tab === focused2()?.tab) cx.spawn(async (cx2) => {
      await cx2.sleep(0);
      if (shared3("file-explorer.reveal")?.at !== reveal2.at) return;
      setShared3("file-explorer.reveal", null);
      if (Date.now() - reveal2.at < 1e4 && focused2()?.tab === reveal2.tab && shared3("file-editor.shown")?.[reveal2.tab]?.path === reveal2.path && (this.on ?? null) === reveal2.on) this.reveal(cx2);
    });
    this.tree = [];
    const highlight = this.handle.is_focused() ? this.cursor ?? shown ?? this.entries.get("")?.[0]?.name : shown;
    const dragAll = this.root && this.selection.size > 1 ? outermost([...this.selection]).map((p2) => under(this.root, p2)) : null;
    this.list?.begin(`${settings3().dark}
${this.on}
${this.git.root}
${this.git.checkout}
${this.root}
${[...this.nestedGit].map(([path, git]) => `${path}:${git?.root}:${git?.checkout}`)}
${Object.values(t).join()}`);
    const list = this.listRows(t, highlight, dragAll);
    this.list?.end();
    this.selection = prune(this.selection, this.tree);
    if (this.scrollTo) {
      const index = this.tree.indexOf(this.scrollTo);
      if (index >= 0) {
        this.scroll.scroll_to_item(index);
        this.scrollTo = null;
      } else if (!this.loading) {
        this.scrollTo = null;
        cx.spawn(async (cx2) => {
          await cx2.sleep(0);
          notify4({ title: "File is outside the visible tree", body: this.error || "The file is missing or the folder listing reached its limit." });
        });
      }
    }
    if (!this.scrollTo && !this.tree.includes(this.cursor)) this.cursor = this.tree.includes(shown) ? shown : this.tree[0] ?? null;
    const p = props4(), bare = this.bare = p?.bare === true || !p?.overlay && inSheet();
    return v_flex4().id("files").track_focus(this.handle).on_key_down((e, cx2) => this.treeKey(e, cx2)).size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13).when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border)).when(Boolean(this.drag), (el) => el.on_window_mouse_move((e, cx2) => this.follow(e, cx2)).on_window_mouse_up("left", (_e, cx2) => this.ended(cx2))).on_mouse_down("left", (e, cx2) => this.panelPress(e, cx2)).on_mouse_down_out((_e, cx2) => {
      this.pendingPreview = null;
      this.still(cx2);
    }).child(h_flex4().id("files-head").h(bare ? BARE_HEAD : 42).flex_none().px(14).gap(8).items_center().when(bare, (el) => el.text_size(12.5)).when(!bare, (el) => el.border_b(1).border_color(t.border)).on_mouse_down("right", () => this.menu()).child((bare ? div5().font_medium() : div5().font_semibold()).child("Files")).child(div5().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.root?.split(/[\\/]/).pop() ?? "")).when(Boolean(active), (el) => el.child(h_flex4().id("files-reveal").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer().hover((st) => st.bg(t.hover)).tooltip("Reveal active file in Files").on_click((_e, cx2) => this.reveal(cx2)).child(svg2("mods/file-explorer/reveal.svg").size(15).text_color(t.muted))))).child(v_flex4().id("files-tree").track_scroll(this.scroll).flex_1().min_h(0).overflow_y_scrollbar().p(5).border_1().border_color(this.over?.dir === "" ? t.accent : CLEAR).rounded_b(10).on_mouse_up("left", (_e, cx2) => this.still(cx2)).on_drop((e, cx2) => this.dropped(e.paths, "", cx2)).children(list).when(Boolean(this.error) || !this.entries.get("")?.length, (el) => el.child(div5().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder")))).when(this.limited, (el) => el.child(div5().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total"))).child(this.tail()));
  }
};
export {
  Files as default
};
