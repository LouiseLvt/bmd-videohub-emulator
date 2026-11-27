'use strict';

/**
 * Web server: static UI, REST API, Server-Sent Events and the protocol console.
 * All indices in the REST API are 0-based, exactly like the TCP protocol.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { TYPES, PANEL } = require('./videohub');
const { PRESETS } = require('./models');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon',
};

function localAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' || a.family === 4) out.push(a.address);
  }
  return out;
}

/* ------------------------------------------------------------ console sessions */

class ConsoleSessions {
  constructor(proto) {
    this.proto = proto;
    this.map = new Map();
    setInterval(() => this.sweep(), 60 * 1000).unref();
  }
  create(name) {
    const s = { output: [], notes: [], closed: false, lastUsed: Date.now() };
    const client = this.proto.addClient({
      kind: 'console',
      remote: 'web console',
      name: name || '',
      write: t => s.output.push(t),
      close: () => { s.closed = true; },
    });
    client.onNote = n => s.notes.push(n);
    s.client = client;
    s.id = client.id;
    this.map.set(s.id, s);
    return s;
  }
  get(id) {
    const s = this.map.get(id);
    if (!s) throw new HttpError(404, `No console session "${id}" (it may have expired or been closed)`);
    s.lastUsed = Date.now();
    return s;
  }
  drain(s) {
    const out = { id: s.id, output: s.output.join(''), notes: s.notes, closed: s.closed };
    s.output = [];
    s.notes = [];
    return out;
  }
  close(id) {
    const s = this.map.get(id);
    if (!s) return false;
    this.map.delete(id);
    if (!s.closed) this.proto.removeClient(id, 'console session closed');
    s.closed = true;
    return true;
  }
  sweep() {
    const limit = Date.now() - 15 * 60 * 1000;
    for (const s of [...this.map.values()]) if (s.lastUsed < limit || s.closed) this.close(s.id);
  }
}

/* ------------------------------------------------------------ helpers */

function intArg(v, name) {
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? parseInt(v, 10) : v;
  if (!Number.isInteger(n) || n < 0) throw new HttpError(400, `"${name}" must be a non-negative integer`);
  return n;
}

function asList(body, listKey) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body[listKey])) return body[listKey];
  if (body && typeof body === 'object') return [body];
  throw new HttpError(400, 'Expected a JSON object or an array of objects');
}

function pick(obj, ...keys) {
  for (const k of keys) if (obj[k] !== undefined) return obj[k];
  return undefined;
}

function createWebServer({ hub, proto, settings, publicDir, version }) {
  const sessions = new ConsoleSessions(proto);
  const sse = new Set();

  const push = (event, data) => {
    if (!sse.size) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sse) res.write(msg);
  };
  hub.on('change', e => push('change', { section: e.section, indices: e.indices, actor: e.actor, skipped: e.skipped }));
  hub.on('reconfigure', () => push('reconfigure', { config: hub.config }));
  proto.on('clients', list => push('clients', list));
  proto.on('log', entry => push('log', entry));
  setInterval(() => { for (const res of sse) res.write(': keep-alive\n\n'); }, 20000).unref();

  /** Who is acting? The web UI is the front panel; REST callers can name themselves to own locks. */
  const actorOf = (req, query) => {
    const name = req.headers['x-client-name'] || query.get('client');
    return name ? `rest:${String(name).replace(/[^\w.\-@:]/g, '').slice(0, 40) || 'anon'}` : PANEL;
  };

  const sectionFor = (group, type) => {
    const section = TYPES[group][type];
    if (!section) throw new HttpError(404, `Unknown ${group} type "${type}". Valid: ${Object.keys(TYPES[group]).join(', ')}`);
    return section;
  };

  const requireEnabled = section => {
    if (!hub.isEnabled(section)) throw new HttpError(409, `${section} is not available on the current device configuration (enable it in Settings / PUT /api/device)`);
  };

  const applyLines = (section, lines, actor, internal = false) => {
    requireEnabled(section);
    const v = hub.validate(section, lines, { internal });
    if (v.error) throw new HttpError(400, v.error);
    return hub.apply(section, v.entries, actor);
  };

  const arrFor = section => hub.data[hub.section(section).key];

  /* ---------------------------------------------------------- routes */

  const routes = [];
  const add = (method, pattern, handler) => {
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '/?$');
    routes.push({ method, re, handler });
  };

  add('GET', '/api/info', () => ({
    name: 'Videohub Emulator',
    version,
    apiPort: settings.apiPort,
    webPort: settings.webPort,
    host: settings.host,
    addresses: localAddresses(),
    protocolVersion: hub.config.protocolVersion,
    persistState: hub.persist,
    statePath: hub.persist ? hub.statePath : null,
  }));

  add('GET', '/api/presets', () => PRESETS);

  add('GET', '/api/state', () => hub.snapshot());

  add('GET', '/api/device', () => hub.config);
  add('PUT', '/api/device', ({ body }) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object');
    const r = hub.reconfigure(body);
    return { ok: true, structural: r.structural, clientsDropped: r.structural, config: r.config };
  });

  add('GET', '/api/configuration', () => ({ takeMode: hub.config.takeMode }));
  add('PUT', '/api/configuration', ({ body, actor }) => {
    if (!body || typeof body.takeMode !== 'boolean') throw new HttpError(400, 'Body must be {"takeMode": true|false}');
    applyLines('CONFIGURATION', [`Take Mode: ${body.takeMode}`], actor);
    return { ok: true, takeMode: hub.config.takeMode };
  });

  // Routing
  add('GET', '/api/routing', () => hub.snapshot().routing);
  add('GET', '/api/routing/:type', ({ params }) => {
    const section = sectionFor('routing', params.type);
    requireEnabled(section);
    return arrFor(section).map((input, output) => ({ output, input }));
  });
  const routeHandler = ({ params, body, actor }) => {
    const section = sectionFor('routing', params.type);
    const items = asList(body, 'routes');
    const lines = items.map(it => {
      const o = intArg(pick(it, 'output', 'destination', 'index'), 'output');
      const i = intArg(pick(it, 'input', 'source'), 'input');
      return `${o} ${i}`;
    });
    const r = applyLines(section, lines, actor);
    const arr = arrFor(section);
    return {
      ok: r.skipped.length === 0,
      applied: r.indices.filter(i => !r.skipped.includes(i)),
      skipped: r.skipped,
      message: r.skipped.length ? 'Some destinations are locked by another client and were not changed' : undefined,
      routing: [...new Set(r.indices)].map(o => ({ output: o, input: arr[o] })),
    };
  };
  add('POST', '/api/routing/:type', routeHandler);
  add('PUT', '/api/routing/:type', routeHandler);

  // Labels
  add('GET', '/api/labels', () => hub.snapshot().labels);
  add('GET', '/api/labels/:type', ({ params }) => {
    const section = sectionFor('labels', params.type);
    requireEnabled(section);
    return arrFor(section).map((label, index) => ({ index, label }));
  });
  const labelHandler = ({ params, body, actor }) => {
    const section = sectionFor('labels', params.type);
    const items = asList(body, 'labels');
    const lines = items.map(it => {
      const idx = intArg(it.index, 'index');
      if (typeof it.label !== 'string') throw new HttpError(400, '"label" must be a string');
      if (/[\r\n]/.test(it.label)) throw new HttpError(400, 'Labels cannot contain line breaks');
      return `${idx} ${it.label}`;
    });
    const r = applyLines(section, lines, actor);
    const arr = arrFor(section);
    return { ok: true, labels: [...new Set(r.indices)].map(i => ({ index: i, label: arr[i] })) };
  };
  add('PUT', '/api/labels/:type', labelHandler);
  add('POST', '/api/labels/:type', labelHandler);

  // Locks
  add('GET', '/api/locks', ({ query, req }) => {
    const viewer = actorOf(req, query);
    const out = {};
    for (const [type, section] of Object.entries(TYPES.locks)) {
      out[type] = arrFor(section).map(o => (o === null ? 'U' : o === viewer ? 'O' : 'L'));
    }
    return out;
  });
  add('GET', '/api/locks/:type', ({ params, query, req }) => {
    const section = sectionFor('locks', params.type);
    requireEnabled(section);
    const viewer = actorOf(req, query);
    return arrFor(section).map((owner, index) => ({ index, state: owner === null ? 'U' : owner === viewer ? 'O' : 'L', owner }));
  });
  const lockHandler = ({ params, body, actor }) => {
    const section = sectionFor('locks', params.type);
    const map = { O: 'O', LOCK: 'O', U: 'U', UNLOCK: 'U', F: 'F', FORCE: 'F', 'FORCE-UNLOCK': 'F' };
    const items = asList(body, 'locks');
    const lines = items.map(it => {
      const idx = intArg(pick(it, 'index', 'output'), 'index');
      const st = map[String(pick(it, 'lock', 'state') || '').toUpperCase()];
      if (!st) throw new HttpError(400, '"lock" must be one of O/lock, U/unlock, F/force');
      return `${idx} ${st}`;
    });
    const r = applyLines(section, lines, actor);
    const arr = arrFor(section);
    return {
      ok: r.skipped.length === 0,
      skipped: r.skipped,
      locks: [...new Set(r.indices)].map(i => ({ index: i, state: arr[i] === null ? 'U' : arr[i] === actor ? 'O' : 'L', owner: arr[i] })),
    };
  };
  add('POST', '/api/locks/:type', lockHandler);
  add('PUT', '/api/locks/:type', lockHandler);

  // Status (simulated signal / interface state; read-only over TCP)
  add('GET', '/api/status/:type', ({ params }) => {
    const section = sectionFor('status', params.type);
    requireEnabled(section);
    return arrFor(section).map((status, index) => ({ index, status }));
  });
  add('PUT', '/api/status/:type', ({ params, body }) => {
    const section = sectionFor('status', params.type);
    const items = asList(body, 'status');
    const lines = items.map(it => `${intArg(it.index, 'index')} ${it.status}`);
    const r = applyLines(section, lines, PANEL, true);
    const arr = arrFor(section);
    return { ok: true, status: [...new Set(r.indices)].map(i => ({ index: i, status: arr[i] })) };
  });

  add('GET', '/api/serial-directions', () => {
    requireEnabled('SERIAL PORT DIRECTIONS');
    return arrFor('SERIAL PORT DIRECTIONS').map((direction, index) => ({ index, direction }));
  });
  add('PUT', '/api/serial-directions', ({ body, actor }) => {
    const items = asList(body, 'directions');
    const lines = items.map(it => `${intArg(it.index, 'index')} ${it.direction}`);
    applyLines('SERIAL PORT DIRECTIONS', lines, actor);
    return { ok: true, directions: arrFor('SERIAL PORT DIRECTIONS') };
  });

  add('GET', '/api/alarms', () => hub.alarmList);
  add('PUT', '/api/alarms', ({ body }) => {
    const items = asList(body, 'alarms');
    const lines = items.map(it => `${String(it.name || '').replace(/[:\r\n]/g, '')}: ${String(it.status || '').replace(/[\r\n]/g, '')}`);
    applyLines('ALARM STATUS', lines, PANEL, true);
    return { ok: true, alarms: hub.alarmList };
  });

  // Clients & traffic log
  add('GET', '/api/clients', () => proto.listClients());
  add('DELETE', '/api/clients/:id', ({ params }) => {
    if (!proto.kick(params.id)) throw new HttpError(404, `No client "${params.id}"`);
    return { ok: true };
  });
  add('GET', '/api/log', ({ query }) => {
    const since = parseInt(query.get('since') || '0', 10) || 0;
    const limit = Math.min(parseInt(query.get('limit') || '500', 10) || 500, 5000);
    const list = proto.log.filter(e => e.seq > since);
    return list.slice(-limit);
  });
  add('DELETE', '/api/log', () => { proto.clearLog(); return { ok: true }; });

  add('POST', '/api/reset', ({ body }) => {
    const opts = body && typeof body === 'object' ? body : {};
    hub.reset(opts);
    return { ok: true };
  });

  // Protocol console (virtual TCP clients driven over HTTP)
  add('POST', '/api/protocol/sessions', ({ body }) => {
    const s = sessions.create(body && body.name);
    return sessions.drain(s);
  });
  add('GET', '/api/protocol/sessions/:id', ({ params }) => sessions.drain(sessions.get(params.id)));
  add('POST', '/api/protocol/sessions/:id/send', ({ params, body, rawBody, query }) => {
    const s = sessions.get(params.id);
    if (s.closed) throw new HttpError(410, 'Session was closed by the emulator (device reconfigured?). Open a new one.');
    let data = body && typeof body === 'object' && typeof body.data === 'string' ? body.data : rawBody;
    if (!data) throw new HttpError(400, 'Nothing to send. Post text/plain, or JSON {"data": "..."}');
    if (query.get('raw') !== '1') data = data.replace(/\r\n/g, '\n').replace(/\n*$/, '\n\n');
    proto.handleInput(s.client, data);
    return sessions.drain(s);
  });
  add('DELETE', '/api/protocol/sessions/:id', ({ params }) => ({ ok: sessions.close(params.id) }));

  add('POST', '/api/protocol/raw', ({ body, rawBody, query }) => {
    let data = body && typeof body === 'object' && typeof body.data === 'string' ? body.data : rawBody;
    if (!data) throw new HttpError(400, 'Nothing to send. Post text/plain, or JSON {"data": "..."}');
    data = data.replace(/\r\n/g, '\n').replace(/\n*$/, '\n\n');
    const s = sessions.create('one-shot');
    const prelude = sessions.drain(s).output;
    proto.handleInput(s.client, data);
    const res = sessions.drain(s);
    sessions.close(s.id);
    return { prelude: query.get('prelude') === '1' ? prelude : undefined, output: res.output, notes: res.notes };
  });

  add('GET', '/api/protocol/prelude', ({ query, req }) => ({ __text: hub.prelude(actorOf(req, query)) }));

  /* ---------------------------------------------------------- plumbing */

  const sendJson = (res, status, data) => {
    const body = JSON.stringify(data, null, 2);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  };

  const readBody = req => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > 4 * 1024 * 1024) { reject(new HttpError(413, 'Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

  const serveStatic = (req, res, pathname) => {
    let rel = pathname === '/' ? '/index.html' : pathname === '/docs' ? '/docs.html' : pathname;
    const file = path.normalize(path.join(publicDir, decodeURIComponent(rel)));
    if (!file.startsWith(publicDir)) return sendJson(res, 403, { error: 'Forbidden' });
    fs.readFile(file, (err, buf) => {
      if (err) return sendJson(res, 404, { error: `Not found: ${pathname}` });
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : buf);
    });
  };

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Client-Name');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    if (pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      res.write(`event: hello\ndata: ${JSON.stringify({ clients: proto.listClients() })}\n\n`);
      sse.add(res);
      req.on('close', () => sse.delete(res));
      return;
    }

    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed' });
      return serveStatic(req, res, pathname);
    }

    let matchedPath = false;
    for (const r of routes) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      matchedPath = true;
      if (r.method !== req.method) continue;
      try {
        const rawBody = req.method === 'GET' ? '' : await readBody(req);
        let body;
        if (rawBody.trim() && (/json/i.test(req.headers['content-type'] || '') || /^\s*[[{]/.test(rawBody))) {
          try { body = JSON.parse(rawBody); } catch (e) { throw new HttpError(400, `Invalid JSON: ${e.message}`); }
        }
        const params = {};
        for (const [k, v] of Object.entries(m.groups || {})) params[k] = decodeURIComponent(v);
        const ctx = { req, params, query: url.searchParams, body, rawBody, actor: actorOf(req, url.searchParams) };
        const result = await r.handler(ctx);
        if (result && typeof result.__text === 'string') {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(result.__text);
        }
        return sendJson(res, 200, result === undefined ? { ok: true } : result);
      } catch (e) {
        if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
        console.error('[web]', e);
        return sendJson(res, 500, { error: e.message });
      }
    }
    return sendJson(res, matchedPath ? 405 : 404, { error: matchedPath ? `Method ${req.method} not allowed on ${pathname}` : `Unknown endpoint ${pathname}` });
  });

  return {
    server,
    listen(port, host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.removeListener('error', reject); resolve(); });
      });
    },
    close() {
      for (const res of sse) res.end();
      server.close();
    },
  };
}

module.exports = { createWebServer };
