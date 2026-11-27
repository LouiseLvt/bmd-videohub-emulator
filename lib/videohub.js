'use strict';

/**
 * Videohub device model.
 *
 * Holds every piece of state the Blackmagic Videohub Ethernet Protocol exposes,
 * renders protocol blocks, validates incoming blocks and applies them.
 * Both the TCP protocol server and the REST API go through validate()/apply(),
 * so behaviour is identical whichever way the emulator is driven.
 */

const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PRESETS, DEFAULT_PRESET } = require('./models');

const VIDEO_INTERFACES = ['BNC', 'Optical', 'Thunderbolt', 'None'];
const SERIAL_INTERFACES = ['RS422', 'None'];
const SERIAL_DIRECTIONS = ['control', 'slave', 'auto'];
const DEVICE_PRESENT = ['true', 'false', 'needs_update'];
const MAX_PORTS = 1024;
const PANEL = 'panel'; // actor id for the emulated front panel / web UI

/** Every protocol block, in the order a real unit sends them in its prelude. */
const SECTIONS = [
  { name: 'PROTOCOL PREAMBLE', kind: 'preamble' },
  { name: 'VIDEOHUB DEVICE', kind: 'device' },
  { name: 'INPUT LABELS', kind: 'label', key: 'inputLabels', count: c => c.inputs, def: i => `Input ${i + 1}` },
  { name: 'OUTPUT LABELS', kind: 'label', key: 'outputLabels', count: c => c.outputs, def: i => `Output ${i + 1}` },
  { name: 'MONITORING OUTPUT LABELS', kind: 'label', key: 'monitorLabels', count: c => c.monitoring, def: i => `Monitor ${i + 1}` },
  { name: 'SERIAL PORT LABELS', kind: 'label', key: 'serialLabels', count: c => c.serial, def: i => `Serial ${i + 1}` },
  { name: 'FRAME LABELS', kind: 'label', key: 'frameLabels', count: c => c.frames, def: i => `Frame ${i + 1}` },
  { name: 'VIDEO OUTPUT LOCKS', kind: 'lock', key: 'outputLocks', count: c => c.outputs },
  { name: 'MONITORING OUTPUT LOCKS', kind: 'lock', key: 'monitorLocks', count: c => c.monitoring },
  { name: 'SERIAL PORT LOCKS', kind: 'lock', key: 'serialLocks', count: c => c.serial },
  { name: 'PROCESSING UNIT LOCKS', kind: 'lock', key: 'processingLocks', count: c => c.processing },
  { name: 'FRAME BUFFER LOCKS', kind: 'lock', key: 'frameLocks', count: c => c.frames },
  { name: 'VIDEO OUTPUT ROUTING', kind: 'route', key: 'outputRouting', count: c => c.outputs, src: c => c.inputs, lock: 'outputLocks' },
  { name: 'MONITORING OUTPUT ROUTING', kind: 'route', key: 'monitorRouting', count: c => c.monitoring, src: c => c.inputs, lock: 'monitorLocks' },
  { name: 'SERIAL PORT ROUTING', kind: 'route', key: 'serialRouting', count: c => c.serial, src: c => c.serial, lock: 'serialLocks' },
  { name: 'PROCESSING UNIT ROUTING', kind: 'route', key: 'processingRouting', count: c => c.processing, src: c => c.inputs, lock: 'processingLocks' },
  { name: 'FRAME BUFFER ROUTING', kind: 'route', key: 'frameRouting', count: c => c.frames, src: c => c.inputs, lock: 'frameLocks' },
  { name: 'SERIAL PORT DIRECTIONS', kind: 'enum', key: 'serialDirections', count: c => c.serial, values: SERIAL_DIRECTIONS, def: () => 'auto' },
  { name: 'VIDEO INPUT STATUS', kind: 'status', key: 'inputStatus', count: c => c.inputs, values: VIDEO_INTERFACES, def: () => 'BNC', enabled: c => c.statusBlocks },
  { name: 'VIDEO OUTPUT STATUS', kind: 'status', key: 'outputStatus', count: c => c.outputs, values: VIDEO_INTERFACES, def: () => 'BNC', enabled: c => c.statusBlocks },
  { name: 'SERIAL PORT STATUS', kind: 'status', key: 'serialStatus', count: c => c.serial, values: SERIAL_INTERFACES, def: () => 'RS422', enabled: c => c.statusBlocks && c.serial > 0 },
  { name: 'ALARM STATUS', kind: 'alarm', enabled: c => c.alarms },
  { name: 'CONFIGURATION', kind: 'config' },
];
const SECTION_MAP = Object.fromEntries(SECTIONS.map(s => [s.name, s]));

/** REST "type" names → protocol blocks. */
const TYPES = {
  routing: { video: 'VIDEO OUTPUT ROUTING', monitoring: 'MONITORING OUTPUT ROUTING', serial: 'SERIAL PORT ROUTING', processing: 'PROCESSING UNIT ROUTING', frame: 'FRAME BUFFER ROUTING' },
  locks: { video: 'VIDEO OUTPUT LOCKS', monitoring: 'MONITORING OUTPUT LOCKS', serial: 'SERIAL PORT LOCKS', processing: 'PROCESSING UNIT LOCKS', frame: 'FRAME BUFFER LOCKS' },
  labels: { inputs: 'INPUT LABELS', outputs: 'OUTPUT LABELS', monitoring: 'MONITORING OUTPUT LABELS', serial: 'SERIAL PORT LABELS', frames: 'FRAME LABELS' },
  status: { inputs: 'VIDEO INPUT STATUS', outputs: 'VIDEO OUTPUT STATUS', serial: 'SERIAL PORT STATUS' },
};

/** Config keys that change what the device *is*: connected clients get dropped so they re-read the prelude. */
const STRUCTURAL_KEYS = ['modelName', 'uniqueId', 'protocolVersion', 'devicePresent', 'inputs', 'outputs', 'monitoring', 'serial', 'processing', 'frames', 'statusBlocks', 'alarms'];

const randomId = () => crypto.randomBytes(6).toString('hex').toUpperCase();
const cleanText = (v, max = 128) => String(v == null ? '' : v).replace(/[\r\n]/g, ' ').slice(0, max);
const clampInt = (v, min, max, fallback) => {
  const n = typeof v === 'string' ? parseInt(v, 10) : v;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};
const toBool = (v, fallback) => (v === undefined ? fallback : v === true || v === 'true' || v === 1 || v === '1');

function defaultConfig() {
  const p = PRESETS.find(x => x.id === DEFAULT_PRESET);
  return {
    preset: p.id,
    modelName: p.modelName,
    friendlyName: p.modelName.replace(/^Blackmagic /, ''),
    uniqueId: randomId(),
    protocolVersion: '2.8',
    devicePresent: 'true',
    inputs: p.inputs,
    outputs: p.outputs,
    monitoring: 0,
    serial: 0,
    processing: 0,
    frames: 0,
    takeMode: false,
    statusBlocks: true,
    alarms: false,
  };
}

function sanitizeConfig(c, prev) {
  const d = prev || defaultConfig();
  return {
    preset: cleanText(c.preset || d.preset, 40),
    modelName: cleanText(c.modelName, 96).trim() || d.modelName,
    friendlyName: cleanText(c.friendlyName, 96).trim(),
    uniqueId: /^[0-9A-Fa-f]{12}$/.test(String(c.uniqueId || '')) ? String(c.uniqueId).toUpperCase() : (d.uniqueId || randomId()),
    protocolVersion: /^\d+\.\d+$/.test(String(c.protocolVersion || '')) ? String(c.protocolVersion) : '2.8',
    devicePresent: DEVICE_PRESENT.includes(String(c.devicePresent)) ? String(c.devicePresent) : 'true',
    inputs: clampInt(c.inputs, 1, MAX_PORTS, d.inputs),
    outputs: clampInt(c.outputs, 1, MAX_PORTS, d.outputs),
    monitoring: clampInt(c.monitoring, 0, MAX_PORTS, 0),
    serial: clampInt(c.serial, 0, MAX_PORTS, 0),
    processing: clampInt(c.processing, 0, MAX_PORTS, 0),
    frames: clampInt(c.frames, 0, MAX_PORTS, 0),
    takeMode: toBool(c.takeMode, d.takeMode),
    statusBlocks: toBool(c.statusBlocks, true),
    alarms: toBool(c.alarms, false),
  };
}

const defaultAlarms = () => [
  { name: 'Power supply 1', status: 'ok' },
  { name: 'Power supply 2', status: 'ok' },
  { name: 'Fan 1', status: 'ok' },
  { name: 'Fan 2', status: 'ok' },
  { name: 'Temperature', status: 'ok' },
];

class Videohub extends EventEmitter {
  constructor({ statePath = null, persist = true } = {}) {
    super();
    this.setMaxListeners(0);
    this.statePath = statePath;
    this.persist = !!(persist && statePath);
    this.config = defaultConfig();
    this.data = {};
    this.alarmList = defaultAlarms();
    this._saveTimer = null;
    this._load();
    this._normalize();
  }

  /* ------------------------------------------------------------ persistence */

  _load() {
    if (!this.persist) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      if (raw.config) this.config = sanitizeConfig({ ...this.config, ...raw.config }, this.config);
      if (raw.data && typeof raw.data === 'object') this.data = raw.data;
      if (Array.isArray(raw.alarms)) this.alarmList = raw.alarms.filter(a => a && a.name).map(a => ({ name: cleanText(a.name, 64), status: cleanText(a.status, 64) }));
      // Locks held by network clients cannot survive a restart; front panel locks can.
      for (const s of SECTIONS) {
        if (s.kind === 'lock' && Array.isArray(this.data[s.key])) {
          this.data[s.key] = this.data[s.key].map(o => (o === PANEL ? PANEL : null));
        }
      }
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn(`[state] Could not read ${this.statePath}: ${e.message} (starting fresh)`);
    }
  }

  _scheduleSave() {
    if (!this.persist) return;
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow(), 400);
  }

  saveNow() {
    if (!this.persist) return;
    clearTimeout(this._saveTimer);
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const tmp = this.statePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ config: this.config, data: this.data, alarms: this.alarmList }, null, 1));
      fs.renameSync(tmp, this.statePath);
    } catch (e) {
      console.warn(`[state] Could not save state: ${e.message}`);
    }
  }

  /* ------------------------------------------------------------ helpers */

  _validStored(s, v) {
    switch (s.kind) {
      case 'label': return typeof v === 'string';
      case 'route': return Number.isInteger(v) && v >= 0 && v < s.src(this.config);
      case 'lock': return v === null || typeof v === 'string';
      case 'enum':
      case 'status': return s.values.includes(v);
      default: return false;
    }
  }

  _default(s, i) {
    switch (s.kind) {
      case 'label': return s.def(i);
      case 'route': { const n = s.src(this.config); return n > 0 ? i % n : 0; }
      case 'lock': return null;
      default: return s.def(i);
    }
  }

  /** Resize every array to the current config, keeping whatever still fits. */
  _normalize() {
    for (const s of SECTIONS) {
      if (!s.key) continue;
      const n = s.count(this.config);
      const old = Array.isArray(this.data[s.key]) ? this.data[s.key] : [];
      const out = new Array(n);
      for (let i = 0; i < n; i++) out[i] = this._validStored(s, old[i]) ? old[i] : this._default(s, i);
      this.data[s.key] = out;
    }
  }

  section(name) { return SECTION_MAP[name] || null; }

  isEnabled(name) {
    const s = SECTION_MAP[name];
    if (!s) return false;
    if (s.enabled) return !!s.enabled(this.config);
    if (s.count) return s.count(this.config) > 0;
    return true;
  }

  enabledSections() { return SECTIONS.filter(s => this.isEnabled(s.name)).map(s => s.name); }

  /* ------------------------------------------------------------ rendering */

  /**
   * Render one protocol block. `viewer` is the client id the block is for
   * (locks render as O for the viewer's own locks, L for somebody else's).
   * `indices` limits the body to the given entries (used for change updates).
   */
  render(name, viewer = null, indices = null) {
    const s = SECTION_MAP[name];
    const c = this.config;
    const lines = [];
    switch (s.kind) {
      case 'preamble':
        lines.push(`Version: ${c.protocolVersion}`);
        break;
      case 'device':
        lines.push(`Device present: ${c.devicePresent}`);
        if (c.devicePresent === 'true') {
          lines.push(
            `Model name: ${c.modelName}`,
            `Friendly name: ${c.friendlyName}`,
            `Unique ID: ${c.uniqueId}`,
            `Video inputs: ${c.inputs}`,
            `Video processing units: ${c.processing}`,
            `Video outputs: ${c.outputs}`,
            `Video monitoring outputs: ${c.monitoring}`,
            `Serial ports: ${c.serial}`,
          );
        }
        break;
      case 'config':
        lines.push(`Take Mode: ${c.takeMode ? 'true' : 'false'}`);
        break;
      case 'alarm':
        for (const a of this.alarmList) lines.push(`${a.name}: ${a.status}`);
        break;
      default: {
        const arr = this.data[s.key];
        const idx = indices ? [...new Set(indices)].sort((a, b) => a - b) : arr.map((_, i) => i);
        for (const i of idx) {
          if (i < 0 || i >= arr.length) continue;
          let v = arr[i];
          if (s.kind === 'lock') v = v === null ? 'U' : v === viewer ? 'O' : 'L';
          lines.push(`${i} ${v}`);
        }
      }
    }
    return `${name}:\n${lines.map(l => l + '\n').join('')}\n`;
  }

  /** Full status dump sent to every client right after it connects. */
  prelude(viewer) {
    let out = this.render('PROTOCOL PREAMBLE', viewer) + this.render('VIDEOHUB DEVICE', viewer);
    if (this.config.devicePresent === 'true') {
      for (const s of SECTIONS) {
        if (s.kind === 'preamble' || s.kind === 'device') continue;
        if (this.isEnabled(s.name)) out += this.render(s.name, viewer);
      }
    }
    return out + 'END PRELUDE:\n\n';
  }

  /* ------------------------------------------------------------ commands */

  /**
   * Validate the body lines of a block sent by a client.
   * Returns { entries } or { error }. Nothing is changed here.
   * `internal` allows writing read-only blocks (status/alarms) from the REST API.
   */
  validate(name, lines, { internal = false } = {}) {
    const s = SECTION_MAP[name];
    if (!s || !this.isEnabled(name)) return { error: `Unknown or unavailable block "${name}"` };
    if (s.kind === 'preamble') return { error: 'PROTOCOL PREAMBLE is read-only' };
    if (this.config.devicePresent !== 'true' && !internal) return { error: 'Device not present: commands are refused' };
    if ((s.kind === 'status' || s.kind === 'alarm') && !internal) return { error: `${name} is read-only` };

    const entries = [];
    const count = s.count ? s.count(this.config) : 0;
    for (const raw of lines) {
      const line = String(raw).replace(/\r/g, '');
      if (s.kind === 'config' || s.kind === 'device' || s.kind === 'alarm') {
        const m = /^([^:]+):[ \t]?(.*)$/.exec(line);
        if (!m) return { error: `Malformed line "${line}" (expected "Key: value")` };
        const key = m[1].trim();
        const val = m[2].trim();
        if (s.kind === 'config') {
          if (key.toLowerCase() !== 'take mode') return { error: `Unknown configuration setting "${key}"` };
          if (!/^(true|false)$/i.test(val)) return { error: 'Take Mode must be "true" or "false"' };
          entries.push({ key: 'takeMode', value: val.toLowerCase() === 'true' });
        } else if (s.kind === 'device') {
          if (key.toLowerCase() !== 'friendly name') return { error: `"${key}" cannot be changed (only "Friendly name" is writable)` };
          entries.push({ key: 'friendlyName', value: cleanText(val, 96) });
        } else {
          const a = this.alarmList.find(x => x.name.toLowerCase() === key.toLowerCase());
          if (!a) return { error: `Unknown alarm "${key}"` };
          entries.push({ key: a.name, value: cleanText(val, 64) });
        }
        continue;
      }

      const m = /^(\d+)(?: (.*))?$/.exec(line);
      if (!m) return { error: `Malformed line "${line}" (expected "<index> <value>")` };
      const index = parseInt(m[1], 10);
      if (index >= count) return { error: `Index ${index} out of range (valid: 0-${count - 1})` };
      let value = m[2] === undefined ? '' : m[2];

      switch (s.kind) {
        case 'label':
          value = value.slice(0, 128);
          break;
        case 'route': {
          const v = value.trim();
          const n = s.src(this.config);
          if (!/^\d+$/.test(v)) return { error: `Invalid source "${v}" on line "${line}"` };
          value = parseInt(v, 10);
          if (value >= n) return { error: `Source ${value} out of range (valid: 0-${n - 1})` };
          break;
        }
        case 'lock': {
          const v = value.trim().toUpperCase();
          if (!['O', 'U', 'F'].includes(v)) return { error: `Lock state must be O (lock), U (unlock) or F (force unlock), got "${value}"` };
          value = v;
          break;
        }
        case 'enum':
        case 'status': {
          const v = s.values.find(x => x.toLowerCase() === value.trim().toLowerCase());
          if (!v) return { error: `Value must be one of: ${s.values.join(', ')}` };
          value = v;
          break;
        }
        default:
          break;
      }
      entries.push({ index, value });
    }
    if (!entries.length) return { error: 'Block has no entries' };
    return { entries };
  }

  /**
   * Apply validated entries. Emits 'change' with the touched indices so that
   * every connected client gets the update. Routing/lock entries on items
   * locked by someone else are left unchanged and reported in `skipped`.
   */
  apply(name, entries, actor = PANEL) {
    const s = SECTION_MAP[name];
    const touched = [];
    const skipped = [];
    switch (s.kind) {
      case 'config':
      case 'device':
        for (const e of entries) this.config[e.key] = e.value;
        break;
      case 'alarm':
        for (const e of entries) {
          const a = this.alarmList.find(x => x.name === e.key);
          if (a) a.status = e.value;
        }
        break;
      case 'route': {
        const arr = this.data[s.key];
        const locks = this.data[s.lock];
        for (const e of entries) {
          const owner = locks[e.index];
          if (owner && owner !== actor) skipped.push(e.index);
          else arr[e.index] = e.value;
          touched.push(e.index);
        }
        break;
      }
      case 'lock': {
        const arr = this.data[s.key];
        for (const e of entries) {
          const owner = arr[e.index];
          if (e.value === 'O') {
            if (!owner || owner === actor) arr[e.index] = actor;
            else skipped.push(e.index);
          } else if (e.value === 'U') {
            if (owner === actor) arr[e.index] = null;
            else if (owner) skipped.push(e.index);
          } else {
            arr[e.index] = null; // F = force unlock
          }
          touched.push(e.index);
        }
        break;
      }
      default:
        for (const e of entries) {
          this.data[s.key][e.index] = e.value;
          touched.push(e.index);
        }
    }
    const indices = s.key ? touched : null;
    this.emit('change', { section: name, indices, actor, skipped });
    this._scheduleSave();
    return { indices, skipped };
  }

  /** Release every lock held by a client (called when it disconnects). */
  releaseLocks(actor) {
    for (const s of SECTIONS) {
      if (s.kind !== 'lock') continue;
      const arr = this.data[s.key];
      const idx = [];
      arr.forEach((o, i) => { if (o === actor) { arr[i] = null; idx.push(i); } });
      if (idx.length) this.emit('change', { section: s.name, indices: idx, actor, skipped: [] });
    }
    this._scheduleSave();
  }

  countLocks(actor) {
    let n = 0;
    for (const s of SECTIONS) if (s.kind === 'lock') n += this.data[s.key].filter(o => o === actor).length;
    return n;
  }

  /** Change device settings. Structural changes emit 'reconfigure' (clients get dropped, like a reboot). */
  reconfigure(patch) {
    const prev = this.config;
    const next = sanitizeConfig({ ...prev, ...patch }, prev);
    const structural = STRUCTURAL_KEYS.some(k => next[k] !== prev[k]);
    this.config = next;
    this._normalize();
    if (structural) {
      this.emit('reconfigure', { config: next });
    } else {
      if (prev.friendlyName !== next.friendlyName) this.emit('change', { section: 'VIDEOHUB DEVICE', indices: null, actor: PANEL, skipped: [] });
      if (prev.takeMode !== next.takeMode) this.emit('change', { section: 'CONFIGURATION', indices: null, actor: PANEL, skipped: [] });
    }
    this._scheduleSave();
    return { structural, config: next };
  }

  /** Reset parts of the state to factory defaults and tell all clients. */
  reset({ labels = true, routing = true, locks = true, status = true } = {}) {
    for (const s of SECTIONS) {
      if (!s.key) continue;
      const doIt = (s.kind === 'label' && labels) || (s.kind === 'route' && routing) || (s.kind === 'lock' && locks) ||
        ((s.kind === 'status' || s.kind === 'enum') && status);
      if (!doIt) continue;
      const arr = this.data[s.key];
      for (let i = 0; i < arr.length; i++) arr[i] = this._default(s, i);
      if (this.isEnabled(s.name) && arr.length) this.emit('change', { section: s.name, indices: arr.map((_, i) => i), actor: PANEL, skipped: [] });
    }
    if (status) {
      this.alarmList = defaultAlarms();
      if (this.isEnabled('ALARM STATUS')) this.emit('change', { section: 'ALARM STATUS', indices: null, actor: PANEL, skipped: [] });
    }
    this._scheduleSave();
  }

  /** JSON view of the whole device, used by the web UI and REST API. */
  snapshot() {
    const d = this.data;
    return {
      config: { ...this.config },
      enabled: this.enabledSections(),
      labels: { inputs: d.inputLabels, outputs: d.outputLabels, monitoring: d.monitorLabels, serial: d.serialLabels, frames: d.frameLabels },
      routing: { video: d.outputRouting, monitoring: d.monitorRouting, serial: d.serialRouting, processing: d.processingRouting, frame: d.frameRouting },
      locks: { video: d.outputLocks, monitoring: d.monitorLocks, serial: d.serialLocks, processing: d.processingLocks, frame: d.frameLocks },
      serialDirections: d.serialDirections,
      status: { inputs: d.inputStatus, outputs: d.outputStatus, serial: d.serialStatus },
      alarms: this.alarmList,
    };
  }
}

module.exports = {
  Videohub, SECTIONS, SECTION_MAP, TYPES, PANEL,
  VIDEO_INTERFACES, SERIAL_INTERFACES, SERIAL_DIRECTIONS, DEVICE_PRESENT, MAX_PORTS,
};
