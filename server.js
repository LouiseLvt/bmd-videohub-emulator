#!/usr/bin/env node
'use strict';

/**
 * Videohub Emulator - entry point.
 *
 * Port settings, in order of priority:
 *   1. command line   --api-port 9990 --web-port 8080 --host 0.0.0.0
 *   2. environment    VIDEOHUB_API_PORT / VIDEOHUB_WEB_PORT / VIDEOHUB_HOST
 *   3. config.json    { "apiPort": 9990, "webPort": 8080, "host": "0.0.0.0" }
 *   4. defaults       9990 / 8080 / 0.0.0.0
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { Videohub } = require('./lib/videohub');
const { ProtocolServer } = require('./lib/protocol');
const { createWebServer } = require('./lib/web');
const pkg = require('./package.json');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    let [k, v] = a.slice(2).split(/=(.*)/s);
    if (v === undefined) {
      const n = argv[i + 1];
      if (n !== undefined && !n.startsWith('--')) { v = n; i++; } else v = 'true';
    }
    out[k] = v;
  }
  return out;
}

function usage() {
  console.log(`
Videohub Emulator ${pkg.version}

Usage: node server.js [options]

  --api-port <n>     TCP port for the Videohub Ethernet Protocol   (default 9990)
  --web-port <n>     HTTP port for the web interface + REST API    (default 8080)
  --host <addr>      Address to listen on, 0.0.0.0 = all, 127.0.0.1 = this PC only
  --config <file>    Config file (default: config.json next to server.js)
  --state <file>     Where routing/labels are saved (default: data/state.json)
  --no-persist       Do not save state between runs
  --open             Open the web interface in the default browser once started
  --help             Show this help
`);
}

const args = parseArgs(process.argv.slice(2));
if (args.help || args.h) { usage(); process.exit(0); }

const configPath = path.resolve(args.config || path.join(__dirname, 'config.json'));
let fileCfg = {};
try {
  fileCfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') { console.error(`Could not read ${configPath}: ${e.message}`); process.exit(1); }
}

const pickVal = (...vals) => vals.find(v => v !== undefined && v !== null && v !== '');
const env = process.env;

function port(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    console.error(`\n  ERROR: ${name} "${value}" is not a valid port (1-65535).\n`);
    process.exit(1);
  }
  return n;
}

const settings = {
  apiPort: port(pickVal(args['api-port'], env.VIDEOHUB_API_PORT, fileCfg.apiPort, 9990), 'API port'),
  webPort: port(pickVal(args['web-port'], env.VIDEOHUB_WEB_PORT, fileCfg.webPort, 8080), 'Web port'),
  host: String(pickVal(args.host, env.VIDEOHUB_HOST, fileCfg.host, '0.0.0.0')),
  persist: !(args['no-persist'] === 'true' || fileCfg.persistState === false),
  statePath: path.resolve(__dirname, pickVal(args.state, fileCfg.stateFile, 'data/state.json')),
};

if (settings.apiPort === settings.webPort) {
  console.error(`\n  ERROR: API port and web port are both ${settings.apiPort}. They must be different.\n`);
  process.exit(1);
}

const hub = new Videohub({ statePath: settings.statePath, persist: settings.persist });
const proto = new ProtocolServer(hub);
const web = createWebServer({ hub, proto, settings, publicDir: path.join(__dirname, 'public'), version: pkg.version });

function portError(e, which, p, flag, batVar, cfgKey) {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n  ERROR: ${which} port ${p} is already in use by another program.`);
    console.error(`  Pick another one: edit ${batVar} in start.bat, "${cfgKey}" in config.json,`);
    console.error(`  or run:  node server.js ${flag} <port>\n`);
  } else if (e.code === 'EACCES') {
    console.error(`\n  ERROR: No permission to use ${which} port ${p}. Try a port above 1024.\n`);
  } else {
    console.error(`\n  ERROR starting ${which} server on port ${p}: ${e.message}\n`);
  }
  process.exit(1);
}

(async () => {
  try { await proto.listen(settings.apiPort, settings.host); } catch (e) { portError(e, 'Videohub API (TCP)', settings.apiPort, '--api-port', 'API_PORT', 'apiPort'); }
  try { await web.listen(settings.webPort, settings.host); } catch (e) { proto.close(); portError(e, 'Web interface', settings.webPort, '--web-port', 'WEB_PORT', 'webPort'); }

  const c = hub.config;
  const ips = Object.values(os.networkInterfaces()).flat().filter(a => a && (a.family === 'IPv4' || a.family === 4) && !a.internal).map(a => a.address);
  const line = '─'.repeat(64);
  console.log(`\n${line}\n  Videohub Emulator ${pkg.version}\n${line}`);
  console.log(`  Device        ${c.modelName}  (${c.inputs} in × ${c.outputs} out)`);
  console.log(`  Videohub API  TCP port ${settings.apiPort}   (point your control software here)`);
  console.log(`  Web UI        http://localhost:${settings.webPort}/`);
  console.log(`  API docs      http://localhost:${settings.webPort}/docs`);
  if (settings.host === '0.0.0.0' && ips.length) console.log(`  On network    ${ips.map(ip => ip).join(', ')}`);
  console.log(`  State file    ${settings.persist ? settings.statePath : '(not saved)'}`);
  console.log(`${line}\n  Press Ctrl+C to stop.\n`);

  if (args.open === 'true' || args.open === '1') {
    const url = `http://localhost:${settings.webPort}/`;
    const { spawn } = require('child_process');
    const win = process.platform === 'win32';
    const cmd = win ? ['cmd.exe', ['/d', '/s', '/c', `start "" "${url}"`]]
      : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    try {
      spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: win }).on('error', () => {}).unref();
    } catch { /* no browser available */ }
  }
})();

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping…');
  hub.saveNow();
  proto.close();
  web.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
