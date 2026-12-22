FlowState, browser version

The app runs in Chrome or Edge, but it has to be served over http: a browser will not run it
opened as a file (double-clicking index.html shows a blank page).

Windows:  double-click  start.bat
macOS:    double-click  start.command  (the first time: right-click > Open)
Linux:    run           ./start.sh

Each starts a small local web server (Python 3 is needed, which macOS and most Linux systems
have; on Windows install it from python.org or the Microsoft Store) and opens
http://localhost:8765 in the default browser. Close the window to stop the server.

Claude Code: the claude-code folder holds flowstate-mcp, the program that lets Claude Code work in
the open project (flowstate-mcp.exe for Windows, flowstate-mcp for Linux). Setup:
https://github.com/naeemmrz/flowstate/blob/main/docs/guide/claude-code.md

Any other static web server works too, for example   npx serve .   in this folder.
