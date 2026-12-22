# funinkina's dotfiles

Arch Linux + GNOME dotfiles, managed with [GNU Stow](https://www.gnu.org/software/stow/).

The `niri`, `quickshell`, `walker` and `elephant` packages are a **second, currently
inactive desktop** — none of those four are installed right now, and the live session is
GNOME Shell. They are stowed and kept warm, not in use. See "Inactive desktop" below.

## Stow packages

| Package      | Target                                              | App                                               |
| ------------ | --------------------------------------------------- | ------------------------------------------------- |
| `fish`       | `~/.config/fish/config.fish`                        | Fish shell                                        |
| `tmux`       | `~/.tmux.conf`                                      | Tmux                                              |
| `git`        | `~/.gitconfig`                                      | Git                                               |
| `ghostty`    | `~/.config/ghostty/config`                          | Ghostty terminal                                  |
| `herdr`      | `~/.config/herdr-app/{settings.json,themes/,layouts/,mods/}`, `~/.config/herdr-core/templates/` | Herdr app — fonts, theme, multi-repo Changes panel, Subagents panel, agents nested in spaces, Claude usage, `reviewer` agent (see [Herdr](#herdr)) |
| `starship`   | `~/.config/starship.toml`                           | Starship prompt                                   |
| `fastfetch`  | `~/.config/fastfetch/config.jsonc`                  | Fastfetch                                         |
| `zed`        | `~/.config/zed/settings.json`                       | Zed editor                                        |
| `fontconfig` | `~/.config/fontconfig/fonts.conf`                   | Fontconfig (Apple font aliases → Adwaita Sans)    |
| `color`      | `~/.local/share/color/icc/sRGB-v2-magic.icc`        | sRGB v2 ICC color profile                         |
| `gnome`      | `~/.config/monitors.xml`, `~/.config/mimeapps.list` | GNOME display layout + default apps               |
| `btop`       | `~/.config/btop/btop.conf` (+ themes/)              | btop system monitor                               |
| `electron`   | `~/.config/electron-flags.conf`                     | Electron app flags (Wayland etc.)                 |
| `scripts`    | `~/.local/bin/*`                                    | Custom user scripts (e.g. `toggle-power-profile`) |
| `applications`| `~/.local/share/applications/*.desktop`            | Extra launcher entries (Helium profile launcher) |
| `satty`      | `~/.config/satty/{config.toml,overrides.css}`       | Satty screenshot annotation (theme + palette from Theme.qml) |
| `wireplumber`| `~/.config/wireplumber/wireplumber.conf.d/` | `00-plasma-pa.conf` (device renames) + `50-ab13x-soft-volume.conf` (AB13X USB-C DAC: software volume, smooth low end / no cutoff) |
| `claude`     | `~/.claude/{CLAUDE.md,settings.json,statusline.sh,skills/}` | Claude Code — global instructions, settings, status line, custom skills |
| `kitty`      | `~/.config/kitty/kitty.conf`                         | Kitty terminal — **not installed**; `ghostty` is the live terminal |
| `vscode`     | `~/.vscode/argv.json`                                | VS Code launch args                                 |

All packages installed:

```bash
stow --no-folding fish tmux git kitty ghostty herdr starship fastfetch zed vscode fontconfig color gnome btop electron scripts wireplumber applications satty claude niri quickshell walker elephant
```

## Herdr

`layouts/repos.json` is Herdr's `main` layout with these changes:

**`mods/file-explorer`** is the Files panel, the whole tree:
[JetBrains IDE icons](https://github.com/fogio-org/vscode-jetbrains-file-icon-theme) (MIT), drag to move, and a right-click menu (rename, duplicate, Trash, copy path). It is
[Herdr Power Tools' File Explorer](https://github.com/stefanoginella/herdr-powertools/tree/main/packages/file-explorer)
at `2b4ec19` (Apache-2.0), changed so that a click opens the file in a tab of its own, rows
show line counts, deleted files stay listed, and closed repos in a folder that isn't one
(`~/Redacto`) have their dot. Its Search button is out: that needs another of its mods.
**`mods/git-panel`** is the Changes panel: commit graph on top, changed files below (stage, commit,
discard to a stash), branches and stashes under Refs, and a repo picker for a folder of repos. It is
[Herdr Power Tools' Git Panel](https://github.com/stefanoginella/herdr-powertools/tree/main/packages/git-panel)
at `2b4ec19` (Apache-2.0), changed so that files open in the same tabs, so its Git Diff and File
Editor mods aren't needed; Open History, Open in Editor and Review branch, which are, are out. It asks
GitHub or GitLab for PR and CI status through `gh`/`glab` while it is on screen. The sparkle
button sends the diff to the AI tool named beside it, only when clicked.
**`mods/pulls`** is the PRs panel: the open pull requests and issues of the GitHub repo in use, or of every
one in the folder in use, by next step (needs a fix, waiting, ready to merge, drafts), all or only yours. Bots' and
those quiet for 30 days are folded below. Each opens in a tab with its files, checks (a failed one with its log)
and comments, an issue with its comments, both with a button to copy the link; Approve and Merge ask again first, and act only on the commit on screen. "Ask Claude to fix" starts
a session in that repo. The count on its button is of your own that need a fix or can be merged. It reads GitHub
through `gh`, as the account that is active there, every 2 minutes while open and every 10 while closed.
**`mods/repo-changes`** is the tab a file opens in: the whole file, its changed lines marked (only the
changed parts over 20,000 lines). `F7` and `shift-F7` go to the next and previous change, and a click on a
mark by the scroll bar to that one. Markdown opens rendered, with a switch to its changes or source, from
the Files panel or by Cmd-clicking its path in a terminal (`link.js`, chosen by `"link_handlers"` in
`repos.json`); the Git Panel opens its changes first, unless the file is new. Pictures load through links in
`~/.config/herdr-app/markdown-pictures`. `open.js` there is bundled into the panels: rebuild all four
after changing it (here `src/link.js` too, with `--outdir=.`). Spreadsheets (`.xlsx`, `.xlsm`) open as a grid, light as in Excel in
any theme: `sheet.py` reads them with Python alone (`python3 sheet_test.py` checks its number formats). It shows up to 5,000 rows, no charts or
pictures, and the formula itself where no result was saved.

Edit `src/` in `repo-changes`, `file-explorer`, `git-panel` or `pulls`, then rebuild `main.js` from the mod's folder:

```sh
npx esbuild@0.25.0 src/main.js --bundle --format=esm --charset=utf8 --target=es2022 \
  --external:gpui-kit --external:gpui-base --external:herdr --outfile=main.js
```

`keys.json` holds all of Herdr's shortcuts, the Files panel's included, written for a Mac: on Linux,
check `cmd-` there before stowing.

**`mods/my-tabs`** is the tab bar (closing a Claude tab leaves a new terminal in its place, with the session among the sidebar's past ones; so does closing a space's last tab, where Herdr would close the space), the count on the Dock icon of the agents waiting for you, `cmd-j` (to the
one that needs you most; again for the next) and `cmd-shift-j` (back to the agent before), plus "Subagents" and "Shells" buttons, top right, with a count while any
run (asked for when the session starts or stops working, and while any run). **`mods/subagents`** is the panel each opens (`"part": "shells"` in `repos.json` is the second). Subagents, for the Claude session in the focused
terminal: its subagents (the 50 latest), each with its model (the sidebar nests the running ones, and those ended in the last 10 minutes, under their session; a click opens one here), and the live agents it started with `hc run`, with
the selected one's steps as live text. One that writes nothing for 30 minutes is taken
for dead and listed as stopped. Only a non-Claude `hc` agent opens as a terminal instead. `scan.sh` (needs `jq`) reads the
subagents from Claude's own undocumented files in `~/.claude`; if a Claude update empties
the list, look there first. Shells lists the same session's background commands and monitors (the 50 latest, its
subagents' included), with the selected one's command and live output. `shells.py` finds them in the transcripts,
keeps what it read in `~/.cache/claude-shells`, and takes one for running while a process (`lsof`) still writes its output.
Claude keeps the output in `/tmp`, so a restart can clear it. Commands that Claude waits for aren't listed.

**`mods/space-agents`** replaces the sidebar's separate Spaces and Agents lists with one:
each space with its agents indented under it, an agent's helpers under that, then its other terminals.
Under a Claude session's title is what it is doing, asks or said last (`subagents/scan.sh about`), read when
the session changes state or `statusline.sh` saves its context, not on a timer. A space
folds by its arrow, its + (under the pointer) makes a tab in it, and the bin closes a terminal (asking first unless
it is only a shell). It also draws the row above, with the name and the buttons. `LOGOS` in
`main.js` gives a space a logo instead of its letter, by name. Below them, dimmed, are the past Claude sessions of the space's folder (a click runs `claude --resume`): those in a
folder with no space of its own go to the nearest one above, and the home folder shows only its
own. The + asks for a folder, and goes to its space if it has one (`⌘N` is still Herdr's own: a new
space in the folder you are in). `past.py` (needs `python3`) reads them from Claude's undocumented files in `~/.claude`,
and keeps what it read of each in `~/.cache/claude-past.json`. A session whose tab you close is listed at once, before those files say so.
Each space and each row is a view of its own, so the pointer over a row draws that row again, and a change in one space draws that space.
The Subagents and Shells lists draw only the rows in view.
In Files each row is a view too, and a folder is gone through again only when something in it changed; in the git panel each changed file is one
(`src/rows.js` in both), so the pointer over a file draws that row and not the panel.

**`mods/claude-usage`** sits at the bottom of the sidebar: the 5-hour, weekly and Fable limits, with a
line on each bar for how much of the window has passed, and when it resets. `statusline.sh` in
the `claude` package saves the numbers to `~/.cache/claude-limits`, so they move when any
Claude session on this machine replies. Fable's comes from Claude's own cache in
`~/.claude.json`, which it refreshes less often.

**`mods/pane-header`** is the pane header without its hover buttons, plus, for a Claude session, its context and how long the
prompt cache stays warm. `statusline.sh` saves them per session to `~/.cache/claude-context`, the sidebar reads them
as they are saved, and the header shows what it read (so it needs `space-agents`); inside
Herdr it prints only the model, PR, agent and a folder other than the one it started in, as the rest is in this header and the sidebar. The sidebar shows a
session's context too once it is 60% full.

**`mods/system-toast`** (chosen by `"toast"` in `repos.json`) sends an agent's alert, when it finishes
or needs you while you aren't looking at it, to macOS instead of showing it in the app; a click goes
to the agent. It says what the agent asks, or said last (`subagents/scan.sh last`). It needs the app `claude/.claude/make-notifier.sh` builds, and without it alerts are
shown in the app. Herdr's other messages always are.

`herdr-core/templates/reviewer.md` is a Haiku reviewer: `hc run --bg --name review reviewer "<task>"`.

- Select it once per machine: `herdr-app do layout.switch '{"name":"repos"}'`.
- `repos`, `repo-changes`, `my-tabs`, `pane-header` and `space-agents` are clones of Herdr 0.1.21's files, so app updates don't reach them. To go back to
  the stock layout: `herdr-app do layout.switch '{"name":"main"}'`.
- After editing a mod: `herdr-app check ~/.config/herdr-app/mods/<mod>`, and
  `node herdr/.config/herdr-app/mods/<mod>/test.mjs` for those that have one.
- Keep a mod's code in its `main.js`: Herdr won't import a second file through a stow link.
- `repo-changes` is the exception, for its `link.js`: link its whole folder, which stow then leaves alone:
  `rm -r ~/.config/herdr-app/mods/repo-changes` (only links and generated files) and
  `ln -s ../../../dotfiles/herdr/.config/herdr-app/mods/repo-changes ~/.config/herdr-app/mods/repo-changes`.
  Herdr doesn't see edits behind that link: `touch -h ~/.config/herdr-app/mods/repo-changes` reloads it.
- Herdr doesn't see edits made through a stow link. To reload after one:
  `touch -h ~/.config/herdr-app/mods/<mod>/main.js`.

## Snapshots (not stowed)

`snapshots/` holds point-in-time exports that are **not** symlinked — they're inputs for restoring state on a fresh machine.

| File                             | Content                                                                            | Restore                                                          |
| -------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `snapshots/gnome-dconf.ini`      | `dconf` dump of `/org/gnome/` (system + extensions + GNOME apps, secrets filtered) | `dconf load /org/gnome/ < snapshots/gnome-dconf.ini`             |
| `snapshots/gnome-extensions.txt` | Installed GNOME shell extensions                                                   | Reinstall via Extensions app / `gnome-extensions install`        |
| `snapshots/pkglist.txt`          | Explicitly installed pacman packages                                               | `sudo pacman -S --needed - < snapshots/pkglist.txt`              |
| `snapshots/aurlist.txt`          | AUR / foreign packages                                                             | Install via your AUR helper (`yay -S - < snapshots/aurlist.txt`) |

Regenerate snapshots: `./snapshot.sh`. Run before committing dotfiles changes.

## Raspberry Pi (`pi/`, not stowed)

Hardening + nightly backups for the headless Pi 4 running Hermes Agent. See [`pi/README.md`](pi/README.md).

## Keybindings (`gnome-keybinds.sh`)

`dconf` is where GNOME keeps shortcuts, and `snapshot.sh` dumps it — but a dump records
values, not intent. `gnome-keybinds.sh` is the intent: one table saying which key runs
what. It is idempotent, and it rebuilds the custom-keybinding list from scratch each run
so orphaned `custom<N>/` entries can't pile up in dconf.

```bash
stow --no-folding scripts   # several bindings point at ~/.local/bin
./gnome-keybinds.sh
```

GNOME spawns custom-keybinding commands through `g_spawn_command_line_async` — **there is
no shell**. Pipes, `&&`, and `$(...)` are passed through as literal argv and silently do
nothing. Anything with logic belongs in a script under `scripts/.local/bin/` (see `dnd`).

| Key | Action |
| --- | --- |
| `Super+Return` / `Super+T` | Ghostty |
| `Super+K` | Do Not Disturb (`dnd`) |
| `Super+Shift+P` | Cycle power profile (`toggle-power-profile`) |
| `Super+Print` | OCR screenshot |
| `Ctrl+Shift+Escape` | Resources (system monitor) |
| `Super+1`…`9` | Raise Nth dash-to-dock app |

## Not managed by stow

- `pacman.conf` — system file, copy manually to `/etc/pacman.conf` if needed.
- `sddm-theme/noir/` — SDDM login theme. Install with `sudo cp -r sddm-theme/noir /usr/share/sddm/themes/` and set `Current=noir` in `/etc/sddm.conf`.
- `powertune/` — battery tuning: `powertop --auto-tune` + RAPL PL1 cap (22W battery / 55W AC), re-run on boot and on AC plug/unplug. Install:
  ```sh
  sudo install -m755 powertune/powertune.sh /usr/local/bin/
  sudo install -m644 powertune/powertune.service /etc/systemd/system/
  sudo install -m644 powertune/99-powertune.rules /etc/udev/rules.d/
  sudo systemctl daemon-reload && sudo udevadm control --reload && sudo systemctl enable --now powertune
  ```
- `earlyoom/earlyoom` — earlyoom args (spare GNOME, kill browsers first). Install: `sudo install -m644 earlyoom/earlyoom /etc/default/earlyoom && sudo systemctl restart earlyoom`. Don't use a drop-in `Environment=`; the unit's `EnvironmentFile` overrides it.
- `backup.sh` — rsync-based external disk backup script. Edit `DEST_BASE_DIR` before use.

## Inactive desktop (niri + quickshell)

`niri/`, `quickshell/`, `walker/` and `elephant/` describe a scrolling-WM desktop that is
**not currently installed or running**. The configs are stowed, so editing them is live
the moment the stack is installed, but nothing reads them today.

`snapshots/pkglist.txt` does not contain any of it — the snapshot predates the experiment.
Reviving the stack means installing `niri quickshell walker elephant swaybg satty swayidle
brightnessctl` by hand first; the pkglist will not do it for you.

## Deliberately excluded

- `~/.config/gh/` — contains OAuth tokens. Use `gh auth login` after fresh install.
- `~/.ssh/`, `~/.gnupg/` — secrets. Back up out-of-band.
- `~/.icons/`, `~/.local/share/icons/` — icon themes (~40 MB). Reinstall via package manager.
- `~/.local/share/gnome-shell/extensions/` — tracked as list in `snapshots/gnome-extensions.txt`; reinstall, don't symlink.
- Browser profiles (`~/.mozilla`, `~/.config/google-chrome`) — use `backup.sh` rsync target instead.
- Most of `~/.claude/` — the `claude` package deliberately stows config only (~9 files). Everything else there is secrets, account state, or regenerable bulk (~660 MB):
  - `.credentials.json` — OAuth tokens. Re-run `claude` and log in.
  - `.claude.json` — machine ID, account UUIDs, per-project history. Machine-specific, regenerates.
  - `projects/`, `file-history/`, `history.jsonl`, `sessions/` — transcripts and edit history. This is the bulk of the 660 MB.
  - `plugins/` — reinstalled from marketplaces per `settings.json` `enabledPlugins`.
  - `skills/humanizer/` — upstream clone, not our work. Restore with
    `git clone https://github.com/blader/humanizer.git ~/.claude/skills/humanizer`.
  - caches (`cache/`, `paste-cache/`, `image-cache/`, `session-env/`, `shell-snapshots/`, `jobs/`) — all regenerable.

  `.gitignore` enforces this as an allowlist (`claude/.claude/*` plus `!` exceptions), so dropping a stray file into the package won't silently commit it.

## Setup on fresh machine

```bash
git clone <repo> ~/dotfiles
cd ~/dotfiles

# 1. Install packages
sudo pacman -S --needed - < snapshots/pkglist.txt
yay -S --needed - < snapshots/aurlist.txt   

# 2. Install stow + apply configs
sudo pacman -S stow
stow --no-folding fish tmux git kitty ghostty herdr starship fastfetch zed vscode fontconfig color gnome btop electron scripts wireplumber applications satty claude niri quickshell walker elephant

# 3. Restore GNOME settings
dconf load /org/gnome/ < snapshots/gnome-dconf.ini

# 4. Reinstall GNOME extensions listed in snapshots/gnome-extensions.txt (via Extensions app)

# 5. (wireplumber pkg) pin the AB13X DAC hardware mixer at 0 dB for full
#    headroom under software volume, then persist it so reboot/replug keeps it:
amixer -c "$(cat /proc/asound/cards | awk '/AB13X/{print $1; exit}')" sset PCM 100%
sudo alsactl store
```

## Backing up changes

Stowed configs are symlinks — editing the live file (e.g. `~/.tmux.conf`) edits the repo file directly. To capture changes:

```bash
cd ~/dotfiles

# 1. Refresh snapshots (dconf dump, extension list, pkglist, aurlist).
./snapshot.sh

# 2. Review what changed.
git status
git diff

# 3. Stage + commit + push.
git add -A
git commit -m "update configs"
git push
```

Run `./snapshot.sh` whenever:

- You change a GNOME setting via Settings / Tweaks / an extension.
- You install or remove a package (`pacman -S`, `paru -S`, etc.).
- You install or remove a GNOME shell extension.

The script auto-filters known secret patterns (GitHub PATs, OpenAI keys, AWS keys, etc.) from the dconf dump and bails if a token-shaped value survives. If you add an extension that stores credentials under a new key name, extend `SECRET_KEYS_REGEX` in `snapshot.sh`.

## Adding a new app

1. Create a new top-level dir named after the app.
2. Mirror the target path relative to `$HOME` inside it. For `~/.config/foo/bar.conf` → `foo/.config/foo/bar.conf`.
3. `mv ~/.config/foo/bar.conf foo/.config/foo/bar.conf && stow --no-folding foo`.
