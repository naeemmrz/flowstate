#!/bin/sh
cd "$(dirname "$0")" || exit 1
(sleep 1; xdg-open http://localhost:8765 2>/dev/null || open http://localhost:8765) &
exec python3 -m http.server 8765 --bind 127.0.0.1
