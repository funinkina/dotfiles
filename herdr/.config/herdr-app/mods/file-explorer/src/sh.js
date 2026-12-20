// `sh` on every computer: `exec("sh", args, options)` that also works on Windows.
//
// Herdr's `exec` on Windows starts programs from the Windows PATH, where there is no `sh`: Git
// for Windows keeps it in its own `usr/bin`, on the PATH only inside Git Bash. So on this
// computer, on Windows and outside Herdr's WSL mode, the shell is Git's `sh.exe`, found once by
// where `git --exec-path` says Git is. Started from Windows it doesn't put its own `/usr/bin`
// on the PATH, where `mv`, `cp`, `cksum` and the rest are: a first `sh` does that and runs the
// caller's arguments, unchanged, in a second one. Windows paths (`C:/x`, `C:\x`) work as
// arguments as they are.
//
// Unchanged takes some doing. Git's runtime reads its command line as a POSIX shell would, not
// as Windows programs do: outside quotes it expands `*`, `?`, `[` and `{` against the folder and
// takes `'` and `\` as quoting, and inside quotes it reads `\\` as one `\`. So `windowsArgs()`
// sends each argument with a space before it, which makes `exec` put it in quotes, and each `\`
// as `\_`, so that no two backslashes meet; the first `sh` takes both back off, with a lone `\`
// sent ahead of the arguments to do it with (it can't write one of its own). It also turns off
// the runtime's path conversion, which rewrites arguments that look like POSIX paths
// (`/api/users`) into Windows ones (`C:/Program Files/Git/api/users`) when this shell starts a
// Windows program: git, rg, PowerShell.
//
// On another machine (`on`), on macOS and Linux, and in WSL mode (where `exec` runs in Linux)
// this is `exec("sh", ...)` itself. Without Git it is too, and rejects as `exec` does ("program
// not found"), so callers keep their fallbacks.
//
// The same file is in agent-usage, file-explorer, git-diff, git-panel, go-to-file, machine-stats,
// project-search and spaces-sidebar (a mod imports from its own folder only): keep them the same.
import { exec, settings, window } from "herdr";

const BOOT = 'PATH="/usr/bin:$PATH"; MSYS_NO_PATHCONV=1; MSYS2_ARG_CONV_EXCL="*"; '
  + 'export PATH MSYS_NO_PATHCONV MSYS2_ARG_CONV_EXCL; '
  + 'b=${1# }; shift; for a do shift; a=${a# }; set -- "$@" "${a//"$b"_/"$b"}"; done; exec sh "$@"';
const windowsArgs = (args) => [" \\", ...args.map((a) => ` ${String(a).replaceAll("\\", "\\_")}`)];

// Git's sh.exe on this computer, once found: then for the whole run of the mod.
let found = null;

async function works(path) {
  try {
    return (await exec(path, ["-c", "exit 0"], { timeout: 10000 })).code === 0;
  } catch {
    return false;
  }
}

async function search() {
  const places = [];
  try {
    // "C:/Program Files/Git/mingw64/libexec/git-core": Git's folder is three up.
    const r = await exec("git", ["--exec-path"], { timeout: 10000 });
    const at = r.code === 0 ? r.stdout.trim().replace(/\\/g, "/") : "";
    const root = at.replace(/\/[^/]+\/libexec\/git-core\/?$/i, "");
    if (root && root !== at) places.push(`${root}/usr/bin/sh.exe`, `${root}/bin/sh.exe`);
  } catch { /* no git on the PATH */ }
  places.push("C:/Program Files/Git/usr/bin/sh.exe", "C:/Program Files (x86)/Git/usr/bin/sh.exe");
  for (const p of places) if (await works(p)) return p;
  return null;
}

// Whether `exec` needs Git's shell for this call.
export const needsGit = (on) => !on && window()?.platform === "windows" && !settings()?.wsl;

export async function sh(args, options = {}) {
  if (!needsGit(options.on)) return exec("sh", args, options);
  // Each call awaits its own search until one finds the shell (Git may be installed later): a
  // search shared by every call, left waiting by a copy of the mod that closed, might never end.
  // Without a shell this rejects as `exec` does ("program not found"), so callers keep their
  // fallbacks.
  found ??= await search();
  if (!found) return exec("sh", args, options);
  return exec(found, ["-c", BOOT, "sh", ...windowsArgs(args)], options);
}
