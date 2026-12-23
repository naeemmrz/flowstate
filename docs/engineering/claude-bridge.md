# The Claude bridge

```
Claude  --MCP over stdio-->  flowstate-mcp  <--WebSocket on 127.0.0.1--  FlowState window(s)
```

Claude Desktop or Claude Code starts the bridge (`crates/mcp`; the desktop app is the same program with `--mcp`). The
bridge listens on the first free port of 47615 to 47620. Windows with access turned on try these
ports every 4 seconds. The bridge passes tool calls on and does the file reading and writing that a
page cannot; everything else happens in `packages/ui/src/claude`, through the same commands as the
user's clicks.

| File | |
|---|---|
| `crates/mcp/tools.json`, `instructions.md` | What Claude is told. Arguments are checked against the schemas in the bridge |
| `crates/mcp/src/mcp.rs` | MCP: revision 2026-07-28 and the earlier ones that start with `initialize` |
| `crates/mcp/src/hub.rs` | Listener, handshake, windows, calls |
| `crates/mcp/src/clients.rs` | Adding FlowState to Claude Desktop and Claude Code (Connect, `setup`) |
| `crates/mcp/src/files.rs` | Reading and writing files, by a list of extensions |
| `packages/ui/src/claude/link.ts` | The window's side of the connection |
| `packages/ui/src/claude/tools.ts` | One handler per tool |
| `packages/ui/src/claude/lookup.ts` | Finding samples, populations and channels by name |
| `packages/ui/src/claude/geometry.ts` | Gate geometry between data units and the axis scale |

To add a tool: describe it in `tools.json` and add its handler to `HANDLERS`. A unit test fails when
the two differ.

## Trust

Any program on the computer, and any web page, can open a WebSocket to a local port, and any program
can listen on one. So both sides prove that they know the connection code before anything else is
said. The code is 24 random characters in a file only the user can read. Neither side sends it.

1. window: `{t:"hello", v:1, nonce}`
2. bridge: `{t:"challenge", nonce, proof}`, or `{t:"refused", message}`
3. window, once the proof is right: `{t:"auth", proof, id, state}`
4. bridge, once that proof is right: `{t:"ready", version}`

`proof` is HMAC-SHA-256, keyed with the code, of `flowstate:<bridge|window>:<port>:<window
nonce>:<bridge nonce>`. The port is in it so that a program in the middle on another port cannot
pass proofs on. The bridge also refuses origins other than the desktop app and pages served from
this computer.

## Windows and packaged Claude Desktop

The packaged Claude Desktop has its own copy of `%APPDATA%`
(`%LOCALAPPDATA%\Packages\Claude_…\LocalCache\Roaming`), and so do the programs it starts. Connect
therefore writes the settings file in every Claude folder that exists, and the connection code is in
`%USERPROFILE%\.flowstate`, which both sides see alike.

## Messages after that

| From | Message |
|---|---|
| bridge | `{t:"call", id, name, args}`, `{t:"cancel", id}` |
| window | `{t:"progress", id, value, message}`, `{t:"result", id, content, isError}` |
| window | `{t:"state", state}` when its name, file, samples or access change |
| window | `{t:"file", id, op:"list"\|"read"\|"write", …}`, answered with `{t:"file", id, ok}` or `error` |

A message with bytes is a binary frame: the length of the JSON as u32 little-endian, the JSON, the
bytes. `LINK_VERSION` (lib.rs, link.ts) goes up when an older window or bridge would misunderstand.

## Edits

Calls that change something run one after another in each window. They dispatch commands with a label
starting "Claude:", which is how `undo` knows where Claude's own changes end. The window checks the
access setting itself, for each call.
