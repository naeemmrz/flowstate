# Working with Claude

[Claude Desktop](https://claude.com/download) and [Claude Code](https://code.claude.com/docs) can
work in the FlowState window you have open. You ask in the chat or the terminal; Claude looks at plots, draws gates, reads statistics or makes a figure, and you watch
it happen. You can change anything it did, and it sees what you change.

## Before you turn it on

What Claude reads is sent to Anthropic, under the terms of your Claude account. That covers
sample names, tags, keywords it asks for, population names, statistics, histogram counts and
pictures of plots and pages. The FCS files themselves are not sent, but a sample name or a keyword
can identify a patient. Do not turn it on for data that must stay on your computer, and check your
institution's rules first.

It is off by default. FlowState has no other connection to Claude or to Anthropic.

FlowState is for research use only, with or without Claude. Check the gates and numbers it
gives you as you would check a colleague's.

## Setup: desktop app

1. In FlowState, open **Settings › Claude** and choose **Read only** or **Read and edit**.
2. Press **Connect** next to Claude Desktop or Claude Code.
3. Quit that program completely and start it again. On Windows, Claude Desktop stays in the
   notification area when its window is closed: right-click its icon there and choose Quit.

Within a few seconds the status bar says **Claude connected**.

Connect adds one entry, `flowstate`, to the program's own settings and leaves the rest as it is; the
Claude Desktop settings file as it was is kept beside it. **Remove** takes the entry out again: do
that before you uninstall FlowState.

## Setup: browser version

A page cannot do this itself, so the browser zip has a small program for it in the `claude` folder.

1. **Windows:** double-click `connect-claude.bat`. **Linux:** run `./flowstate-mcp setup`.
   **macOS:** use the desktop app, or with Rust installed run
   `cargo install --git https://github.com/naeemmrz/flowstate flowstate-mcp`, then
   `flowstate-mcp setup`.
2. It adds FlowState to the Claude programs it finds and prints a connection code.
3. In FlowState, open **Settings › Claude**, choose the access, and enter the code.
4. Quit the Claude program completely and start it again.

Keep the folder where it is afterwards: Claude starts the program from there. `flowstate-mcp remove`
undoes the setup.

FlowState and Claude must run on the same computer; the Claude website and phone app cannot reach
it.

## Try it

> What samples are open in FlowState? Show me the first one.

> Gate the lymphocytes on FSC-A/SSC-A, then single cells, then live CD3+ cells. Show me each gate
> before you go on.

> Compare the CD4+ frequencies between the groups in a box plot, with a suitable test.

> Make a gating strategy page for sample 3 and save it as a PDF here.

## What it can do

| | Tools |
|---|---|
| Look | `list_projects`, `get_project`, `get_sample`, `get_statistics`, `get_gates`, `get_histogram`, `show_plot`, `show_figure`, `get_table` |
| Show you something | `show_in_app` |
| Files | `import_files`, `open_project`, `export_file`, `save_project` |
| Samples | `update_samples` (name, group, tags), `set_scale`, `set_compensation` |
| Gates | `create_gate`, `update_gate`, `delete_gate` |
| Results | `run_analysis`, `create_table`, `create_chart`, `create_strategy_page` |
| Undo | `undo` |

**Read only** allows the first two rows and `export_file`, which writes a new file but leaves the
project as it is; it never replaces a file that exists (that needs Read and edit). **Read and edit** allows all of them.

Gate positions are given and returned in data units, as on the axis labels. Editing a spillover
matrix, tilting quadrants and arranging a layout by hand stay with you.

## Keeping control

- Claude asks before it uses a tool, unless you have allowed it to go ahead.
- Each change is one undo step, labelled "Claude: …". Its own undo stops at the first change that
  is yours.
- Undoing an import, or opening a project over unsaved work, asks you in FlowState.
- A file that exists is not overwritten unless Claude asks for that explicitly.
- **Off** in Settings disconnects it at once.

With several projects open in tabs, Claude sees all of them and has to say which one it means.

## If it does not connect

- **"No FlowState window is connected"**: open FlowState and check that Settings › Claude is
  not off. In the browser version, check that the code is entered.
- **"The connection code does not match the bridge"** (browser version): run `flowstate-mcp code`
  again and enter what it prints. `flowstate-mcp new-code` makes a new code.
- **Claude does not know FlowState**: quit it completely and start it again. If FlowState has moved
  or was reinstalled elsewhere, press **Connect** again (browser version: run `setup` again).
- **Connect says nothing was found**: start Claude Desktop once, so that it makes its settings. For
  Claude Code, **Copy command** gives a line to run in a terminal.
- **A company computer** may not allow Claude to use local programs; ask who manages it.
- With Claude Desktop, give full paths for files to open or save.
- Up to six Claude sessions can be connected at the same time.
