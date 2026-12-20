---
name: herdr
description: Run agents or long-lived programs in Herdr terminals the user can watch, and show things in the Herdr window. Use inside Herdr (HC_TERMINAL_ID is set) to start, message or wait on another agent, keep a server running after this session, or open a file, terminal or panel for the user.
---

Herdr ships its own manuals, matched to the installed version. Read the one you need before the first command; don't rely on memory:

- `hc --skill`: run, read, message and wait on programs and agents.
- `herdr-app --skill`: change what the user sees (tabs, panes, files, panels).

Outside Herdr (`$HC_TERMINAL_ID` empty), don't use either unless the user asks.

## When to use an `hc` agent

Use the built-in Agent tool by default. An `hc` agent is a full Claude session on the user's plan limits, so start one only when:

- the user asked for it, or wants to watch, steer or take over the work; or
- it is a separate piece of work that runs in parallel and needs its own long session.

Give each a name, an exact scope and its own worktree if it edits files. `hc templates` lists ready-made roles; `reviewer` is a cheap second look at a change.

Agents and programs you start end when you end. Pass `--outlive-parent` only when the user wants one to stay, and tell them its name.
