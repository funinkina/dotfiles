// Which service a repository is on: hub.js reads GitHub and gitlab.js GitLab, with the same
// functions. `forge` is the repository's own mark: "gitlab", or none for GitHub.
import * as hub from "./hub.js";
import * as gitlab from "./gitlab.js";

export const forgeOf = (forge) => (forge === "gitlab" ? gitlab : hub);
// GitLab is asked first, and takes only a repository whose main remote is there: `gh` would
// take one with any remote on GitHub, also when that is just a mirror.
// Without an `origin`, GitHub goes first, and GitLab is asked again when it finds nothing.
export const repoAt = async (cwd, on) => (await gitlab.repo(cwd, on)) ?? (await hub.repo(cwd, on)) ?? gitlab.repo(cwd, on, true);
