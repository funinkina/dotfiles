// Cmd-click on the path of a Markdown file or a spreadsheet in a terminal: opens it in a tab, rendered. Anything this
// can't open goes on to Herdr's own opener.
import { exec } from "herdr";
import { openFile } from "../open.js";

export async function handleLink({ link }) {
  if (link.kind !== "file" || !link.path) return "pass"; // no path: it is on another machine, or missing
  const cut = link.path.lastIndexOf("/"), dir = link.path.slice(0, cut) || "/", name = link.path.slice(cut + 1);
  try {
    if ((await exec("test", ["-f", link.path])).code !== 0) return "pass";
    const r = await exec("git", ["rev-parse", "--show-toplevel", "--show-prefix"], { cwd: dir });
    const [top, prefix] = r.code === 0 ? r.stdout.split("\n") : [dir, ""];
    await openFile({ file: link.path, root: top || dir, path: prefix + name });
    return "handled";
  } catch { return "pass"; }
}
