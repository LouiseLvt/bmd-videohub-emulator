#!/usr/bin/env sh
# Videohub Emulator launcher for macOS / Linux. Edit the ports below, or: ./start.sh 9991 8081
API_PORT=${1:-9990}
WEB_PORT=${2:-8080}
HOST=0.0.0.0
cd "$(dirname "$0")" || exit 1
exec node server.js --api-port "$API_PORT" --web-port "$WEB_PORT" --host "$HOST" --open
