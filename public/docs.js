'use strict';
/* Interactive API documentation for the Videohub Emulator. */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
let INFO = null, STATE = null;

function toast(msg, err) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = ''), 3000);
}

/* ================================================================== protocol reference */

const last = n => Math.max(0, Math.min(n - 1, 2));
const C = () => STATE.config;

const BLOCKS = [
  {
    name: 'PING', rw: 'command', always: true,
    desc: 'Keep-alive / connection check. The emulator answers <code>ACK</code>. Most control software sends this every few seconds.',
    examples: () => [['Ping', 'PING:\n\n']],
  },
  {
    name: 'PROTOCOL PREAMBLE', rw: 'read only',
    desc: 'First block of the prelude. <code>Version</code> is the protocol version (configurable in Device Settings; real 12G units report 2.8).',
    examples: () => [['Query', 'PROTOCOL PREAMBLE:\n\n']],
  },
  {
    name: 'VIDEOHUB DEVICE', rw: 'read, Friendly name writable',
    desc: 'Device description: <code>Device present</code> (true / false / needs_update), model name, friendly name, unique ID and port counts. ' +
      'When <code>Device present</code> is not <code>true</code> the prelude contains only this block and every command is refused with NAK. ' +
      'Only <code>Friendly name</code> can be changed by a client.',
    examples: () => [['Query', 'VIDEOHUB DEVICE:\n\n'], ['Rename device', 'VIDEOHUB DEVICE:\nFriendly name: Studio A Router\n\n']],
  },
  {
    name: 'INPUT LABELS', rw: 'read / write',
    desc: 'One line per input: <code>&lt;index&gt; &lt;label&gt;</code>. Labels may contain spaces. You can change any number of labels in one block.',
    examples: () => [['Query', 'INPUT LABELS:\n\n'], ['Rename input 1', 'INPUT LABELS:\n0 Camera 1\n\n'],
      ['Rename several', `INPUT LABELS:\n0 Camera 1\n1 Camera 2\n${last(C().inputs)} Playout A\n\n`]],
  },
  {
    name: 'OUTPUT LABELS', rw: 'read / write',
    desc: 'One line per output: <code>&lt;index&gt; &lt;label&gt;</code>.',
    examples: () => [['Query', 'OUTPUT LABELS:\n\n'], ['Rename output 1', 'OUTPUT LABELS:\n0 Program Monitor\n\n']],
  },
  {
    name: 'MONITORING OUTPUT LABELS', rw: 'read / write', countKey: 'monitoring',
    desc: 'Labels of the monitoring outputs (only on models that have them – set "Monitoring outputs" in Device Settings).',
    examples: () => [['Query', 'MONITORING OUTPUT LABELS:\n\n'], ['Rename', 'MONITORING OUTPUT LABELS:\n0 QC Monitor\n\n']],
  },
  {
    name: 'SERIAL PORT LABELS', rw: 'read / write', countKey: 'serial',
    desc: 'Labels of the RS-422 deck control ports.',
    examples: () => [['Query', 'SERIAL PORT LABELS:\n\n'], ['Rename', 'SERIAL PORT LABELS:\n0 VTR 1\n\n']],
  },
  {
    name: 'FRAME LABELS', rw: 'read / write', countKey: 'frames',
    desc: 'Labels of frame buffers (legacy Universal Videohub feature).',
    examples: () => [['Query', 'FRAME LABELS:\n\n'], ['Rename', 'FRAME LABELS:\n0 Slate\n\n']],
  },
  {
    name: 'VIDEO OUTPUT ROUTING', rw: 'read / write',
    desc: 'One line per output: <code>&lt;output&gt; &lt;input&gt;</code>. This is the crosspoint. Send several lines to make a salvo in one go. ' +
      'Outputs locked by <em>another</em> client are left unchanged (the current value is echoed back so you can see the route did not happen). ' +
      'An out-of-range index or a malformed line makes the whole block fail with NAK.',
    examples: () => [['Query', 'VIDEO OUTPUT ROUTING:\n\n'], ['Route input 2 → output 1', 'VIDEO OUTPUT ROUTING:\n0 1\n\n'],
      ['Salvo (3 routes)', `VIDEO OUTPUT ROUTING:\n0 ${last(C().inputs)}\n1 ${last(C().inputs)}\n${last(C().outputs)} 0\n\n`],
      ['Invalid (NAK)', `VIDEO OUTPUT ROUTING:\n0 ${C().inputs}\n\n`]],
  },
  {
    name: 'MONITORING OUTPUT ROUTING', rw: 'read / write', countKey: 'monitoring',
    desc: '<code>&lt;monitoring output&gt; &lt;input&gt;</code>.',
    examples: () => [['Query', 'MONITORING OUTPUT ROUTING:\n\n'], ['Route', 'MONITORING OUTPUT ROUTING:\n0 1\n\n']],
  },
  {
    name: 'SERIAL PORT ROUTING', rw: 'read / write', countKey: 'serial',
    desc: '<code>&lt;serial port&gt; &lt;serial port&gt;</code>: connects one RS-422 port to another.',
    examples: () => [['Query', 'SERIAL PORT ROUTING:\n\n'], ['Route', `SERIAL PORT ROUTING:\n0 ${last(C().serial || 1)}\n\n`]],
  },
  {
    name: 'PROCESSING UNIT ROUTING', rw: 'read / write', countKey: 'processing',
    desc: '<code>&lt;processing unit&gt; &lt;input&gt;</code> (legacy Universal Videohub).',
    examples: () => [['Query', 'PROCESSING UNIT ROUTING:\n\n'], ['Route', 'PROCESSING UNIT ROUTING:\n0 1\n\n']],
  },
  {
    name: 'FRAME BUFFER ROUTING', rw: 'read / write', countKey: 'frames',
    desc: '<code>&lt;frame buffer&gt; &lt;input&gt;</code> (legacy Universal Videohub).',
    examples: () => [['Query', 'FRAME BUFFER ROUTING:\n\n'], ['Route', 'FRAME BUFFER ROUTING:\n0 1\n\n']],
  },
  {
    name: 'VIDEO OUTPUT LOCKS', rw: 'read / write',
    desc: 'Lock state per output, <strong>from the point of view of the receiving client</strong>: ' +
      '<code>O</code> = owned (locked by you), <code>L</code> = locked by someone else (another client or the front panel), <code>U</code> = unlocked. ' +
      'To change: send <code>O</code> to lock, <code>U</code> to unlock your own lock, <code>F</code> to force-unlock anybody\'s lock. ' +
      'A client\'s locks are released automatically when it disconnects. Try locking here and then routing that output from the control panel.',
    examples: () => [['Query', 'VIDEO OUTPUT LOCKS:\n\n'], ['Lock output 1', 'VIDEO OUTPUT LOCKS:\n0 O\n\n'],
      ['Unlock output 1', 'VIDEO OUTPUT LOCKS:\n0 U\n\n'], ['Force unlock output 1', 'VIDEO OUTPUT LOCKS:\n0 F\n\n']],
  },
  {
    name: 'MONITORING OUTPUT LOCKS', rw: 'read / write', countKey: 'monitoring',
    desc: 'Same as VIDEO OUTPUT LOCKS, for monitoring outputs.',
    examples: () => [['Query', 'MONITORING OUTPUT LOCKS:\n\n'], ['Lock', 'MONITORING OUTPUT LOCKS:\n0 O\n\n']],
  },
  {
    name: 'SERIAL PORT LOCKS', rw: 'read / write', countKey: 'serial',
    desc: 'Same as VIDEO OUTPUT LOCKS, for serial ports.',
    examples: () => [['Query', 'SERIAL PORT LOCKS:\n\n'], ['Lock', 'SERIAL PORT LOCKS:\n0 O\n\n']],
  },
  {
    name: 'PROCESSING UNIT LOCKS', rw: 'read / write', countKey: 'processing',
    desc: 'Same as VIDEO OUTPUT LOCKS, for processing units.',
    examples: () => [['Query', 'PROCESSING UNIT LOCKS:\n\n'], ['Lock', 'PROCESSING UNIT LOCKS:\n0 O\n\n']],
  },
  {
    name: 'FRAME BUFFER LOCKS', rw: 'read / write', countKey: 'frames',
    desc: 'Same as VIDEO OUTPUT LOCKS, for frame buffers.',
    examples: () => [['Query', 'FRAME BUFFER LOCKS:\n\n'], ['Lock', 'FRAME BUFFER LOCKS:\n0 O\n\n']],
  },
  {
    name: 'SERIAL PORT DIRECTIONS', rw: 'read / write', countKey: 'serial',
    desc: 'Direction of each RS-422 port: <code>control</code> (port controls a deck), <code>slave</code> (port is controlled) or <code>auto</code>.',
    examples: () => [['Query', 'SERIAL PORT DIRECTIONS:\n\n'], ['Set port 1 to control', 'SERIAL PORT DIRECTIONS:\n0 control\n\n']],
  },
  {
    name: 'VIDEO INPUT STATUS', rw: 'read only',
    desc: 'Interface type / signal state per input: <code>BNC</code>, <code>Optical</code>, <code>Thunderbolt</code> or <code>None</code>. ' +
      'Read-only over TCP (writing gives NAK). Simulate changes in the control panel ("Signals &amp; Status") or with <code>PUT /api/status/inputs</code>: clients receive the update as a broadcast.',
    examples: () => [['Query', 'VIDEO INPUT STATUS:\n\n'], ['Write attempt (NAK)', 'VIDEO INPUT STATUS:\n0 None\n\n']],
  },
  {
    name: 'VIDEO OUTPUT STATUS', rw: 'read only',
    desc: 'Same values as VIDEO INPUT STATUS, per output.',
    examples: () => [['Query', 'VIDEO OUTPUT STATUS:\n\n']],
  },
  {
    name: 'SERIAL PORT STATUS', rw: 'read only', countKey: 'serial',
    desc: '<code>RS422</code> or <code>None</code> per serial port.',
    examples: () => [['Query', 'SERIAL PORT STATUS:\n\n']],
  },
  {
    name: 'ALARM STATUS', rw: 'read only',
    desc: 'Hardware alarms as <code>&lt;name&gt;: &lt;status&gt;</code> lines (power supplies, fans, temperature). Only sent when enabled in Device Settings; values can be simulated from the control panel.',
    examples: () => [['Query', 'ALARM STATUS:\n\n']],
  },
  {
    name: 'CONFIGURATION', rw: 'read / write',
    desc: '<code>Take Mode: true|false</code>. Take mode only affects the front panel (a route has to be confirmed with TAKE); protocol routes are always immediate.',
    examples: () => [['Query', 'CONFIGURATION:\n\n'], ['Enable take mode', 'CONFIGURATION:\nTake Mode: true\n\n'], ['Disable take mode', 'CONFIGURATION:\nTake Mode: false\n\n']],
  },
  {
    name: 'END PRELUDE', rw: 'marker',
    desc: 'Sent once, after the last block of the initial status dump. From then on, the client only receives ACK/NAK and change updates. Cannot be queried.',
    examples: () => [],
  },
];

function blockEnabled(b) {
  if (b.always) return true;
  return STATE.enabled.includes(b.name) || b.name === 'END PRELUDE';
}

/* ================================================================== REST reference */

const ROUTE_TYPES = ['video', 'monitoring', 'serial', 'processing', 'frame'];
const LABEL_TYPES = ['inputs', 'outputs', 'monitoring', 'serial', 'frames'];
const STATUS_TYPES = ['inputs', 'outputs', 'serial'];

const ENDPOINTS = [
  { group: 'Device', method: 'GET', path: '/api/info', desc: 'Emulator info: version, ports, listening address, this computer\'s IP addresses.' },
  { group: 'Device', method: 'GET', path: '/api/state', desc: 'Complete device state in one call: config, enabled protocol blocks, labels, routing, locks (owner ids), status, alarms.' },
  { group: 'Device', method: 'GET', path: '/api/presets', desc: 'Available model presets.' },
  { group: 'Device', method: 'GET', path: '/api/device', desc: 'Current device configuration.' },
  {
    group: 'Device', method: 'PUT', path: '/api/device',
    desc: 'Change device settings. Send only the fields you want to change. Changing size/model/protocol fields drops all TCP clients (like a reboot) so they read the new prelude; ' +
      'changing only <code>friendlyName</code> or <code>takeMode</code> is live.',
    params: [['modelName', 'string'], ['friendlyName', 'string'], ['uniqueId', '12 hex chars'], ['protocolVersion', 'e.g. "2.8"'],
      ['devicePresent', '"true" | "false" | "needs_update"'], ['inputs / outputs', '1 – 1024'], ['monitoring / serial / processing / frames', '0 – 1024'],
      ['takeMode / statusBlocks / alarms', 'boolean']],
    body: { friendlyName: 'Studio A Router' },
    examples: [['Rename', { friendlyName: 'Studio A Router' }], ['Make it 12x12', { inputs: 12, outputs: 12, modelName: 'Blackmagic Smart Videohub 12 x 12' }],
      ['Add 2 monitoring + 4 serial', { monitoring: 2, serial: 4 }], ['Simulate "no device"', { devicePresent: 'false' }], ['Device back', { devicePresent: 'true' }]],
  },
  { group: 'Device', method: 'GET', path: '/api/configuration', desc: 'Take mode setting.' },
  { group: 'Device', method: 'PUT', path: '/api/configuration', desc: 'Set take mode. Same as the protocol block CONFIGURATION.', body: { takeMode: true } },

  { group: 'Routing', method: 'GET', path: '/api/routing', desc: 'All routing tables as arrays: index = destination, value = source.' },
  { group: 'Routing', method: 'GET', path: '/api/routing/{type}', desc: 'One routing table as <code>[{output, input}]</code>.', types: ROUTE_TYPES },
  {
    group: 'Routing', method: 'POST', path: '/api/routing/{type}', types: ROUTE_TYPES,
    desc: 'Route one or many destinations (0-based). Body is <code>{output, input}</code>, an array of them, or <code>{routes: [...]}</code>. ' +
      'Destinations locked by another client are returned in <code>skipped</code>. Every TCP client receives the change, exactly as if a client had sent it.',
    params: [['output', 'destination index (0-based)'], ['input', 'source index (0-based)'], ['X-Client-Name header', 'optional: act as a named client (lock ownership)']],
    body: { output: 0, input: 1 },
    examples: [['Single route', { output: 0, input: 1 }], ['Salvo', [{ output: 0, input: 2 }, { output: 1, input: 2 }, { output: 2, input: 3 }]]],
  },

  { group: 'Labels', method: 'GET', path: '/api/labels', desc: 'All label lists.' },
  { group: 'Labels', method: 'GET', path: '/api/labels/{type}', types: LABEL_TYPES, desc: 'One label list as <code>[{index, label}]</code>.' },
  {
    group: 'Labels', method: 'PUT', path: '/api/labels/{type}', types: LABEL_TYPES,
    desc: 'Rename one or many. Body <code>{index, label}</code> or an array.',
    body: { index: 0, label: 'Camera 1' },
    examples: [['One', { index: 0, label: 'Camera 1' }], ['Several', [{ index: 0, label: 'Camera 1' }, { index: 1, label: 'Camera 2' }, { index: 2, label: 'Graphics' }]]],
  },

  { group: 'Locks', method: 'GET', path: '/api/locks', desc: 'Lock states (O/L/U) of every type, seen by the caller (X-Client-Name or the front panel).' },
  { group: 'Locks', method: 'GET', path: '/api/locks/{type}', types: ROUTE_TYPES, desc: 'Lock state + owner id per destination.' },
  {
    group: 'Locks', method: 'POST', path: '/api/locks/{type}', types: ROUTE_TYPES,
    desc: 'Lock / unlock. <code>lock</code>: <code>O</code>|<code>lock</code>, <code>U</code>|<code>unlock</code>, <code>F</code>|<code>force</code>. ' +
      'Without X-Client-Name the lock belongs to the front panel (TCP clients see it as <code>L</code>).',
    params: [['index', 'destination index'], ['lock', 'O / U / F'], ['X-Client-Name header', 'optional owner name']],
    body: { index: 0, lock: 'O' }, header: 'my-automation',
    examples: [['Lock', { index: 0, lock: 'O' }], ['Unlock', { index: 0, lock: 'U' }], ['Force unlock', { index: 0, lock: 'F' }]],
  },

  { group: 'Status & alarms', method: 'GET', path: '/api/status/{type}', types: STATUS_TYPES, desc: 'Signal / interface status per port.' },
  {
    group: 'Status & alarms', method: 'PUT', path: '/api/status/{type}', types: STATUS_TYPES,
    desc: 'Simulate a status change (e.g. a cable unplugged). Video values: BNC, Optical, Thunderbolt, None. Serial: RS422, None. Broadcast to TCP clients.',
    body: { index: 0, status: 'None' },
    examples: [['Input 1 lost', { index: 0, status: 'None' }], ['Input 1 back', { index: 0, status: 'BNC' }]],
  },
  { group: 'Status & alarms', method: 'GET', path: '/api/serial-directions', desc: 'Serial port directions (needs serial ports).' },
  { group: 'Status & alarms', method: 'PUT', path: '/api/serial-directions', desc: 'Set a direction: control, slave or auto.', body: { index: 0, direction: 'control' } },
  { group: 'Status & alarms', method: 'GET', path: '/api/alarms', desc: 'Alarm list.' },
  { group: 'Status & alarms', method: 'PUT', path: '/api/alarms', desc: 'Simulate an alarm (ALARM STATUS must be enabled in device settings).', body: { name: 'Fan 1', status: 'fail' } },

  { group: 'Clients & log', method: 'GET', path: '/api/clients', desc: 'Connected TCP clients and web console sessions.' },
  { group: 'Clients & log', method: 'DELETE', path: '/api/clients/{id}', desc: 'Disconnect a client (get the id from GET /api/clients, e.g. <code>tcp-3</code>).', idParam: 'tcp-1' },
  { group: 'Clients & log', method: 'GET', path: '/api/log?since=0&limit=50', desc: 'Protocol traffic log. <code>dir</code>: in (from client), out (to client), event. Use <code>since</code> = last <code>seq</code> to poll.' },
  { group: 'Clients & log', method: 'DELETE', path: '/api/log', desc: 'Clear the traffic log.' },
  {
    group: 'Clients & log', method: 'POST', path: '/api/reset', desc: 'Reset to defaults. Omit the body to reset everything, or choose parts.',
    body: { labels: false, routing: true, locks: true, status: false },
  },

  {
    group: 'Protocol over HTTP', method: 'POST', path: '/api/protocol/raw', bodyType: 'text',
    desc: 'One-shot: opens a temporary protocol session, sends your text, returns what the emulator answered, closes. Add <code>?prelude=1</code> to also get the prelude. The trailing blank line is added for you.',
    body: 'VIDEO OUTPUT ROUTING:\n0 1',
  },
  { group: 'Protocol over HTTP', method: 'GET', path: '/api/protocol/prelude', desc: 'The prelude a newly connected client would receive (text/plain).' },
  { group: 'Protocol over HTTP', method: 'POST', path: '/api/protocol/sessions', desc: 'Open a persistent protocol session (what the console on the right uses). Returns its id and the prelude. Sessions expire after 15 minutes idle.' },
  { group: 'Protocol over HTTP', method: 'POST', path: '/api/protocol/sessions/{id}/send', bodyType: 'text', idParam: 'console-1', desc: 'Send text to a session; returns everything the session received since the last call, plus <code>notes</code> explaining NAKs.', body: 'PING:' },
  { group: 'Protocol over HTTP', method: 'GET', path: '/api/protocol/sessions/{id}', idParam: 'console-1', desc: 'Poll a session for broadcasts it received.' },
  { group: 'Protocol over HTTP', method: 'DELETE', path: '/api/protocol/sessions/{id}', idParam: 'console-1', desc: 'Close a session (releases its locks).' },

  { group: 'Live events', method: 'GET', path: '/api/events', sse: true, desc: 'Server-Sent Events stream: <code>change</code> (section + indices), <code>reconfigure</code>, <code>clients</code>, <code>log</code>. Use it to mirror the router in your own UI.' },
];

/* ================================================================== rendering */

function host() { return location.hostname || 'localhost'; }

function renderNav() {
  const groups = [...new Set(ENDPOINTS.map(e => e.group))];
  $('#nav').innerHTML = `
    <h4>Guide</h4>
    <a href="#start">Getting started</a><a href="#format">Message format</a><a href="#behaviour">Emulator behaviour</a>
    <h4>TCP protocol (:${INFO.apiPort})</h4>
    ${BLOCKS.map(b => `<a href="#tcp-${slug(b.name)}" title="${b.name}"><span class="badge ${blockEnabled(b) ? 'on' : 'off'}" style="padding:0 5px">●</span>${b.name}</a>`).join('')}
    <h4>REST API (:${INFO.webPort})</h4>
    ${groups.map(g => `<a href="#rest-${slug(g)}">${g}</a>`).join('')}`;
}

function renderContent() {
  const c = STATE.config;
  const ips = INFO.addresses.filter(a => a !== '127.0.0.1');
  let html = `
  <h1>Videohub Emulator API</h1>
  <p class="muted">Emulating <b>${esc(c.modelName)}</b> · ${c.inputs} inputs × ${c.outputs} outputs · protocol ${esc(c.protocolVersion)}. Everything on this page runs against the live emulator.</p>

  <h2 id="start">Getting started</h2>
  <div class="kv">
    <span>Videohub protocol</span><span><b>TCP ${esc(host())}:${INFO.apiPort}</b> – point Videohub Control/Companion/your software here</span>
    <span>Other machines</span><span>${ips.length ? ips.map(ip => `<b>${esc(ip)}:${INFO.apiPort}</b>`).join(', ') : '—'}${INFO.host === '127.0.0.1' ? ' (disabled: listening on 127.0.0.1 only)' : ''}</span>
    <span>REST / web</span><span><b>http://${esc(location.host)}/api/…</b> (JSON, CORS enabled)</span>
  </div>
  <p>Quick manual test from a terminal: <code>ncat ${esc(host())} ${INFO.apiPort}</code> (Nmap), PuTTY with connection type <em>Raw</em>,
     or <code>telnet ${esc(host())} ${INFO.apiPort}</code>. Type a block and finish it with an empty line.
     Or just use the console on the right: it is a real client of the emulator.</p>

  <h2 id="format">Message format</h2>
  <p>Plain UTF-8 text over TCP. Messages are <strong>blocks</strong>: a header line in capitals ending with <code>:</code>, zero or more body lines, then an <strong>empty line</strong>. Lines end with <code>\\n</code> (<code>\\r\\n</code> is accepted). All indices are <strong>0-based</strong> (output "1" on the front panel is index 0).</p>
  <pre class="code">VIDEO OUTPUT ROUTING:     ← header
4 7                       ← output 5 takes input 8
5 7
                          ← empty line ends the block</pre>
  <ul>
    <li><b>On connect</b> the emulator sends the whole state (the <em>prelude</em>), ending with <code>END PRELUDE:</code>.</li>
    <li><b>Query</b>: send a header with no body (<code>OUTPUT LABELS:</code> + empty line) → <code>ACK</code> followed by the full block, to you only.</li>
    <li><b>Change</b>: send a header with body lines → <code>ACK</code> if the block is valid, <code>NAK</code> if not (nothing applied).
      After the ACK, the changed lines are sent to <em>every</em> connected client, including you. Your software should update its state from these broadcasts.</li>
    <li><b>Keep-alive</b>: <code>PING:</code> → <code>ACK</code>.</li>
  </ul>

  <h2 id="behaviour">Emulator behaviour</h2>
  <ul>
    <li>Blocks that the current model doesn't have (e.g. serial ports on a model with 0) are not in the prelude and get <code>NAK</code>. Add them in <a href="/" target="_blank">Device Settings</a>.</li>
    <li>Changing the size or model disconnects every TCP client (like a router reboot). Reconnecting clients receive the new prelude.</li>
    <li>Locks are tracked per connection; a client's locks are released when it disconnects. The web control panel acts as the router front panel.</li>
    <li>When a NAK happens, the reason is shown in this console and in the Clients &amp; Log tab (it is not sent on the wire – a real Videohub only says NAK).</li>
    <li>Routing, labels and settings are saved to <code>data/state.json</code> and restored on the next start.</li>
  </ul>

  <h2 id="tcp">TCP protocol reference</h2>`;

  for (const b of BLOCKS) {
    const on = blockEnabled(b);
    const ex = on ? b.examples() : [];
    html += `
    <details class="ep" id="tcp-${slug(b.name)}" ${b.name === 'VIDEO OUTPUT ROUTING' ? 'open' : ''}>
      <summary><span class="m TCP">TCP</span><span class="title">${b.name}:</span><span class="badge">${b.rw}</span>
        <span class="badge ${on ? 'on' : 'off'}">${on ? 'available' : 'not on this model'}</span></summary>
      <div class="body">
        <p class="desc">${b.desc}</p>
        ${on && b.name !== 'END PRELUDE' && b.name !== 'PING' ? `<pre class="code">${esc(currentBlock(b.name))}</pre>` : ''}
        ${!on ? `<p class="note">Enable it in Device Settings (set the matching port count${b.name.includes('STATUS') ? ' or turn on status/alarm blocks' : ''}) to try it.</p>` : ''}
        <div class="ex-btns">${ex.map(([label, text], i) => `<button class="btn sm" data-tcp="${esc(b.name)}" data-i="${i}" title="${esc(text)}">▶ ${esc(label)}</button>`).join('')}</div>
      </div>
    </details>`;
  }

  html += `<h2 id="rest">REST API reference</h2>
    <p>JSON over HTTP on port <b>${INFO.webPort}</b>. Indices are 0-based, like the protocol. Errors return <code>{"error": "…"}</code> with a 4xx status.
      Every change made here goes through the same code as the TCP protocol and is broadcast to TCP clients.</p>`;

  let group = null;
  ENDPOINTS.forEach((e, n) => {
    if (e.group !== group) { group = e.group; html += `<h3 id="rest-${slug(group)}" style="margin-top:26px">${group}</h3>`; }
    html += renderEndpoint(e, n);
  });
  $('#content').innerHTML = html;
}

function currentBlock(name) {
  // render a short preview of the current state of the block
  const map = {
    'INPUT LABELS': STATE.labels.inputs, 'OUTPUT LABELS': STATE.labels.outputs, 'MONITORING OUTPUT LABELS': STATE.labels.monitoring,
    'SERIAL PORT LABELS': STATE.labels.serial, 'FRAME LABELS': STATE.labels.frames,
    'VIDEO OUTPUT ROUTING': STATE.routing.video, 'MONITORING OUTPUT ROUTING': STATE.routing.monitoring, 'SERIAL PORT ROUTING': STATE.routing.serial,
    'PROCESSING UNIT ROUTING': STATE.routing.processing, 'FRAME BUFFER ROUTING': STATE.routing.frame,
    'VIDEO OUTPUT LOCKS': STATE.locks.video, 'MONITORING OUTPUT LOCKS': STATE.locks.monitoring, 'SERIAL PORT LOCKS': STATE.locks.serial,
    'PROCESSING UNIT LOCKS': STATE.locks.processing, 'FRAME BUFFER LOCKS': STATE.locks.frame,
    'SERIAL PORT DIRECTIONS': STATE.serialDirections, 'VIDEO INPUT STATUS': STATE.status.inputs, 'VIDEO OUTPUT STATUS': STATE.status.outputs, 'SERIAL PORT STATUS': STATE.status.serial,
  };
  const c = STATE.config;
  if (name === 'PROTOCOL PREAMBLE') return `PROTOCOL PREAMBLE:\nVersion: ${c.protocolVersion}\n`;
  if (name === 'VIDEOHUB DEVICE') return `VIDEOHUB DEVICE:\nDevice present: ${c.devicePresent}\nModel name: ${c.modelName}\nFriendly name: ${c.friendlyName}\nUnique ID: ${c.uniqueId}\nVideo inputs: ${c.inputs}\nVideo processing units: ${c.processing}\nVideo outputs: ${c.outputs}\nVideo monitoring outputs: ${c.monitoring}\nSerial ports: ${c.serial}\n`;
  if (name === 'CONFIGURATION') return `CONFIGURATION:\nTake Mode: ${c.takeMode}\n`;
  if (name === 'ALARM STATUS') return `ALARM STATUS:\n${STATE.alarms.map(a => `${a.name}: ${a.status}`).join('\n')}\n`;
  const arr = map[name] || [];
  const isLock = name.includes('LOCKS');
  const lines = arr.slice(0, 4).map((v, i) => `${i} ${isLock ? (v ? 'L' : 'U') : v}`);
  if (arr.length > 4) lines.push(`… (${arr.length} lines)`);
  return `${name}:\n${lines.join('\n')}\n`;
}

function defaultPath(e) {
  let p = e.path;
  if (e.types) p = p.replace('{type}', e.types[0]);
  if (e.idParam) p = p.replace('{id}', e.idParam);
  return p;
}

function renderEndpoint(e, n) {
  const hasBody = e.method !== 'GET' && e.method !== 'DELETE';
  const bodyText = e.body === undefined ? '' : typeof e.body === 'string' ? e.body : JSON.stringify(e.body, null, 2);
  return `
  <details class="ep" id="ep-${n}">
    <summary><span class="m ${e.method}">${e.method}</span><span class="title">${esc(e.path)}</span><span class="desc">${e.desc.replace(/<[^>]+>/g, '').split('. ')[0]}</span></summary>
    <div class="body">
      <p class="desc">${e.desc}</p>
      ${e.types ? `<p class="small muted">{type}: ${e.types.map(t => `<code>${t}</code>`).join(' ')}</p>` : ''}
      ${e.params ? `<table class="params"><tr><th>Field</th><th>Description</th></tr>${e.params.map(p => `<tr><td>${esc(p[0])}</td><td>${esc(p[1])}</td></tr>`).join('')}</table>` : ''}
      <div class="try" data-ep="${n}">
        <div class="url">
          <span class="m ${e.method}">${e.method}</span>
          ${e.types ? `<select data-role="type">${e.types.map(t => `<option>${t}</option>`).join('')}</select>` : ''}
          <input type="text" data-role="path" value="${esc(defaultPath(e))}" spellcheck="false">
          <button class="btn primary sm" data-role="send">${e.sse ? 'Listen' : 'Send'}</button>
        </div>
        ${e.method !== 'GET' || e.header ? `<div class="row small"><span class="muted">X-Client-Name</span><input type="text" data-role="client" placeholder="(front panel)" value="${esc(e.header || '')}" style="width:200px"></div>` : ''}
        ${hasBody ? `<textarea data-role="body" rows="${Math.min(10, bodyText.split('\n').length + 1)}" spellcheck="false" placeholder="${e.bodyType === 'text' ? 'protocol text' : 'JSON body'}">${esc(bodyText)}</textarea>` : ''}
        ${e.examples ? `<div class="ex-btns">${e.examples.map((x, i) => `<button class="btn sm" data-role="ex" data-i="${i}">${esc(x[0])}</button>`).join('')}</div>` : ''}
        <details><summary class="small muted" style="cursor:pointer">curl</summary><pre class="code" data-role="curl"></pre></details>
        <div class="resp hidden" data-role="resp"><div class="meta"></div><pre class="code"></pre></div>
      </div>
    </div>
  </details>`;
}

function curlFor(box) {
  const e = ENDPOINTS[+box.dataset.ep];
  const path = $('[data-role=path]', box).value;
  const body = $('[data-role=body]', box);
  const client = $('[data-role=client]', box);
  let cmd = `curl${e.sse ? ' -N' : ''} -X ${e.method} "${location.origin}${path}"`;
  if (client && client.value.trim()) cmd += ` -H "X-Client-Name: ${client.value.trim()}"`;
  if (body && body.value.trim()) {
    const isText = e.bodyType === 'text';
    cmd += ` -H "Content-Type: ${isText ? 'text/plain' : 'application/json'}"`;
    cmd += ` --data-binary '${body.value.replace(/'/g, "'\\''")}'`;
  }
  return cmd;
}

const sseStreams = new Map();

async function sendEndpoint(box) {
  const e = ENDPOINTS[+box.dataset.ep];
  const path = $('[data-role=path]', box).value.trim();
  const bodyEl = $('[data-role=body]', box);
  const client = $('[data-role=client]', box);
  const resp = $('[data-role=resp]', box);
  const meta = $('.meta', resp), pre = $('pre', resp);
  resp.classList.remove('hidden');

  if (e.sse) {
    const btn = $('[data-role=send]', box);
    if (sseStreams.has(box)) { sseStreams.get(box).close(); sseStreams.delete(box); btn.textContent = 'Listen'; meta.innerHTML = 'stopped'; return; }
    const es = new EventSource(path);
    sseStreams.set(box, es);
    btn.textContent = 'Stop';
    pre.textContent = '';
    meta.innerHTML = '<span class="s2">listening… make a change in the control panel or the console</span>';
    const add = (type, data) => { pre.textContent += `event: ${type}\ndata: ${data}\n\n`; if (pre.textContent.length > 60000) pre.textContent = pre.textContent.slice(-40000); pre.scrollTop = pre.scrollHeight; };
    ['hello', 'change', 'reconfigure', 'clients', 'log'].forEach(t => es.addEventListener(t, ev => add(t, ev.data)));
    return;
  }

  const opt = { method: e.method, headers: {} };
  if (client && client.value.trim()) opt.headers['X-Client-Name'] = client.value.trim();
  if (bodyEl && bodyEl.value.trim()) {
    opt.headers['Content-Type'] = e.bodyType === 'text' ? 'text/plain' : 'application/json';
    opt.body = bodyEl.value;
  }
  const t0 = performance.now();
  try {
    const r = await fetch(path, opt);
    const txt = await r.text();
    const ms = Math.round(performance.now() - t0);
    meta.innerHTML = `<span class="s${String(r.status)[0]}">${r.status} ${esc(r.statusText)}</span><span>${ms} ms</span><span>${esc(r.headers.get('content-type') || '')}</span>`;
    let shown = txt;
    try {
      const j = JSON.parse(txt);
      shown = JSON.stringify(j, null, 2);
      if (j && typeof j.output === 'string') shown += `\n\n── output as text ──\n${j.output}`;
    } catch { /* plain text */ }
    pre.textContent = shown.length > 200000 ? shown.slice(0, 200000) + '\n… (truncated)' : shown;
    if (r.ok && e.method !== 'GET') reloadState();
  } catch (err) {
    meta.innerHTML = `<span class="s5">Request failed</span>`;
    pre.textContent = String(err);
  }
}

function setupContent() {
  const content = $('#content');
  content.addEventListener('click', ev => {
    const tcp = ev.target.closest('[data-tcp]');
    if (tcp) {
      const b = BLOCKS.find(x => x.name === tcp.dataset.tcp);
      const text = b.examples()[+tcp.dataset.i][1];
      consoleSend(text);
      return;
    }
    const box = ev.target.closest('.try');
    if (!box) return;
    const role = ev.target.dataset.role;
    if (role === 'send') sendEndpoint(box);
    if (role === 'ex') {
      const e = ENDPOINTS[+box.dataset.ep];
      const v = e.examples[+ev.target.dataset.i][1];
      const ta = $('[data-role=body]', box);
      ta.value = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
      ta.rows = Math.min(12, ta.value.split('\n').length + 1);
      $('[data-role=curl]', box).textContent = curlFor(box);
    }
  });
  content.addEventListener('change', ev => {
    const box = ev.target.closest('.try');
    if (!box) return;
    if (ev.target.dataset.role === 'type') {
      const e = ENDPOINTS[+box.dataset.ep];
      $('[data-role=path]', box).value = e.path.replace('{type}', ev.target.value).replace('{id}', e.idParam || '');
    }
    $('[data-role=curl]', box).textContent = curlFor(box);
  });
  content.addEventListener('input', ev => { const box = ev.target.closest('.try'); if (box) $('[data-role=curl]', box).textContent = curlFor(box); });
  content.addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && ev.target.dataset.role === 'path') sendEndpoint(ev.target.closest('.try'));
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && ev.target.dataset.role === 'body') sendEndpoint(ev.target.closest('.try'));
  });
  $$('.try').forEach(box => ($('[data-role=curl]', box).textContent = curlFor(box)));
}

/* ================================================================== console */

const CON = { id: null, timer: null, busy: false };

function conWrite(html) {
  const out = $('#cOut');
  const atBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 60;
  out.insertAdjacentHTML('beforeend', html);
  if (out.childNodes.length > 1500) for (let i = 0; i < 300; i++) out.firstChild && out.firstChild.remove();
  if (atBottom) out.scrollTop = out.scrollHeight;
}

function fmtRx(text) {
  return text.split(/(\n\n)/).map(part => {
    if (part === '\n\n') return '\n\n';
    if (part === 'ACK') return '<span class="ack">ACK</span>';
    if (part === 'NAK') return '<span class="nak">NAK</span>';
    const lines = part.split('\n');
    return lines.map((l, i) => (i === 0 && /:$/.test(l) && l === l.toUpperCase() ? `<span class="hdr">${esc(l)}</span>` : esc(l))).join('\n');
  }).join('');
}

function conShow(res, isPrelude) {
  if (res.output) {
    if (isPrelude && !$('#cPrelude').checked) {
      const blocks = res.output.split('\n\n').filter(Boolean).map(b => b.split('\n')[0]);
      conWrite(`<span class="sys">◂ prelude received: ${res.output.length} bytes, ${blocks.length} blocks (${esc(blocks.join(' '))}) – tick "show prelude" to display it\n\n</span>`);
    } else {
      conWrite(`<span>${fmtRx(res.output)}</span>`);
    }
  }
  for (const n of res.notes || []) conWrite(`<span class="cnote">  // ${esc(n)}\n</span>`);
  if (res.closed) { conWrite('<span class="nak">◂ session closed by the emulator (device reconfigured?)\n</span>'); conReset(); reloadState(); }
}

function conReset() {
  CON.id = null;
  clearInterval(CON.timer);
  $('#cDot').classList.remove('on');
  $('#cId').textContent = 'not connected';
  $('#cConnect').textContent = 'Connect';
}

async function conConnect() {
  if (CON.id) return;
  const r = await fetch('/api/protocol/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":"api docs"}' });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  CON.id = j.id;
  $('#cDot').classList.add('on');
  $('#cId').textContent = j.id;
  $('#cConnect').textContent = 'Disconnect';
  conWrite(`<span class="sys">◂ connected as ${esc(j.id)}\n</span>`);
  conShow(j, true);
  CON.timer = setInterval(conPoll, 800);
}

async function conDisconnect() {
  if (!CON.id) return;
  const id = CON.id;
  conReset();
  await fetch(`/api/protocol/sessions/${id}`, { method: 'DELETE' });
  conWrite('<span class="sys">◂ disconnected (locks released)\n\n</span>');
}

async function conPoll() {
  if (!CON.id || CON.busy) return;
  CON.busy = true;
  try {
    const r = await fetch(`/api/protocol/sessions/${CON.id}`);
    const j = await r.json();
    if (!r.ok) { conWrite(`<span class="nak">◂ ${esc(j.error)}\n</span>`); conReset(); return; }
    if (j.output || (j.notes && j.notes.length)) conWrite('<span class="sys">◂ broadcast\n</span>');
    conShow(j, false);
  } catch { /* server down */ } finally { CON.busy = false; }
}

async function consoleSend(text) {
  try {
    if (!CON.id) await conConnect();
    let data = text != null ? text : $('#cIn').value;
    if (text != null) $('#cIn').value = text.replace(/\n+$/, '\n');
    if (!data.trim()) return;
    const term = $('#cTerm').checked;
    if (term) data = data.replace(/\r\n/g, '\n').replace(/\n*$/, '\n\n');
    CON.busy = true;
    conWrite(`<span class="tx">${esc(data.replace(/\n+$/, '').split('\n').map(l => '▸ ' + l).join('\n'))}\n▸\n</span>`);
    const r = await fetch(`/api/protocol/sessions/${CON.id}/send${term ? '' : '?raw=1'}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: data });
    const j = await r.json();
    if (!r.ok) { conWrite(`<span class="nak">◂ ${esc(j.error)}\n</span>`); if (r.status === 404 || r.status === 410) conReset(); return; }
    conShow(j, false);
    reloadState();
  } catch (e) {
    toast(e.message, true);
  } finally { CON.busy = false; }
}

function setupConsole() {
  $('#cConnect').onclick = () => (CON.id ? conDisconnect() : conConnect().catch(e => toast(e.message, true)));
  $('#cClear').onclick = () => ($('#cOut').innerHTML = '');
  $('#cSend').onclick = () => consoleSend();
  $('#cIn').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); consoleSend(); } });
  window.addEventListener('beforeunload', () => { if (CON.id) fetch(`/api/protocol/sessions/${CON.id}`, { method: 'DELETE', keepalive: true }); });
}

/* ================================================================== boot */

let reloadTimer;
function reloadState() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(async () => {
    try {
      const s = await (await fetch('/api/state')).json();
      const structural = JSON.stringify(s.enabled) !== JSON.stringify(STATE.enabled) || s.config.inputs !== STATE.config.inputs || s.config.outputs !== STATE.config.outputs;
      STATE = s;
      $('#brandSub').textContent = `${s.config.modelName} · ${s.config.inputs}×${s.config.outputs}`;
      if (structural) {
        const open = $$('details.ep[open]').map(d => d.id);
        renderNav(); renderContent(); setupTryCurl();
        open.forEach(id => { const d = document.getElementById(id); if (d) d.open = true; });
      }
    } catch { /* ignore */ }
  }, 250);
}
function setupTryCurl() { $$('.try').forEach(box => ($('[data-role=curl]', box).textContent = curlFor(box))); }

async function boot() {
  try {
    [INFO, STATE] = await Promise.all([fetch('/api/info').then(r => r.json()), fetch('/api/state').then(r => r.json())]);
  } catch (e) {
    $('#content').innerHTML = `<p class="note">Cannot reach the emulator: ${esc(e.message)}</p>`;
    return;
  }
  $('#apiPill').innerHTML = `TCP <b>:${INFO.apiPort}</b>`;
  $('#brandSub').textContent = `${STATE.config.modelName} · ${STATE.config.inputs}×${STATE.config.outputs}`;
  $('#cOut .sys').textContent = $('#cOut .sys').textContent.replace('port —', `port ${INFO.apiPort}`);
  renderNav();
  renderContent();
  setupContent();
  setupConsole();
  $('#nav').addEventListener('click', e => {
    const a = e.target.closest('a[href^="#"]');
    const el = a && document.querySelector(a.getAttribute('href'));
    if (el && el.tagName === 'DETAILS') el.open = true;
  });
  const es = new EventSource('/api/events');
  es.addEventListener('reconfigure', reloadState);
  if (location.hash) { const el = document.querySelector(location.hash); if (el) { if (el.tagName === 'DETAILS') el.open = true; el.scrollIntoView(); } }
}

boot();
