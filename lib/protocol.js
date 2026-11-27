'use strict';

/**
 * Blackmagic Videohub Ethernet Protocol server (plain TCP, default port 9990).
 *
 *  - On connect the client receives the full prelude, ending with "END PRELUDE:".
 *  - A client sends a block: a header line ending in ":", body lines, then a blank line.
 *  - Header + empty body  = query  -> "ACK" then the full block (to that client only).
 *  - Header + body lines  = change -> "ACK" (or "NAK" if invalid), then the changed
 *    entries are broadcast to every connected client, including the sender.
 *  - "PING:" -> "ACK".
 *
 * Besides real TCP sockets, "virtual" clients (the web protocol console) can be
 * attached with addClient(); they go through exactly the same code path.
 */

const net = require('net');
const EventEmitter = require('events');

class ProtocolServer extends EventEmitter {
  constructor(hub, { logSize = 1500 } = {}) {
    super();
    this.setMaxListeners(0);
    this.hub = hub;
    this.clients = new Map();
    this.nextId = 1;
    this.seq = 0;
    this.log = [];
    this.logSize = logSize;
    this.server = null;
    this.port = null;
    hub.on('change', e => this._broadcast(e));
    hub.on('reconfigure', () => this.dropAll('device reconfigured'));
  }

  listen(port, host) {
    return new Promise((resolve, reject) => {
      const srv = net.createServer(socket => this._onSocket(socket));
      srv.once('error', reject);
      srv.listen(port, host, () => {
        srv.removeListener('error', reject);
        srv.on('error', e => console.error(`[api] ${e.message}`));
        this.server = srv;
        this.port = port;
        resolve();
      });
    });
  }

  close() {
    this.dropAll('server shutting down');
    if (this.server) this.server.close();
  }

  _onSocket(socket) {
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 10000);
    const remote = `${String(socket.remoteAddress || '?').replace(/^::ffff:/, '')}:${socket.remotePort}`;
    const client = this.addClient({
      kind: 'tcp',
      remote,
      write: text => { if (!socket.destroyed) socket.write(text); },
      close: () => socket.destroy(),
    });
    socket.on('data', d => this.handleInput(client, d.toString('utf8')));
    socket.on('close', () => this.removeClient(client.id));
    socket.on('error', () => {});
  }

  /** Attach a client (TCP or virtual). Sends it the prelude immediately. */
  addClient({ kind, remote, write, close, name }) {
    const id = `${kind}-${this.nextId++}`;
    const client = {
      id, kind, remote, name: name || '', connectedAt: Date.now(),
      bytesIn: 0, bytesOut: 0, commands: 0, buffer: '', ready: false,
      write, close, onNote: null,
    };
    this.clients.set(id, client);
    this._log(client, 'event', `connected (${remote})`);
    this.send(client, this.hub.prelude(id));
    client.ready = true;
    this._emitClients();
    return client;
  }

  removeClient(id, reason) {
    const c = this.clients.get(id);
    if (!c) return;
    this.clients.delete(id);
    this._log(c, 'event', `disconnected${reason ? ` (${reason})` : ''}`);
    this.hub.releaseLocks(id);
    this._emitClients();
  }

  kick(id) {
    const c = this.clients.get(id);
    if (!c) return false;
    this.removeClient(id, 'kicked from web interface');
    c.close();
    return true;
  }

  dropAll(reason) {
    for (const c of [...this.clients.values()]) {
      this.removeClient(c.id, reason);
      c.close();
    }
  }

  send(client, text) {
    client.bytesOut += Buffer.byteLength(text);
    client.write(text);
    this._log(client, 'out', text);
  }

  /** Feed raw bytes received from a client. Handles partial and multiple blocks. */
  handleInput(client, text) {
    client.bytesIn += Buffer.byteLength(text);
    client.buffer = (client.buffer + text).replace(/\r\n/g, '\n');
    if (client.buffer.length > 4 * 1024 * 1024) {
      client.buffer = '';
      this._nak(client, 'input buffer overflow (no blank line received)');
      return;
    }
    for (;;) {
      client.buffer = client.buffer.replace(/^\n+/, '');
      const idx = client.buffer.indexOf('\n\n');
      if (idx < 0) break;
      const block = client.buffer.slice(0, idx);
      client.buffer = client.buffer.slice(idx + 2);
      this._log(client, 'in', block + '\n\n');
      this._process(client, block);
      if (!this.clients.has(client.id)) break;
    }
  }

  _process(client, block) {
    client.commands++;
    const lines = block.split('\n').map(l => l.replace(/\r/g, ''));
    const header = lines.shift().trim();
    const body = lines.filter(l => l.trim() !== '');
    if (!header.endsWith(':')) return this._nak(client, `expected a block header ending with ":" but got "${header}"`);
    const name = header.slice(0, -1).trim().toUpperCase();

    if (name === 'PING') return this._ack(client);

    if (body.length === 0) {
      if (name === 'END PRELUDE' || !this.hub.isEnabled(name)) {
        return this._nak(client, `unknown or unavailable block "${name}"`);
      }
      this._ack(client);
      this.send(client, this.hub.render(name, client.id));
      return;
    }

    const v = this.hub.validate(name, body);
    if (v.error) return this._nak(client, v.error);
    this._ack(client);
    const r = this.hub.apply(name, v.entries, client.id);
    if (r.skipped.length) this._note(client, `${name}: entries ${r.skipped.join(', ')} not changed (locked by another client)`);
  }

  _ack(client) { this.send(client, 'ACK\n\n'); }

  _nak(client, reason) {
    this.send(client, 'NAK\n\n');
    this._note(client, `NAK: ${reason}`);
  }

  /** Explanations that are not part of the wire protocol (shown in log / web console only). */
  _note(client, text) {
    this._log(client, 'event', text);
    if (client.onNote) client.onNote(text);
  }

  _broadcast(e) {
    if (!this.hub.isEnabled(e.section)) return;
    const perViewer = this.hub.section(e.section).kind === 'lock';
    let shared = null;
    for (const c of this.clients.values()) {
      if (!c.ready) continue;
      if (perViewer) this.send(c, this.hub.render(e.section, c.id, e.indices));
      else this.send(c, shared || (shared = this.hub.render(e.section, c.id, e.indices)));
    }
  }

  _log(client, dir, text) {
    const entry = { seq: ++this.seq, t: Date.now(), client: client.id, remote: client.remote, dir, text };
    this.log.push(entry);
    if (this.log.length > this.logSize) this.log.splice(0, this.log.length - this.logSize);
    this.emit('log', entry);
  }

  clearLog() { this.log = []; }

  listClients() {
    return [...this.clients.values()].map(c => ({
      id: c.id, kind: c.kind, remote: c.remote, name: c.name, connectedAt: c.connectedAt,
      bytesIn: c.bytesIn, bytesOut: c.bytesOut, commands: c.commands, locks: this.hub.countLocks(c.id),
    }));
  }

  _emitClients() { this.emit('clients', this.listClients()); }
}

module.exports = { ProtocolServer };
