// How every app looks. An app only returns data and controls
// (dashboard.js); the design is here, once, for all of them.
import { el, svg, post, toast, hold, fillRange } from './dom.js';

const toneColor = { ok: 'var(--ok)', warn: 'var(--warn)', error: 'var(--error)', off: 'var(--off)' };

// The user used a control: run the operation behind it.
export async function runOp(moduleId, action, value, fallbackField) {
  if (!action) return null;
  const params = { ...(action.params || {}) };
  if (value !== undefined && value !== null && typeof value === 'object') Object.assign(params, value);
  else if (value !== undefined) params[action.field || fallbackField] = value;
  const done = hold();
  try {
    const out = await post(`/api/modules/${moduleId}/op/${action.operation}`, params);
    if (!out.ok) toast(out.error, true);
    else if (out.waiting) toast('Waiting for your confirmation');
    return out;
  } catch (e) {
    toast(e.message, true);
    return { ok: false, error: e.message };
  } finally {
    done();
  }
}

// With `read`, the curve can be read with the pointer: read(point) as it moves along, read(null) when it leaves.
export function lineChart(points, cls, read) {
  const root = svg('svg', { class: cls, viewBox: '0 0 300 100', preserveAspectRatio: 'none' });
  const good = points.filter((p) => !Number.isNaN(Number(p.v)));
  const vals = good.map((p) => Number(p.v));
  if (vals.length < 2) return root;
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const xy = vals.map((v, i) => `${((i / (vals.length - 1)) * 300).toFixed(1)},${(88 - ((v - min) / span) * 76).toFixed(1)}`);
  root.append(svg('polygon', { points: `0,100 ${xy.join(' ')} 300,100`, fill: 'var(--chart)', 'fill-opacity': '.14' }),
    svg('polyline', { points: xy.join(' '), fill: 'none', stroke: 'var(--chart)', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  if (!read) return root;
  // A line of no length with round ends is a dot, and stays round however the drawing is stretched.
  const line = svg('path', { class: 'cursor', d: '', fill: 'none', stroke: 'var(--line-2)', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' });
  const dot = (width, stroke) => svg('path', { d: `M${xy.at(-1)}h0`, fill: 'none', stroke, 'stroke-width': width, 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke' });
  const dots = [dot(13, 'var(--panel)'), dot(9, 'var(--chart)')];
  root.append(line, ...dots);
  const show = (i) => dots.forEach((n) => n.setAttribute('d', `M${xy[i]}h0`));
  root.onpointermove = (e) => {
    const box = root.getBoundingClientRect();
    const i = Math.max(0, Math.min(xy.length - 1, Math.round(((e.clientX - box.left) / (box.width || 1)) * (xy.length - 1))));
    line.setAttribute('d', `M${xy[i].split(',')[0]},0V100`);
    root.classList.add('reading');
    show(i);
    read(good[i]);
  };
  root.onpointerleave = () => { root.classList.remove('reading'); show(xy.length - 1); read(null); };
  return root;
}

// A stat sizes its value by how long it is, and clips what still does not fit.
export const statSize = (w) => { const n = String(w.value ?? '').length + (w.unit ? String(w.unit).length + 1 : 0); return n > 14 ? 'xl' : n > 8 ? 'lg' : ''; };
export function statNode(w, mini = false) {
  const n = el('div', `${mini ? 'mini' : 'card stat'} ${w.status ? 's-' + w.status : ''} ${statSize(w)}`);
  n.title = `${w.label}: ${w.value ?? ''}${w.unit ? ' ' + w.unit : ''}`;
  n.append(el(mini ? 'span' : 'h5', '', w.label));
  const value = el('b', mini && w.status ? 's-' + w.status : '', w.value ?? '–');
  if (w.unit) value.append(el('small', '', w.unit));
  n.append(value);
  return n;
}

function gaugeNode(w) {
  const n = el('div', 'card gauge');
  n.append(el('h5', '', w.label));
  const pct = Math.max(0, Math.min(1, (w.value - w.min) / (w.max - w.min || 1)));
  const arc = 251.3; // length of a half circle of radius 80
  const root = svg('svg', { viewBox: '0 0 200 112' });
  root.append(svg('path', { d: 'M20 100 A80 80 0 0 1 180 100', fill: 'none', stroke: 'rgba(255,255,255,.1)', 'stroke-width': 12, 'stroke-linecap': 'round' }),
    svg('path', { d: 'M20 100 A80 80 0 0 1 180 100', fill: 'none', stroke: toneColor[w.status] || 'var(--chart)', 'stroke-width': 12, 'stroke-linecap': 'round', 'stroke-dasharray': `${(pct * arc).toFixed(1)} ${arc}` }));
  const value = el('b', '', w.value);
  if (w.unit) value.append(el('small', '', w.unit));
  const range = el('div', 'range');
  range.append(el('span', '', w.min), el('span', '', w.max));
  n.append(root, value, range);
  return n;
}

export function tableNode(columns, rows, cls = '') {
  const t = el('table', cls);
  const head = el('tr');
  (columns || []).forEach((c) => head.append(el('th', '', c)));
  t.append(head);
  (rows || []).forEach((r) => { const tr = el('tr'); r.forEach((c) => tr.append(c instanceof Node ? c : el('td', '', c))); t.append(tr); });
  const wrap = el('div', 'scroll');
  wrap.append(t);
  return wrap;
}

function fieldInput(f) {
  let i;
  if (f.type === 'select') { i = el('select', 'in'); f.options.forEach((o) => i.append(new Option(o, o))); i.value = f.value; }
  else if (f.type === 'boolean') { i = el('button', 'switch'); i.type = 'button'; i.setAttribute('aria-pressed', String(!!f.value)); i.onclick = () => i.setAttribute('aria-pressed', String(i.getAttribute('aria-pressed') !== 'true')); }
  else { i = el('input', 'in'); i.type = f.type || 'text'; i.value = f.value ?? ''; i.placeholder = f.placeholder || ''; }
  i.read = () => (f.type === 'boolean' ? i.getAttribute('aria-pressed') === 'true' : f.type === 'number' ? (i.value === '' ? undefined : Number(i.value)) : i.value);
  return i;
}

function controlsNode(w, moduleId) {
  const n = el('div', 'card');
  if (w.title) n.append(el('div', 'title', w.title));
  const buttons = el('div', 'ctl-buttons');
  for (const c of w.items || []) {
    if (c.type === 'button') {
      const b = el('button', `btn ${c.status ? 's-' + c.status : ''}`, c.label);
      b.type = 'button';
      b.disabled = !c.action;
      b.onclick = async (e) => { const me = e.currentTarget; me.disabled = true; await runOp(moduleId, c.action); me.disabled = false; };
      buttons.append(b);
      continue;
    }
    const row = el('div', 'ctl' + (c.type === 'toggle' ? ' t' : ''));
    row.append(el('span', '', c.label));
    if (c.type === 'toggle') {
      const s = el('button', 'switch');
      s.type = 'button';
      s.disabled = !c.action;
      s.setAttribute('aria-pressed', String(c.on));
      s.setAttribute('aria-label', c.label);
      s.onclick = () => { const next = s.getAttribute('aria-pressed') !== 'true'; s.setAttribute('aria-pressed', String(next)); runOp(moduleId, c.action, next, 'on'); };
      row.append(s);
    } else if (c.type === 'slider') {
      const r = el('input');
      Object.assign(r, { type: 'range', min: c.min, max: c.max, step: c.step, value: c.value, disabled: !c.action });
      r.setAttribute('aria-label', c.label);
      const out = el('output', '', `${c.value}${c.unit ? ' ' + c.unit : ''}`);
      const paint = () => { fillRange(r); out.textContent = `${r.value}${c.unit ? ' ' + c.unit : ''}`; };
      r.oninput = paint;
      r.onchange = () => runOp(moduleId, c.action, Number(r.value), 'value');
      paint();
      row.append(r, out);
    } else if (c.type === 'select') {
      const s = el('select', 'in');
      c.options.forEach((o) => s.append(new Option(o, o)));
      s.value = c.value;
      s.disabled = !c.action;
      s.setAttribute('aria-label', c.label);
      s.onchange = () => runOp(moduleId, c.action, s.value, 'value');
      row.append(s);
    }
    n.append(row);
  }
  if (buttons.childElementCount) n.append(buttons);
  return n;
}

export function widgetNode(w, moduleId) {
  if (w.type === 'stat') return statNode(w);
  if (w.type === 'gauge') return gaugeNode(w);
  if (w.type === 'controls') return controlsNode(w, moduleId);
  const n = el('div', 'card');
  if (w.title) n.append(el('div', 'title', w.title));
  // A widget with nothing in it yet says so, instead of standing empty.
  const none = (text) => n.append(el('p', 'empty', text));
  if (w.type === 'list') {
    if (!(w.items || []).length) none('Nothing here yet.');
    (w.items || []).forEach((i) => {
      const r = el('div', 'row' + (i.action ? ' tap' : ''));
      r.append(el('span', '', i.label), el('span', i.status ? 's-' + i.status : 'muted', i.value));
      if (i.action) r.onclick = () => runOp(moduleId, i.action);
      n.append(r);
    });
  } else if (w.type === 'table') {
    if ((w.rows || []).length) n.append(tableNode(w.columns, w.rows)); else none('Nothing here yet.');
  } else if (w.type === 'chart') {
    // The latest value in figures, the range it moved in, then the curve between its first and last moment.
    const pts = w.points || [];
    if (pts.length < 2) none('Not enough data for a chart yet.');
    else {
      const values = pts.map((p) => p.v);
      const last = pts[pts.length - 1];
      const now = el('div', 'chart-now');
      const value = el('b');
      const range = `low ${Math.min(...values)} · high ${Math.max(...values)}`;
      const side = el('span', '', range);
      const write = (p) => { value.replaceChildren(String(p.v)); if (w.unit) value.append(el('small', '', w.unit)); };
      write(last);
      now.append(value, side);
      const foot = el('div', 'chart-foot');
      foot.append(el('span', '', pts[0].t ?? ''), el('span', '', last.t ?? ''));
      const curve = lineChart(pts, 'chart', (p) => { write(p || last); side.textContent = p ? String(p.t ?? '') : range; });
      curve.setAttribute('role', 'img');
      curve.setAttribute('aria-label', `${w.title || 'Chart'}: now ${last.v}${w.unit ? ' ' + w.unit : ''}, ${range}`);
      n.append(now, curve, foot);
    }
  } else if (w.type === 'bars') {
    if (!(w.items || []).length) none('Nothing to compare yet.');
    const max = Math.max(...(w.items || []).map((i) => Math.abs(i.value)), 1e-9);
    (w.items || []).forEach((i) => {
      const r = el('div', 'barrow');
      const bar = el('i');
      bar.style.setProperty('--pct', `${Math.round((Math.abs(i.value) / max) * 100)}%`);
      if (toneColor[i.status]) bar.style.setProperty('--bar', toneColor[i.status]);
      r.append(el('span', '', i.label), bar, el('b', '', `${i.value}${w.unit ? ' ' + w.unit : ''}`));
      n.append(r);
    });
  } else if (w.type === 'image') {
    const img = el('img');
    Object.assign(img, { src: w.url, alt: w.title || '', referrerPolicy: 'no-referrer', loading: 'lazy' });
    n.append(img);
    if (w.caption) n.append(el('div', 'caption', w.caption));
  } else if (w.type === 'form') {
    const form = el('form', 'form');
    const inputs = (w.fields || []).map((f) => { const i = fieldInput(f); const l = el('label'); l.append(f.label, i); form.append(l); return [f.name, i]; });
    const send = el('button', 'btn primary', w.submit);
    send.disabled = !w.action;
    form.append(send);
    form.onsubmit = async (e) => {
      e.preventDefault();
      send.disabled = true;
      const out = await runOp(moduleId, w.action, Object.fromEntries(inputs.map(([name, i]) => [name, i.read()]).filter(([, v]) => v !== undefined && v !== '')));
      send.disabled = false;
      if (out?.ok && !out.waiting) { toast('Done'); form.reset(); document.activeElement?.blur(); }
    };
    n.append(form);
  } else if (w.type === 'log') {
    if ((w.lines || []).length) n.append(el('pre', 'block', w.lines.join('\n'))); else none('Nothing logged yet.');
  } else {
    n.append(el('pre', 'block readme', w.text ?? ''));
  }
  return n;
}
