// Small helpers shared by every part of the dashboard.
import { fire, store } from './store.js';
export const $ = (id) => document.getElementById(id);
export const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
};
export const svg = (tag, attrs = {}) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

// Where the dashboard is, is where everything else is: every address is taken
// from the page's own, so OhJarvis also works under a path of another web
// server (https://example.net/ohjarvis/), with nothing to set.
const here = new URL('.', location.href).href;
export const at = (path) => here + String(path).replace(/^\//, '');

// Every request carries the dashboard's header: the server refuses changes
// that come without it, so a web page elsewhere cannot act through this browser.
export async function request(method, url, body, type = 'application/json') {
  const headers = { 'x-ohjarvis': '1' };
  if (body !== undefined) headers['content-type'] = type;
  return fetch(at(url), { method, headers, body: body === undefined || type !== 'application/json' ? body : JSON.stringify(body) });
}
export async function api(method, url, body) {
  const r = await request(method, url, body);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || r.statusText);
  return d;
}
export const post = (url, body) => api('POST', url, body || {});
export const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour12: false });
export const when = (ts) => new Date(ts).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
// A button that cannot be pressed twice while what it started is still running.
export const button = (text, fn, cls = '') => {
  const b = el('button', 'btn ' + cls, text);
  b.type = 'button';
  let busy = false;
  b.onclick = async (e) => {
    if (busy) return;
    busy = true;
    b.classList.add('busy');
    try { await fn(e); } finally { busy = false; b.classList.remove('busy'); }
  };
  return b;
};
// A range input shows how far it is moved by its filled part.
export const fillRange = (r) => r.style.setProperty('--fill', `${((r.value - r.min) / (r.max - r.min || 1)) * 100}%`);
export const card = (title, cls = '') => { const c = el('div', 'card ' + cls); if (title) c.append(el('div', 'title', title)); return c; };
// Something that is not a button but opens on a click: reachable and usable with the keyboard too.
export function clickable(node, fn, label) {
  node.tabIndex = 0;
  node.setAttribute('role', 'link');
  if (label) node.setAttribute('aria-label', label);
  node.onclick = fn;
  node.onkeydown = (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); fn(e); } };
  return node;
}
// Which page is showing: a page finishing something slow draws only if the user is still on it.
export const pageIs = (name) => (location.hash.split('/')[1] || '') === name;

export function toast(text, bad = false) {
  const t = el('div', 'toast' + (bad ? ' bad' : ''), text);
  $('toasts').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 200); }, bad ? 6000 : 2600);
}
// Asks before something that matters, over the page. Answers true or false;
// with a value to correct, the new text, or null when the user changed their mind.
export function ask(title, { detail = '', yes = 'Confirm', danger = false, value } = {}) {
  return new Promise((resolve) => {
    const box = el('dialog', 'ask');
    const text = value === undefined ? null : Object.assign(el('textarea', 'in'), { value });
    const done = (sure) => { box.remove(); resolve(text ? (sure ? text.value : null) : sure); };
    const choice = (label, cls, sure) => { const b = el('button', 'btn ' + cls, label); b.type = 'button'; b.onclick = () => done(sure); return b; };
    const no = choice('Cancel', 'quiet', false);
    const row = el('div', 'actions');
    row.append(no, choice(yes, danger ? 'danger' : 'primary', true));
    box.append(el('h3', '', title));
    if (detail) box.append(el('p', '', detail));
    if (text) { text.setAttribute('aria-label', title); text.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); done(true); } }; box.append(text); }
    box.append(row);
    box.setAttribute('aria-label', title);
    box.oncancel = (e) => { e.preventDefault(); done(false); };                // the Escape key
    box.onpointerdown = (e) => { if (e.target === box) { const r = box.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) done(false); } };
    document.body.append(box);
    box.showModal();
    // The answer that changes nothing has the focus, so a stray Enter deletes nothing.
    if (text) text.select(); else if (danger) no.focus(); else row.lastChild.focus();
  });
}
export const oops = (e) => toast(e.message || String(e), true);

// A colour and two letters for an app, from its id and name. The colours are told
// apart by every kind of colour vision, and stay away from the red and green of
// states. Two apps share one only when there are more apps than colours.
const TINTS = ['#2ea8ee', '#ada10d', '#db71c4', '#1cab83', '#8471e2'];
export function tint(id) {
  const used = [];
  for (const app of [...new Set([...store.modules.map((m) => m.id), id])].sort()) {
    let i = 0;
    for (const c of app) i = (i * 31 + c.charCodeAt(0)) % 997;
    i %= TINTS.length;
    if (used.length === TINTS.length) used.length = 0;      // every colour is taken: start again
    while (used.includes(i)) i = (i + 1) % TINTS.length;
    if (app === id) return TINTS[i];
    used.push(i);
  }
}
const initials = (name) => name.split(/[\s-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
export function glyph(m) { const g = el('div', 'glyph', initials(m.name)); g.style.setProperty('--tint', tint(m.id)); g.setAttribute('aria-hidden', 'true'); return g; }

// ---- drawing a page ------------------------------------------------------------
// Pages are redrawn whenever data arrives. paint() puts the new nodes in place
// but leaves alone whatever did not change and whatever the user is typing in,
// so a refresh is invisible. Layout containers are walked into; everything else
// (a card, a tile, a banner) is one unit, kept or replaced whole, because its
// handlers belong to its own nodes.
const LAYOUT = ['widgets', 'columns', 'grid', 'items', 'needs', 'devices'];
// A unit holding a control with a state of its own is always renewed, so it never shows or sends a stale state.
const LIVE = 'input, select, textarea, iframe, .switch';
const isLayout = (n) => n.tagName === 'DIV' && (!n.className || LAYOUT.some((c) => n.classList.contains(c)));
const typingIn = (n) => { const a = document.activeElement; return n.contains(a) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName) && a.type !== 'range'; };
const live = (n) => n.matches(LIVE) || !!n.querySelector(LIVE);
// A unit that looks the same is kept, but takes the new handlers: they may act on newer data.
// So a handler finds its own node with e.currentTarget, never by holding on to it.
const HANDLERS = ['onclick', 'onkeydown', 'onchange', 'oninput', 'onsubmit'];
function adopt(cur, next) {
  for (const h of HANDLERS) if (cur[h] !== next[h]) cur[h] = next[h];
  for (let i = 0; i < cur.children.length; i++) adopt(cur.children[i], next.children[i]);
}

function sync(parent, nodes) {
  const old = [...parent.childNodes];
  nodes.forEach((next, i) => {
    const cur = old[i];
    if (!cur) return parent.append(next);
    if (cur.nodeType !== 1 || next.nodeType !== 1) { if (!cur.isEqualNode(next)) cur.replaceWith(next); return; }
    if (isLayout(cur) && isLayout(next) && cur.className === next.className) return sync(cur, [...next.childNodes]);
    if (typingIn(cur)) return;
    if (cur.isEqualNode(next) && !live(next)) return adopt(cur, next);
    // Keep the keyboard focus where it was when its unit is renewed.
    const focused = cur.contains(document.activeElement) && document.activeElement !== document.body;
    cur.replaceWith(next);
    if (focused) (next.matches('[tabindex], button') ? next : next.querySelector('[tabindex], button'))?.focus({ preventScroll: true });
  });
  old.slice(nodes.length).forEach((n) => n.remove());
}

// While a finger or the mouse is down, or a control the user just used is still
// being carried out, nothing moves: the page is redrawn right after, with fresh data.
let down = false;
let late = false;
let holding = 0;
let holdTimer = null;
const redraw = (ms) => setTimeout(() => fire('repaint'), ms);
const release = () => { down = false; if (late && !holding) { late = false; redraw(80); } };
export function hold() {
  holding++;
  // Never frozen for good: an answer that does not come lets go after 20 seconds.
  clearTimeout(holdTimer);
  holdTimer = setTimeout(() => { holding = 0; late = false; redraw(0); }, 20000);
  let done = false;
  return () => { if (done) return; done = true; holding = Math.max(0, holding - 1); late = false; redraw(300); };
}
addEventListener('pointerdown', () => { down = true; }, true);
addEventListener('pointerup', release, true);
addEventListener('pointercancel', release, true);

let settle = null;
export function paint(root, ...nodes) {
  if (down || holding) { late = true; return; }
  sync(root, nodes);
  if (root.classList.contains('entering')) { clearTimeout(settle); settle = setTimeout(() => root.classList.remove('entering'), 600); }
}
// A new page: start from nothing, and let it rise in once.
export function enter(root) {
  down = false;
  holding = 0;
  late = false;
  root.replaceChildren();
  root.classList.add('entering');
}
