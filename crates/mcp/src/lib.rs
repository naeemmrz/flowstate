//! FlowState's bridge for Claude Code and Claude Desktop.
//!
//! Claude starts this program and speaks MCP with it over stdin and stdout. The FlowState
//! window (desktop app or browser tab) connects to it with a WebSocket on 127.0.0.1, after both
//! sides have proved that they know the same connection code. Tool calls are passed on to the
//! window, which runs them; the bridge itself only reads and writes the files a tool names.
//!
//! See `docs/guide/claude.md` for the user's side and `docs/engineering/claude-bridge.md`
//! for the messages.

pub mod auth;
pub mod clients;
mod files;
mod hub;
mod mcp;

use std::io::{BufRead, IsTerminal};
use std::process::ExitCode;
use std::sync::Arc;

/// Version of the messages between the bridge and the window.
pub const LINK_VERSION: u64 = 1;
/// Ports tried in order; every running Claude Code session takes one.
pub const PORTS: std::ops::RangeInclusive<u16> = 47615..=47620;
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

const HELP: &str = "FlowState bridge for Claude Desktop and Claude Code

Claude starts this program itself, once `setup` has added it.

Commands:
  setup       add FlowState to the Claude programs on this computer and print the connection code
  remove      take FlowState out of them again
  code        print the connection code to enter in FlowState > Settings (browser version)
  new-code    make a new connection code; windows using the old one must be given the new one
  version     print the version
";

/// Run the bridge, or one of its commands (`args` without the program name).
pub fn cli(args: &[String]) -> ExitCode {
    let done = |r: Result<String, String>| match r {
        Ok(text) => {
            println!("{text}");
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    };
    match args.first().map(|a| a.trim_start_matches('-')) {
        None if std::io::stdin().is_terminal() => {
            eprintln!("{HELP}");
            ExitCode::SUCCESS
        }
        None => serve(),
        Some("setup") => done(setup(true)),
        Some("remove") => done(setup(false)),
        Some("code") => done(auth::connection_code()),
        Some("new-code") => done(auth::new_connection_code()),
        Some("version") => done(Ok(VERSION.into())),
        Some("help" | "h") => done(Ok(HELP.into())),
        Some(other) => done(Err(format!("Unknown command: {other}\n\n{HELP}"))),
    }
}

/// Add this program to every Claude program found, or take it out of them.
fn setup(add: bool) -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let found = clients::status(&exe);
    let mut out = vec![];
    for (key, name) in [("desktop", "Claude Desktop"), ("code", "Claude Code")] {
        out.push(if found[key]["found"] != true {
            format!("{name}: not found")
        } else {
            match clients::set(key, add, &exe, &[]) {
                Ok(()) if add => {
                    format!("{name}: FlowState added. Quit it completely and start it again")
                }
                Ok(()) => format!("{name}: FlowState removed"),
                Err(e) => format!("{name}: {e}"),
            }
        });
    }
    if add {
        out.push(format!(
            "\nConnection code, for FlowState > Settings > Claude:\n  {}",
            auth::connection_code()?
        ));
    }
    Ok(out.join("\n"))
}

/// Serve MCP on stdin and stdout until stdin closes.
fn serve() -> ExitCode {
    let hub = Arc::new(hub::Hub::default());
    // Without a port or a code the server still answers, and every call says what is wrong.
    if let Err(e) = hub::listen(&hub) {
        eprintln!("flowstate-mcp: {e}");
        hub.set_problem(e);
    }
    let server = Arc::new(mcp::Server::new(hub, Box::new(std::io::stdout())));
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if !line.trim().is_empty() {
            server.clone().handle(&line);
        }
    }
    ExitCode::SUCCESS
}
