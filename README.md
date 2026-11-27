# Videohub Emulator

A software stand-in for a **Blackmagic Videohub** video router. Use it to develop and test
control software, Companion configs, automation and so on without a physical router.

- **Real Videohub Ethernet Protocol** on TCP (port 9990 by default), so any software that talks to a Videohub can connect to it.
- **Web control panel**: a front panel with a LCD and TAKE / LOCK / TAKE MODE buttons, destination and source buttons,
  a crosspoint matrix (up to 1024×1024), label editing, signal/status simulation, connected clients and a live protocol traffic log.
- **Any size**: presets from 10×10 up to the Universal Videohub 288, or a custom size, plus monitoring outputs, RS-422 serial ports,
  processing units and frame buffers.
- **Interactive API docs** at `/docs`: a live protocol console plus "Try it" buttons for every TCP block and REST endpoint.
- **REST API + live events** (Server-Sent Events) if you'd rather drive it over HTTP.
- **No dependencies.** Plain Node.js (version 14 or newer), nothing to `npm install`.

## Start it

**Windows:** double-click **`start.bat`**. The web interface opens in your browser.

**macOS / Linux:** `./start.sh`, or `node server.js`

When it starts, the console shows:

```
  Videohub API  TCP port 9990   (point your control software here)
  Web UI        http://localhost:8080/
  API docs      http://localhost:8080/docs
```

Point your control software at this computer's IP address on port **9990**.

## Changing ports

You have several options. Choose whichever is easiest:

| Where | How |
|---|---|
| `start.bat` | Edit `set API_PORT=9990` and `set WEB_PORT=8080` at the top |
| Command line | `start.bat 9991 8081` or `node server.js --api-port 9991 --web-port 8081` |
| `config.json` | `"apiPort"` / `"webPort"` (used when no port is given on the command line) |
| Environment | `VIDEOHUB_API_PORT`, `VIDEOHUB_WEB_PORT` |

Priority: command line → environment → config.json → defaults.
If a port is already taken, the emulator says which one and how to change it.

Other options: `--host 127.0.0.1` (only this PC can connect), `--no-persist` (don't save state),
`--state other.json` (use a separate state file, e.g. to run two emulators at once), `--open` (open the browser).

**Running two routers at once:** `node server.js --api-port 9990 --web-port 8080` and
`node server.js --api-port 9991 --web-port 8081 --state data/router2.json`.

## Videohub protocol support

All protocol blocks are implemented, with the same behaviour as a real unit:

| Block | |
|---|---|
| `PROTOCOL PREAMBLE`, `VIDEOHUB DEVICE` | read (Friendly name writable) · `Device present: false / needs_update` can be simulated |
| `INPUT LABELS`, `OUTPUT LABELS`, `MONITORING OUTPUT LABELS`, `SERIAL PORT LABELS`, `FRAME LABELS` | read / write |
| `VIDEO OUTPUT ROUTING`, `MONITORING OUTPUT ROUTING`, `SERIAL PORT ROUTING`, `PROCESSING UNIT ROUTING`, `FRAME BUFFER ROUTING` | read / write |
| `VIDEO OUTPUT LOCKS` (+ monitoring, serial, processing, frame buffer locks) | O / L / U per client, `O` lock, `U` unlock, `F` force |
| `SERIAL PORT DIRECTIONS` | control / slave / auto |
| `VIDEO INPUT STATUS`, `VIDEO OUTPUT STATUS`, `SERIAL PORT STATUS`, `ALARM STATUS` | read-only, simulated from the web UI / REST |
| `CONFIGURATION` (`Take Mode`) | read / write |
| `PING:` | ACK |

The emulator behaves like this:

- On connect it sends the full prelude, ending with `END PRELUDE:`.
- A header with no body is a query: it answers `ACK` and sends the block back.
- A valid change gets `ACK`, then the changed lines are broadcast to every client. An invalid one gets `NAK` and nothing changes.
- Locks are per connection. When a client disconnects, its locks are released. A route to an output that someone else has locked is not
  applied, and the current value is echoed back.
- Blocks the configured model doesn't have are left out of the prelude and get `NAK`.
- Changing the router size or model disconnects TCP clients, the same way a router reboot would.
- Partial TCP packets, several blocks in one packet, and `\r\n` line endings are all handled.
- The reason for every NAK appears in the web log and in the docs console. It is not sent over TCP; a real Videohub only sends `NAK`.

## REST API (summary)

All indices are 0-based, the same as in the protocol. Full interactive reference: `http://localhost:8080/docs`.

```
GET  /api/state                        everything in one call
PUT  /api/device                       {"inputs":12,"outputs":12,"friendlyName":"Studio A"}
POST /api/routing/video                {"output":0,"input":3}   or an array for a salvo
PUT  /api/labels/inputs                {"index":0,"label":"Camera 1"}
POST /api/locks/video                  {"index":0,"lock":"O"}   (header X-Client-Name to own the lock)
PUT  /api/status/inputs                {"index":0,"status":"None"}   simulate signal loss
POST /api/protocol/raw                 raw protocol text in, emulator response out
GET  /api/events                       Server-Sent Events: change / reconfigure / clients / log
```

## Files

```
start.bat / start.sh   launchers (ports at the top)
config.json            default ports and options
server.js              entry point
lib/videohub.js        device state and protocol block logic
lib/protocol.js        TCP server for the Videohub Ethernet Protocol
lib/web.js             HTTP server, REST API, events
public/                web control panel and API docs
data/state.json        saved routing, labels and settings (created automatically; delete it to start from scratch)
```

## Notes

- Model names in the presets are close to what real units report. Every field is editable, so if your software checks the model name,
  you can set it to exactly what you need.
- The legacy Universal Videohub blocks (processing units, frame buffers, alarms) are off by default. Turn them on in Device Settings
  by giving them a count greater than 0.
- Windows Firewall may ask whether Node.js can accept connections the first time you start it. Allow it if other computers need to reach the emulator.
