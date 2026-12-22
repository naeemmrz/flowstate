# Working with Claude Code

[Claude Code](https://code.claude.com/docs) can work in the FlowState window you have open. You ask
in the terminal; it looks at plots, draws gates, reads statistics or makes a figure, and you watch
it happen. You can change anything it did, and it sees what you change.

## Before you turn it on

What Claude Code reads is sent to Anthropic, under the terms of your Claude account. That covers
sample names, tags, keywords it asks for, population names, statistics, histogram counts and
pictures of plots and pages. The FCS files themselves are not sent, but a sample name or a keyword
can identify a patient. Do not turn it on for data that must stay on your computer, and check your
institution's rules first.

It is off by default. FlowState has no other connection to Claude or to Anthropic.

FlowState is for research use only, with or without Claude Code. Check the gates and numbers it
gives you as you would check a colleague's.

## Setup: desktop app

1. In FlowState, open **Settings › Claude Code** and choose **Read only** or **Read and edit**.
2. Copy the command shown there and run it once in a terminal. On Windows it looks like this:

   ```
   claude mcp add --scope user flowstate -- "C:\Users\you\AppData\Local\FlowState\flowstate-desktop.exe" --mcp
   ```

3. Start Claude Code. Within a few seconds the status bar says **Claude connected**.

## Setup: browser version

The page cannot start programs, so Claude Code needs the small `flowstate-mcp` program next to it.
The browser zip has it in the `claude-code` folder for Windows and Linux. On macOS, build it with
Rust installed: `cargo install --git https://github.com/naeemmrz/flowstate flowstate-mcp`.

1. Add it to Claude Code, with the full path of the program:

   ```
   claude mcp add --scope user flowstate -- /path/to/claude-code/flowstate-mcp
   ```

2. Run `flowstate-mcp code`. It prints the connection code.
3. In FlowState, open **Settings › Claude Code**, choose the access, and enter the code.
4. Start Claude Code.

FlowState and Claude Code must run on the same computer.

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
project as it is. **Read and edit** allows all of them.

Gate positions are given and returned in data units, as on the axis labels. Editing a spillover
matrix, tilting quadrants and arranging a layout by hand stay with you.

## Keeping control

- Claude Code asks before it uses a tool, unless you have allowed it to go ahead.
- Each change is one undo step, labelled "Claude: …". Its own undo stops at the first change that
  is yours.
- Undoing an import, or opening a project over unsaved work, asks you in FlowState.
- A file that exists is not overwritten unless Claude Code asks for that explicitly.
- **Off** in Settings disconnects it at once.

With several projects open in tabs, Claude Code sees all of them and has to say which one it means.

## If it does not connect

- **"No FlowState window is connected"**: open FlowState and check that Settings › Claude Code is
  not off. In the browser version, check that the code is entered.
- **"The connection code does not match the bridge"** (browser version): run `flowstate-mcp code`
  again and enter what it prints. `flowstate-mcp new-code` makes a new code.
- **Claude Code does not list `flowstate`**: run `claude mcp list`. If FlowState has moved, remove
  the entry with `claude mcp remove --scope user flowstate` and add it again.
- Up to six Claude Code sessions can be connected at the same time.
