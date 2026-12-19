#!/usr/bin/env node
// Stands in for a browser during tests: just enough of a page to run the
// dashboard's own code (core/ui/js) on what a server really answers, and to
// read back the text each page would show.
//   node test/fake-page.js http://127.0.0.1:7790
// Prints one JSON line: { pages: { name: text }, problems: [] }.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const UI = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'ui', 'js')).href + '/';
const BASE = process.argv[2];
class Text { constructor(t) { this.nodeType = 3; this.textContent = String(t); } isEqualNode() { return false; } remove() {} get outer() { return this.textContent; } }
class El {
  constructor(tag) { this.nodeType = 1; this.tagName = tag.toUpperCase(); this.childNodes = []; this.className = ''; this.attrs = {}; this.dataset = {}; this.hidden = false; this.value = '';
    const style = { setProperty(k, v) { style[k] = v; }, cssText: '' }; this.style = style;
    const self = this;
    this.classList = { contains: (c) => self.className.split(/\s+/).includes(c), add: (c) => { self.className += ' ' + c; }, remove: (c) => { self.className = self.className.split(/\s+/).filter((x) => x !== c).join(' '); }, toggle: (c, on) => { self.classList.remove(c); if (on) self.classList.add(c); } }; }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes.at(-1) || null; }
  append(...nodes) { for (const n of nodes) { if (n === undefined || n === null) throw new Error(`append(${n}) in <${this.tagName} class="${this.className}">`); const node = typeof n === 'object' ? n : new Text(n); node.parent = this; this.childNodes.push(node); } }
  appendChild(n) { this.append(n); return n; } prepend(n) { n.parent = this; this.childNodes.unshift(n); }
  replaceChildren(...nodes) { this.childNodes = []; this.append(...nodes); }
  replaceWith(n) { const p = this.parent; if (p) { p.childNodes[p.childNodes.indexOf(this)] = n; n.parent = p; } }
  remove() { const p = this.parent; if (p) p.childNodes = p.childNodes.filter((x) => x !== this); }
  set textContent(t) { this.childNodes = t === '' || t === undefined || t === null ? [] : [new Text(t)]; }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  set innerHTML(t) { this.childNodes = []; } get innerHTML() { return ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; } removeAttribute(k) { delete this.attrs[k]; } hasAttribute(k) { return k in this.attrs; }
  isEqualNode() { return false; } contains(n) { return n === this || this.childNodes.some((c) => c.contains?.(n)); }
  matches() { return false; } querySelector() { return null; } querySelectorAll() { return []; } closest() { return null; }
  addEventListener() {} removeEventListener() {} focus() {} blur() {} click() { this.onclick?.({ currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
  get childElementCount() { return this.children.length; }
  scrollIntoView() {} getBoundingClientRect() { return { width: 300, height: 100, top: 0, left: 0 }; } getContext() { return new Proxy({}, { get: () => () => ({}) }); }
  get offsetHeight() { return 100; } get scrollHeight() { return 100; } get clientWidth() { return 1200; }
  // What a person would read, one block per line, with the kind of control in brackets.
  get outer() {
    const kids = this.childNodes.map((n) => n.outer).filter(Boolean);
    const tag = this.tagName === 'INPUT' ? `[${this.type || 'text'}${this.disabled ? ' disabled' : ''}: ${this.value}${this.placeholder ? ' | ' + this.placeholder : ''}]`
      : this.tagName === 'BUTTON' ? `[${this.classList.contains('switch') ? 'switch ' + this.attrs['aria-pressed'] : 'button'}${this.disabled ? ' disabled' : ''}: ${kids.join(' ')}]`
      : this.tagName === 'SELECT' ? `[select: ${this.value}]` : this.tagName === 'SVG' || this.tagName === 'svg'.toUpperCase() ? '[drawing]' : null;
    if (tag) return tag;
    const block = ['DIV', 'P', 'H2', 'H3', 'H4', 'H5', 'TR', 'LI', 'NAV', 'PRE', 'FORM', 'LABEL', 'UL', 'TABLE'].includes(this.tagName);
    return block ? kids.join(this.classList.contains('card') || this.classList.contains('widgets') || !this.className ? '\n' : '  ') : kids.join(' ');
  }
}
const byId = new Map();
globalThis.document = { createElement: (t) => new El(t), createElementNS: (_, t) => new El(t), createTextNode: (t) => new Text(t), getElementById: (id) => { if (!byId.has(id)) byId.set(id, new El('div')); return byId.get(id); },
  activeElement: null, body: new El('body'), documentElement: new El('html'), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible', hidden: false, title: '' };
globalThis.window = globalThis; globalThis.addEventListener = () => {}; globalThis.removeEventListener = () => {};
globalThis.location = { hash: '#/', href: BASE + '/', protocol: 'http:', host: new URL(BASE).host, hostname: new URL(BASE).hostname, origin: BASE };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.Option = function Option(text, value) { const o = new El('option'); o.textContent = text; o.value = value; return o; };
globalThis.Node = El; globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.requestAnimationFrame = () => 0; globalThis.cancelAnimationFrame = () => {};
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => realFetch(String(url).startsWith('/') ? BASE + url : url, opts);
const problems = [];
const pages = {};
process.on('unhandledRejection', (e) => problems.push('unhandled: ' + (e?.stack || e)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const keep = (name, text) => {
  pages[name] = text;
  if (!text.trim()) problems.push(`${name}: nothing is drawn`);
  const odd = text.match(/.{0,40}(undefined|NaN|\[object).{0,40}/);
  if (odd) problems.push(`${name} shows: ${odd[0]}`);
};

const { store } = await import(UI + 'store.js');
const app = await import(UI + 'app.js');
const home = await import(UI + 'home.js');
const { widgetNode } = await import(UI + 'widgets.js');
const state = await (await realFetch(BASE + '/api/state')).json();
Object.assign(store, { modules: state.modules, system: state.system, automations: state.automations, feed: state.feed });
const view = document.getElementById('view');

for (const m of state.modules) {
  for (const tab of ['', 'abilities', 'settings', 'history', 'about']) {
    const name = `${m.id}/${tab || 'overview'}`;
    location.hash = `#/app/${m.id}${tab ? '/' + tab : ''}`;
    try { app.render(view, [m.id]); await wait(500); keep(name, view.outer); } catch (e) { problems.push(`${name}: ${e.stack}`); }
    app.leave();
  }
}
location.hash = '#/';
try { home.render(view, []); await wait(200); keep('home', view.outer); } catch (e) { problems.push(`home: ${e.stack}`); }
const { memory } = await import(UI + 'memory.js');
location.hash = '#/memory';
view.replaceChildren();
try { memory.render(view, []); await wait(500); keep('memory', view.outer); } catch (e) { problems.push(`memory: ${e.stack}`); }
const { system } = await import(UI + 'system.js');
location.hash = '#/system';
view.replaceChildren();
try { system.render(view); await wait(200); keep('system', view.outer); } catch (e) { problems.push(`system: ${e.stack}`); }

// What an app may hand over on a bad day: nothing yet, and controls with nothing to act on.
const bare = [{ type: 'chart', title: 'Temperature', unit: '°C', points: [{ t: '12:00', v: 3 }] }, { type: 'table', title: 'Checks', columns: ['When', 'Site'], rows: [] }, { type: 'list', title: 'Sites', items: [] },
  { type: 'bars', title: 'Speed', items: [] }, { type: 'log', title: 'Log', lines: [] }, { type: 'stat', label: 'Sites up', value: '–', status: 'off' }, { type: 'gauge', label: 'Disk', value: 0, min: 0, max: 100 },
  { type: 'controls', title: 'Lights', items: [{ type: 'toggle', label: 'kitchen', on: true }, { type: 'button', label: 'Check now' }, { type: 'slider', label: 'Volume', min: 0, max: 10, step: 1, value: 3 }, { type: 'select', label: 'Mode', value: 'a', options: ['a', 'b'] }] },
  { type: 'form', title: 'Watch a site', submit: 'Watch', fields: [{ name: 'url', label: 'Address', type: 'text', value: '', options: [] }] }, { type: 'text', title: 'Note', text: '' }, { type: 'image', title: 'Camera', url: 'data:image/png;base64,AA==', caption: '' }];
try { keep('bare widgets', bare.map((w) => widgetNode(w, 'x').outer).join('\n')); } catch (e) { problems.push(`bare widgets: ${e.stack}`); }

console.log(JSON.stringify({ pages, problems }));
process.exit(0);
