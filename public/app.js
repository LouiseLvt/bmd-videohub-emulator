'use strict';
/* Videohub Emulator – web control panel. Plain JS, no build step. */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n, w = 2) => String(n).padStart(w, '0');

const S = {
  state: null, info: null, presets: [], clients: [],
  tab: localStorage.getItem('vh.tab') || 'router',
  destType: 'video', destIndex: 0, pending: null,
  destFilter: '', srcFilter: '',
  matrixType: 'video', zoom: 22, hover: null,
  logEntries: [], logPaused: false,
};

const DEST_TYPES = {
  video:      { label: 'Outputs',    labels: 'outputs',    src: 'inputs', section: 'VIDEO OUTPUT ROUTING' },
  monitoring: { label: 'Monitoring', labels: 'monitoring', src: 'inputs', section: 'MONITORING OUTPUT ROUTING' },
  serial:     { label: 'Serial',     labels: 'serial',     src: 'serial', section: 'SERIAL PORT ROUTING' },
  processing: { label: 'Processing', labels: null,         src: 'inputs', section: 'PROCESSING UNIT ROUTING' },
  frame:      { label: 'Frames',     labels: 'frames',     src: 'inputs', section: 'FRAME BUFFER ROUTING' },
};
const LABEL_TYPES = {
  inputs: ['Inputs', 'INPUT LABELS'], outputs: ['Outputs', 'OUTPUT LABELS'], monitoring: ['Monitoring outputs', 'MONITORING OUTPUT LABELS'],
  serial: ['Serial ports', 'SERIAL PORT LABELS'], frames: ['Frame buffers', 'FRAME LABELS'],
};

/* ------------------------------------------------------------------ utils */

async function api(method, url, body) {
  const opt = { method, headers: {} };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(url, opt);
  const txt = await r.text();
  let data; try { data = JSON.parse(txt); } catch { data = txt; }
  if (!r.ok) throw new Error((data && data.error) || `${r.status} ${r.statusText}`);
  return data;
}

let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = ''), err ? 4000 : 2200);
}
const fail = e => toast(e.message || String(e), true);

const enabled = section => S.state && S.state.enabled.includes(section);
const destTypes = () => Object.keys(DEST_TYPES).filter(t => enabled(DEST_TYPES[t].section));
function destName(type, i) {
  const t = DEST_TYPES[type];
  return t.labels ? S.state.labels[t.labels][i] : `Processing ${i + 1}`;
}
const srcList = type => S.state.labels[DEST_TYPES[type].src];
function lockInfo(type, i) {
  const owner = S.state.locks[type] ? S.state.locks[type][i] : null;
  return { owner, own: owner === 'panel', other: !!owner && owner !== 'panel' };
}

/* ------------------------------------------------------------------ data */

let refreshTimer = null;
function scheduleRefresh(delay = 40) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, delay);
}
async function refresh() {
  try {
    S.state = await api('GET', '/api/state');
    renderAll();
  } catch (e) { fail(e); }
}

function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('hello', ev => { $('#connDot').classList.add('on'); S.clients = JSON.parse(ev.data).clients; renderClients(); scheduleRefresh(0); });
  es.addEventListener('change', () => scheduleRefresh());
  es.addEventListener('reconfigure', () => { scheduleRefresh(0); });
  es.addEventListener('clients', ev => { S.clients = JSON.parse(ev.data); renderClients(); scheduleRefresh(); });
  es.addEventListener('log', ev => addLog(JSON.parse(ev.data)));
  es.onerror = () => $('#connDot').classList.remove('on');
}

/* ------------------------------------------------------------------ render */

function renderAll() {
  if (!S.state) return;
  const c = S.state.config;
  $('#brandSub').textContent = `${c.modelName} · ${c.inputs}×${c.outputs}`;
  document.title = `${c.friendlyName || c.modelName} – Videohub Emulator`;
  renderFace();
  if (S.tab === 'router') renderRouter();
  if (S.tab === 'matrix') renderMatrix();
  if (S.tab === 'labels') renderLabels();
  if (S.tab === 'status') renderStatus();
  if (S.tab === 'settings') renderSettings(false);
}

function setTab(tab) {
  S.tab = tab;
  localStorage.setItem('vh.tab', tab);
  $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + tab));
  if (tab === 'settings' && S.state) renderSettings(true);
  renderAll();
}

/* ---------- front panel ---------- */

function renderFace() {
  const c = S.state.config;
  $('#faceModel').textContent = c.modelName;
  $('#faceFriendly').textContent = `${c.friendlyName || '—'} · ID ${c.uniqueId}`;
  const tcp = S.clients.filter(x => x.kind === 'tcp').length;
  $('#ledNet').className = 'led' + (tcp ? ' on' : '');
  $('#ledTake').className = 'led' + (c.takeMode ? ' amber' : '');
  $('#ledPower').className = 'led ' + (c.devicePresent === 'true' ? 'on' : 'red');
  $('#btnTakeMode').classList.toggle('lit', c.takeMode);

  const types = destTypes();
  if (!types.includes(S.destType)) S.destType = 'video';
  const n = S.state.routing[S.destType].length;
  if (S.destIndex >= n) S.destIndex = 0;

  const src = srcList(S.destType);
  const cur = S.state.routing[S.destType][S.destIndex];
  const lk = lockInfo(S.destType, S.destIndex);
  $('#lcdDest').textContent = `${pad(S.destIndex + 1, 3)} ${destName(S.destType, S.destIndex)}${lk.owner ? ' 🔒' : ''}`;
  const lcdSrc = $('#lcdSrc');
  if (S.pending && S.pending.type === S.destType && S.pending.dest === S.destIndex) {
    lcdSrc.textContent = `${pad(S.pending.src + 1, 3)} ${src[S.pending.src]}  ← TAKE?`;
    lcdSrc.className = 'v pending';
  } else {
    lcdSrc.textContent = `${pad(cur + 1, 3)} ${src[cur]}`;
    lcdSrc.className = 'v src';
  }
  const take = $('#btnTake');
  take.disabled = !S.pending;
  take.classList.toggle('armed', !!S.pending);
  const lb = $('#btnLock');
  lb.textContent = lk.own ? 'UNLOCK' : lk.other ? 'FORCE UNLOCK' : 'LOCK';
  lb.classList.toggle('lit', lk.own);
  lb.disabled = !S.state.locks[S.destType];
}

/* ---------- router ---------- */

function renderSeg(el, types, current, onPick) {
  const key = types.join(',') + '|' + current;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.innerHTML = types.map(t => `<button data-t="${t}" class="${t === current ? 'active' : ''}">${DEST_TYPES[t].label}</button>`).join('');
  el.onclick = e => { const b = e.target.closest('button'); if (b) onPick(b.dataset.t); };
  el.style.display = types.length > 1 ? '' : 'none';
}

function matches(filter, i, label) {
  if (!filter) return true;
  const f = filter.toLowerCase();
  return String(i + 1) === f || label.toLowerCase().includes(f);
}

function renderRouter() {
  const types = destTypes();
  renderSeg($('#destTypes'), types, S.destType, t => { S.destType = t; S.destIndex = 0; S.pending = null; renderAll(); });

  const t = S.destType;
  const routing = S.state.routing[t];
  const src = srcList(t);
  const inStatus = S.state.status.inputs || [];
  const statusOn = enabled('VIDEO INPUT STATUS');

  let html = '';
  routing.forEach((s, i) => {
    const name = destName(t, i);
    if (!matches(S.destFilter, i, name)) return;
    const lk = lockInfo(t, i);
    const cls = ['xbtn', 'dest', i === S.destIndex ? 'sel' : '', lk.own ? 'locked-own' : '', lk.other ? 'locked-other' : ''].join(' ');
    html += `<button class="${cls}" data-i="${i}" title="${esc(name)}${lk.owner ? ' – locked by ' + esc(lk.owner) : ''}">
      ${lk.owner ? '<span class="lock">🔒</span>' : ''}<span class="n">${i + 1}</span><span class="l">${esc(name)}</span><span class="s">← ${esc(src[s])}</span></button>`;
  });
  $('#destGrid').innerHTML = html || '<span class="muted">No match</span>';

  const cur = routing[S.destIndex];
  const pend = S.pending && S.pending.type === t && S.pending.dest === S.destIndex ? S.pending.src : -1;
  html = '';
  src.forEach((name, i) => {
    if (!matches(S.srcFilter, i, name)) return;
    const nosig = t !== 'serial' && statusOn && inStatus[i] === 'None';
    const cls = ['xbtn', 'src', i === cur ? 'on' : '', i === pend ? 'pending' : '', nosig ? 'nosig' : ''].join(' ');
    const usedBy = routing.reduce((n, s) => n + (s === i ? 1 : 0), 0);
    html += `<button class="${cls}" data-i="${i}" title="${esc(name)}"><span class="n">${i + 1}</span><span class="l">${esc(name)}</span><span class="s">${usedBy ? `→ ${usedBy} dest${usedBy > 1 ? 's' : ''}` : '&nbsp;'}</span></button>`;
  });
  $('#srcGrid').innerHTML = html || '<span class="muted">No match</span>';
  $('#srcHint').textContent = `for ${destName(t, S.destIndex)}`;
}

async function route(type, dest, src) {
  try {
    const r = await api('POST', `/api/routing/${type}`, { output: dest, input: src });
    if (r.skipped && r.skipped.length) toast(`${destName(type, dest)} is locked by another client – route refused`, true);
  } catch (e) { fail(e); }
}

function pickSource(i) {
  const t = S.destType;
  const lk = lockInfo(t, S.destIndex);
  if (lk.other) return toast(`Locked by ${lk.owner}. Use FORCE UNLOCK first.`, true);
  if (S.state.config.takeMode) {
    S.pending = { type: t, dest: S.destIndex, src: i };
    renderRouter(); renderFace();
  } else {
    route(t, S.destIndex, i);
  }
}

function doTake() {
  if (!S.pending) return;
  const p = S.pending; S.pending = null;
  route(p.type, p.dest, p.src);
  renderFace();
}

async function toggleLock() {
  const lk = lockInfo(S.destType, S.destIndex);
  const lock = lk.own ? 'U' : lk.other ? 'F' : 'O';
  if (lock === 'F' && !confirm(`Force-unlock ${destName(S.destType, S.destIndex)} (locked by ${lk.owner})?`)) return;
  try { await api('POST', `/api/locks/${S.destType}`, { index: S.destIndex, lock }); } catch (e) { fail(e); }
}

/* ---------- matrix ---------- */

const M = { headW: 170, headH: 120 };

function renderMatrix() {
  const types = destTypes();
  if (!types.includes(S.matrixType)) S.matrixType = 'video';
  renderSeg($('#matrixTypes'), types, S.matrixType, t => { S.matrixType = t; renderMatrix(); });
  const rows = S.state.routing[S.matrixType].length;
  const cols = srcList(S.matrixType).length;
  const z = S.zoom;
  const sp = $('#matrixSpacer');
  sp.style.width = (M.headW + cols * z + 1) + 'px';
  sp.style.height = (M.headH + rows * z + 1) + 'px';
  drawMatrix();
}

function drawMatrix() {
  if (S.tab !== 'matrix' || !S.state) return;
  const wrap = $('#matrixWrap'), cv = $('#matrixCanvas');
  const t = S.matrixType, z = S.zoom, { headW, headH } = M;
  const routing = S.state.routing[t];
  const srcs = srcList(t);
  const rows = routing.length, cols = srcs.length;
  const vw = Math.min(wrap.clientWidth, headW + cols * z + 1);
  const vh = Math.min(wrap.clientHeight, headH + rows * z + 1);
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== vw * dpr || cv.height !== vh * dpr) {
    cv.width = vw * dpr; cv.height = vh * dpr; cv.style.width = vw + 'px'; cv.style.height = vh + 'px';
  }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const sx = wrap.scrollLeft, sy = wrap.scrollTop;
  const c0 = Math.max(0, Math.floor(sx / z)), c1 = Math.min(cols - 1, Math.ceil((sx + vw - headW) / z));
  const r0 = Math.max(0, Math.floor(sy / z)), r1 = Math.min(rows - 1, Math.ceil((sy + vh - headH) / z));
  const X = c => headW + c * z - sx, Y = r => headH + r * z - sy;
  const hv = S.hover;

  g.fillStyle = '#151820'; g.fillRect(0, 0, vw, vh);
  // locked rows & hover cross
  for (let r = r0; r <= r1; r++) {
    const lk = lockInfo(t, r);
    if (lk.owner) { g.fillStyle = lk.own ? '#ffb34014' : '#ff5d5d18'; g.fillRect(headW, Y(r), vw, z); }
  }
  if (hv) {
    g.fillStyle = '#4ea3ff14';
    g.fillRect(headW, Y(hv.r), vw, z);
    g.fillRect(X(hv.c), headH, z, vh);
  }
  // grid
  g.strokeStyle = '#262b35'; g.lineWidth = 1; g.beginPath();
  for (let c = c0; c <= c1 + 1; c++) { const x = Math.round(X(c)) + .5; g.moveTo(x, headH); g.lineTo(x, vh); }
  for (let r = r0; r <= r1 + 1; r++) { const y = Math.round(Y(r)) + .5; g.moveTo(headW, y); g.lineTo(vw, y); }
  g.stroke();
  // crosspoints
  for (let r = r0; r <= r1; r++) {
    const c = routing[r];
    if (c < c0 || c > c1) continue;
    const cx = X(c) + z / 2, cy = Y(r) + z / 2;
    g.fillStyle = '#ffb340'; g.shadowColor = '#ffb340'; g.shadowBlur = 8;
    g.beginPath(); g.arc(cx, cy, Math.max(3, z * 0.3), 0, Math.PI * 2); g.fill();
    g.shadowBlur = 0;
  }
  if (hv && hv.r < rows && hv.c < cols && routing[hv.r] !== hv.c) {
    g.strokeStyle = '#4ea3ff'; g.lineWidth = 2;
    g.beginPath(); g.arc(X(hv.c) + z / 2, Y(hv.r) + z / 2, Math.max(3, z * 0.3), 0, Math.PI * 2); g.stroke();
  }
  // column header
  g.fillStyle = '#1a1e26'; g.fillRect(0, 0, vw, headH);
  g.font = `${Math.min(12, z - 6)}px Segoe UI, system-ui, sans-serif`; g.textBaseline = 'middle';
  g.save(); g.beginPath(); g.rect(headW, 0, vw - headW, headH); g.clip();
  for (let c = c0; c <= c1; c++) {
    g.save();
    g.translate(X(c) + z / 2, headH - 6);
    g.rotate(-Math.PI / 2);
    g.fillStyle = hv && hv.c === c ? '#fff' : '#b9c2d0';
    const label = `${c + 1} ${srcs[c]}`;
    g.fillText(label.length > 18 ? label.slice(0, 17) + '…' : label, 0, 0);
    g.restore();
  }
  g.restore();
  // row header
  g.fillStyle = '#1a1e26'; g.fillRect(0, headH, headW, vh);
  g.save(); g.beginPath(); g.rect(0, headH, headW, vh - headH); g.clip();
  for (let r = r0; r <= r1; r++) {
    const lk = lockInfo(t, r);
    g.fillStyle = hv && hv.r === r ? '#fff' : '#b9c2d0';
    let label = `${r + 1} ${destName(t, r)}`;
    if (label.length > 22) label = label.slice(0, 21) + '…';
    g.fillText((lk.owner ? '🔒 ' : '') + label, 8, Y(r) + z / 2);
  }
  g.restore();
  // corner
  g.fillStyle = '#20252f'; g.fillRect(0, 0, headW, headH);
  g.fillStyle = '#8b93a3'; g.font = '12px Segoe UI, system-ui, sans-serif';
  g.textAlign = 'right'; g.fillText('SOURCES →', headW - 10, 18);
  g.textAlign = 'left'; g.fillText('↓ DESTINATIONS', 8, headH - 14);
  g.strokeStyle = '#394150'; g.beginPath(); g.moveTo(headW + .5, 0); g.lineTo(headW + .5, vh); g.moveTo(0, headH + .5); g.lineTo(vw, headH + .5); g.stroke();
}

function matrixHit(ev) {
  const wrap = $('#matrixWrap'), rect = $('#matrixCanvas').getBoundingClientRect();
  const x = ev.clientX - rect.left, y = ev.clientY - rect.top;
  if (x < M.headW || y < M.headH) return null;
  const c = Math.floor((x - M.headW + wrap.scrollLeft) / S.zoom);
  const r = Math.floor((y - M.headH + wrap.scrollTop) / S.zoom);
  const t = S.matrixType;
  if (r >= S.state.routing[t].length || c >= srcList(t).length) return null;
  return { r, c };
}

function setupMatrix() {
  const wrap = $('#matrixWrap'), cv = $('#matrixCanvas');
  wrap.addEventListener('scroll', drawMatrix, { passive: true });
  window.addEventListener('resize', () => S.tab === 'matrix' && drawMatrix());
  cv.addEventListener('mousemove', ev => {
    const h = matrixHit(ev);
    const same = (h && S.hover && h.r === S.hover.r && h.c === S.hover.c) || (!h && !S.hover);
    S.hover = h;
    if (same) return;
    const t = S.matrixType;
    if (h) {
      const cur = S.state.routing[t][h.r];
      const lk = lockInfo(t, h.r);
      $('#matrixInfo').textContent = `${destName(t, h.r)} ← ${srcList(t)[cur]}` +
        (cur === h.c ? '   (current route)' : `   click to route ${srcList(t)[h.c]}`) + (lk.owner ? `   🔒 locked by ${lk.owner}` : '');
    }
    drawMatrix();
  });
  cv.addEventListener('mouseleave', () => { S.hover = null; drawMatrix(); });
  cv.addEventListener('click', ev => {
    const h = matrixHit(ev);
    if (!h) return;
    const lk = lockInfo(S.matrixType, h.r);
    if (lk.other) return toast(`Locked by ${lk.owner}`, true);
    route(S.matrixType, h.r, h.c);
  });
  $('#zoom').addEventListener('input', e => { S.zoom = +e.target.value; renderMatrix(); });
}

/* ---------- labels ---------- */

function renderLabels() {
  const types = Object.keys(LABEL_TYPES).filter(t => enabled(LABEL_TYPES[t][1]));
  const key = types.map(t => `${t}:${S.state.labels[t].length}`).join('|');
  const box = $('#labelCards');
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.innerHTML = types.map(t => `
      <div class="panel" data-type="${t}">
        <div class="panel-head"><h3>${LABEL_TYPES[t][0]}</h3><span class="muted small">${S.state.labels[t].length}</span><span class="spacer"></span>
          <button class="btn sm" data-bulk="${t}">Bulk edit</button></div>
        <div class="bulk hidden"><textarea rows="10" placeholder="One label per line, starting at #1"></textarea>
          <div class="row" style="margin:8px 0 12px"><button class="btn primary sm" data-bulk-apply="${t}">Apply labels</button><button class="btn sm" data-bulk="${t}">Cancel</button></div></div>
        <div class="scroll-table"><table class="tbl"><tbody>
          ${S.state.labels[t].map((l, i) => `<tr><td class="num">${i + 1}</td><td><input type="text" maxlength="128" data-t="${t}" data-i="${i}"></td></tr>`).join('')}
        </tbody></table></div>
      </div>`).join('');
  }
  $$('input[data-t]', box).forEach(inp => {
    if (document.activeElement === inp) return;
    inp.value = S.state.labels[inp.dataset.t][+inp.dataset.i];
  });
}

function setupLabels() {
  const box = $('#labelCards');
  box.addEventListener('change', async e => {
    const inp = e.target.closest('input[data-t]');
    if (!inp) return;
    try { await api('PUT', `/api/labels/${inp.dataset.t}`, { index: +inp.dataset.i, label: inp.value }); } catch (err) { fail(err); }
  });
  box.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.matches('input[data-t]')) {
      e.target.blur();
      const next = e.target.closest('tr').nextElementSibling;
      if (next) next.querySelector('input').focus();
    }
  });
  box.addEventListener('click', async e => {
    const b = e.target.closest('[data-bulk]');
    if (b) {
      const card = b.closest('.panel');
      const bulk = $('.bulk', card);
      bulk.classList.toggle('hidden');
      if (!bulk.classList.contains('hidden')) $('textarea', bulk).value = S.state.labels[b.dataset.bulk].join('\n');
      return;
    }
    const a = e.target.closest('[data-bulk-apply]');
    if (a) {
      const t = a.dataset.bulkApply;
      const card = a.closest('.panel');
      const lines = $('textarea', card).value.replace(/\r/g, '').split('\n');
      const n = S.state.labels[t].length;
      const items = lines.slice(0, n).map((label, index) => ({ index, label }));
      try {
        await api('PUT', `/api/labels/${t}`, items);
        $('.bulk', card).classList.add('hidden');
        toast(`${items.length} labels applied`);
      } catch (err) { fail(err); }
    }
  });
  $('#resetLabels').onclick = async () => {
    if (!confirm('Reset every label to its default name?')) return;
    try { await api('POST', '/api/reset', { labels: true, routing: false, locks: false, status: false }); } catch (e) { fail(e); }
  };
}

/* ---------- status ---------- */

const STATUS_VALUES = { inputs: ['BNC', 'Optical', 'Thunderbolt', 'None'], outputs: ['BNC', 'Optical', 'Thunderbolt', 'None'], serial: ['RS422', 'None'] };

function renderStatus() {
  const st = S.state;
  $('#statusDisabled').classList.toggle('hidden', st.config.statusBlocks);
  const parts = [];
  if (enabled('VIDEO INPUT STATUS')) parts.push(['inputs', 'Video input status', st.labels.inputs, st.status.inputs]);
  if (enabled('VIDEO OUTPUT STATUS')) parts.push(['outputs', 'Video output status', st.labels.outputs, st.status.outputs]);
  if (enabled('SERIAL PORT STATUS')) parts.push(['serial', 'Serial port status', st.labels.serial, st.status.serial]);
  const hasDir = enabled('SERIAL PORT DIRECTIONS');
  const hasAlarm = enabled('ALARM STATUS');
  const key = parts.map(p => p[0] + p[3].length).join('|') + hasDir + hasAlarm + st.alarms.length;
  const box = $('#statusCards');
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    let html = parts.map(([t, title, labels]) => `
      <div class="panel"><div class="panel-head"><h3>${title}</h3><span class="spacer"></span>
        ${STATUS_VALUES[t].map(v => `<button class="btn sm" data-all="${t}" data-v="${v}">All ${v}</button>`).join('')}</div>
        <div class="scroll-table"><table class="tbl"><tbody>
        ${labels.map((l, i) => `<tr><td class="num">${i + 1}</td><td class="lbl" data-lbl="${t}:${i}"></td><td style="width:140px"><select data-st="${t}" data-i="${i}">
          ${STATUS_VALUES[t].map(v => `<option>${v}</option>`).join('')}</select></td></tr>`).join('')}
        </tbody></table></div></div>`).join('');
    if (hasDir) {
      html += `<div class="panel"><div class="panel-head"><h3>Serial port directions</h3></div><div class="scroll-table"><table class="tbl"><tbody>
        ${st.serialDirections.map((d, i) => `<tr><td class="num">${i + 1}</td><td data-lbl="serial:${i}"></td><td style="width:140px"><select data-dir="${i}">
        ${['control', 'slave', 'auto'].map(v => `<option>${v}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div></div>`;
    }
    if (hasAlarm) {
      html += `<div class="panel"><div class="panel-head"><h3>Alarm status</h3></div><table class="tbl"><tbody>
        ${st.alarms.map((a, i) => `<tr><td>${esc(a.name)}</td><td style="width:180px"><input type="text" data-alarm="${i}"></td></tr>`).join('')}</tbody></table></div>`;
    }
    if (!html) html = '<div class="panel muted">No status blocks enabled for this device.</div>';
    box.innerHTML = html;
  }
  $$('[data-lbl]', box).forEach(td => { const [t, i] = td.dataset.lbl.split(':'); td.textContent = st.labels[t][+i]; });
  $$('select[data-st]', box).forEach(s => { if (document.activeElement !== s) s.value = st.status[s.dataset.st][+s.dataset.i]; });
  $$('select[data-dir]', box).forEach(s => { if (document.activeElement !== s) s.value = st.serialDirections[+s.dataset.dir]; });
  $$('input[data-alarm]', box).forEach(s => { if (document.activeElement !== s) s.value = st.alarms[+s.dataset.alarm].status; });
}

function setupStatus() {
  const box = $('#statusCards');
  box.addEventListener('change', async e => {
    const el = e.target;
    try {
      if (el.dataset.st) await api('PUT', `/api/status/${el.dataset.st}`, { index: +el.dataset.i, status: el.value });
      else if (el.dataset.dir !== undefined) await api('PUT', '/api/serial-directions', { index: +el.dataset.dir, direction: el.value });
      else if (el.dataset.alarm !== undefined) await api('PUT', '/api/alarms', { name: S.state.alarms[+el.dataset.alarm].name, status: el.value });
    } catch (err) { fail(err); }
  });
  box.addEventListener('click', async e => {
    const b = e.target.closest('[data-all]');
    if (!b) return;
    const t = b.dataset.all;
    const items = S.state.status[t].map((_, index) => ({ index, status: b.dataset.v }));
    try { await api('PUT', `/api/status/${t}`, items); } catch (err) { fail(err); }
  });
}

/* ---------- clients & log ---------- */

function fmtBytes(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n > 1024 ? (n / 1024).toFixed(1) + ' kB' : n + ' B'; }
function fmtAgo(t) {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m ago`;
}

function renderClients() {
  const tcp = S.clients.filter(c => c.kind === 'tcp').length;
  $('#clientsPill').innerHTML = `<b>${tcp}</b> TCP client${tcp === 1 ? '' : 's'}`;
  if (S.state) renderFace();
  $('#clientsHint').textContent = `${S.clients.length} connected (TCP + web console sessions)`;
  $('#clientsBody').innerHTML = S.clients.length ? S.clients.map(c => `<tr>
      <td class="mono">${esc(c.id)}</td><td>${c.kind === 'tcp' ? 'TCP' : 'Web console'}</td><td class="mono">${esc(c.remote)}</td>
      <td>${fmtAgo(c.connectedAt)}</td><td>${c.commands}</td><td>${fmtBytes(c.bytesIn)} / ${fmtBytes(c.bytesOut)}</td><td>${c.locks}</td>
      <td style="text-align:right"><button class="btn sm danger" data-kick="${esc(c.id)}">Disconnect</button></td></tr>`).join('')
    : `<tr><td colspan="8" class="muted">No clients. Connect your control software to TCP port ${S.info ? S.info.apiPort : 9990}.</td></tr>`;
}

function logVisible(e) {
  if ($('#logHidePrelude').checked && e.dir === 'out' && e.text.startsWith('PROTOCOL PREAMBLE:')) return false;
  const f = $('#logFilter').value.trim().toLowerCase();
  return !f || e.client.toLowerCase().includes(f) || e.text.toLowerCase().includes(f);
}

function logRow(e) {
  const d = new Date(e.t);
  const row = document.createElement('div');
  row.className = 'log-row ' + e.dir;
  let text = e.text.replace(/\n+$/, '');
  if (text.length > 4000) text = text.slice(0, 4000) + `\n… (${e.text.length} chars)`;
  row.innerHTML = `<span class="t">${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}</span>
    <span class="c" title="${esc(e.remote || '')}">${esc(e.client)}</span><span class="d">${e.dir === 'in' ? '→' : e.dir === 'out' ? '←' : '!'}</span><pre>${esc(text)}</pre>`;
  return row;
}

function addLog(e) {
  S.logEntries.push(e);
  if (S.logEntries.length > 2000) S.logEntries.splice(0, S.logEntries.length - 2000);
  if (S.logPaused || !logVisible(e)) return;
  const box = $('#log');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.appendChild(logRow(e));
  while (box.childElementCount > 600) box.firstElementChild.remove();
  if (atBottom) box.scrollTop = box.scrollHeight;
}

function rebuildLog() {
  const box = $('#log');
  box.innerHTML = '';
  const frag = document.createDocumentFragment();
  S.logEntries.filter(logVisible).slice(-600).forEach(e => frag.appendChild(logRow(e)));
  box.appendChild(frag);
  box.scrollTop = box.scrollHeight;
}

function setupClients() {
  $('#clientsBody').addEventListener('click', async e => {
    const b = e.target.closest('[data-kick]');
    if (!b) return;
    try { await api('DELETE', `/api/clients/${encodeURIComponent(b.dataset.kick)}`); } catch (err) { fail(err); }
  });
  $('#logFilter').addEventListener('input', rebuildLog);
  $('#logHidePrelude').addEventListener('change', rebuildLog);
  $('#logPause').addEventListener('change', e => { S.logPaused = e.target.checked; if (!S.logPaused) rebuildLog(); });
  $('#logClear').onclick = async () => { await api('DELETE', '/api/log'); S.logEntries = []; rebuildLog(); };
  setInterval(() => { if (S.tab === 'clients') renderClients(); }, 5000);
}

/* ---------- settings ---------- */

function fillDeviceForm(cfg) {
  const f = $('#deviceForm');
  for (const el of f.elements) {
    if (!el.name || !(el.name in cfg)) continue;
    if (el.type === 'checkbox') el.checked = !!cfg[el.name];
    else el.value = cfg[el.name];
  }
}

function renderSettings(force) {
  const cfg = S.state.config;
  const sel = $('#presetSel');
  if (!sel.options.length) sel.innerHTML = S.presets.map(p => `<option value="${p.id}">${esc(p.label)}</option>`).join('');
  if (force || !$('#deviceForm').contains(document.activeElement)) {
    sel.value = cfg.preset;
    if (force) fillDeviceForm(cfg);
  }
  if (S.info) {
    const i = S.info;
    $('#portsInfo').innerHTML = `
      <table class="tbl"><tbody>
        <tr><td>Videohub API (TCP)</td><td class="mono"><b>${i.apiPort}</b></td></tr>
        <tr><td>Web interface / REST</td><td class="mono"><b>${i.webPort}</b></td></tr>
        <tr><td>Listening on</td><td class="mono">${esc(i.host)}${i.host === '0.0.0.0' ? ' (all interfaces)' : ''}</td></tr>
        <tr><td>This computer's IPs</td><td class="mono">${i.addresses.map(esc).join(', ')}</td></tr>
      </tbody></table>
      <p class="muted">To change ports: edit <code>API_PORT</code> / <code>WEB_PORT</code> at the top of <code>start.bat</code>,
      or <code>apiPort</code> / <code>webPort</code> in <code>config.json</code>, then restart. You can also pass
      <code>start.bat 9991 8081</code> or <code>node server.js --api-port 9991 --web-port 8081</code>.</p>`;
    $('#persistInfo').textContent = i.persistState ? `State is saved automatically to ${i.statePath}` : 'State is not saved between runs (--no-persist).';
  }
}

function setupSettings() {
  $('#presetSel').addEventListener('change', e => {
    const p = S.presets.find(x => x.id === e.target.value);
    if (!p) return;
    const f = $('#deviceForm').elements;
    f.modelName.value = p.modelName;
    f.friendlyName.value = p.modelName.replace(/^Blackmagic /, '');
    f.inputs.value = p.inputs;
    f.outputs.value = p.outputs;
    if (p.id === 'custom') f.inputs.focus();
  });
  $('#applyDevice').onclick = async () => {
    const f = $('#deviceForm');
    const body = { preset: $('#presetSel').value };
    for (const el of f.elements) {
      if (!el.name) continue;
      body[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? +el.value : el.value;
    }
    const tcp = S.clients.filter(c => c.kind === 'tcp').length;
    try {
      const r = await api('PUT', '/api/device', body);
      fillDeviceForm(r.config);
      toast(r.structural ? `Device reconfigured${tcp ? ` – ${tcp} TCP client(s) disconnected` : ''}` : 'Saved');
      S.pending = null;
      await refresh();
    } catch (e) { fail(e); }
  };
  $$('[data-reset]').forEach(b => b.onclick = async () => {
    const k = b.dataset.reset;
    if (!confirm(`${b.textContent}?`)) return;
    const body = k === 'all' ? {} : { labels: false, routing: k === 'routing', locks: k === 'locks', status: k === 'status' };
    try { await api('POST', '/api/reset', body); toast('Done'); } catch (e) { fail(e); }
  });
}

/* ------------------------------------------------------------------ boot */

function setupRouter() {
  $('#destGrid').addEventListener('click', e => {
    const b = e.target.closest('.xbtn'); if (!b) return;
    S.destIndex = +b.dataset.i;
    if (S.pending && S.pending.dest !== S.destIndex) S.pending = null;
    renderRouter(); renderFace();
  });
  $('#srcGrid').addEventListener('click', e => { const b = e.target.closest('.xbtn'); if (b) pickSource(+b.dataset.i); });
  $('#destFilter').addEventListener('input', e => { S.destFilter = e.target.value.trim(); renderRouter(); });
  $('#srcFilter').addEventListener('input', e => { S.srcFilter = e.target.value.trim(); renderRouter(); });
  $('#btnTake').onclick = doTake;
  $('#btnLock').onclick = toggleLock;
  $('#btnTakeMode').onclick = async () => {
    try { await api('PUT', '/api/configuration', { takeMode: !S.state.config.takeMode }); S.pending = null; } catch (e) { fail(e); }
  };
  document.addEventListener('keydown', e => {
    if (S.tab !== 'router' || e.target.matches('input, textarea, select')) return;
    if (e.key === 'Enter' && S.pending) { e.preventDefault(); doTake(); }
    if (e.key === 'Escape' && S.pending) { S.pending = null; renderRouter(); renderFace(); }
  });
}

async function boot() {
  $$('#tabs button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
  setupRouter(); setupMatrix(); setupLabels(); setupStatus(); setupClients(); setupSettings();
  try {
    [S.info, S.presets, S.state] = await Promise.all([api('GET', '/api/info'), api('GET', '/api/presets'), api('GET', '/api/state')]);
    $('#apiPill').innerHTML = `TCP <b>:${S.info.apiPort}</b>`;
    const log = await api('GET', '/api/log?limit=400');
    S.logEntries = log;
    rebuildLog();
  } catch (e) { fail(e); }
  setTab(S.tab);
  connectEvents();
}

boot();
