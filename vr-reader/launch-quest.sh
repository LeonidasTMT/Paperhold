#!/usr/bin/env sh
# Suwayomi VR Reader launcher (macOS / Linux)
#
#   ./launch-quest.sh                                  demo mode (mock library)
#   ./launch-quest.sh ~/Manga                          local folder mode
#   ./launch-quest.sh http://192.168.1.10:4567         live mode (your server)
#
# For WebXR on a headset you need a secure context (https) or localhost:
# put this behind your own reverse proxy, or tunnel it (e.g. cloudflared).
# The session key is printed by the server and written to session-key.txt
# (never served over http).
cd "$(dirname "$0")" || exit 1
exec node quest-server.mjs "${VR_PORT:-8090}" "$@"