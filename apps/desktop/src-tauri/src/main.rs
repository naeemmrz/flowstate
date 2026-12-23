#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::ExitCode;

fn main() -> ExitCode {
    // `flowstate --mcp` is the bridge Claude Code starts: no window, only stdin and stdout
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|a| a == "--mcp") {
        return flowstate_mcp::cli(&args[1..]);
    }
    flowstate_desktop_lib::run();
    ExitCode::SUCCESS
}
