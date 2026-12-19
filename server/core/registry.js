// Which apps exist and what state they are in.
// An app (a "module" in code) is a folder under apps/ with a module.json.
// Host-specific facts (port, token, desired state, what the user allowed) live
// in data/state.json, never in the app, so an app stays portable.
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { config } from './config.js';
import { runner } from './runner.js';
import { loadSettings } from '../runtime/settings.js';
import { readJson, writeJson, exists, publish } from './util.js';
import { required, describe } from './permissions.js';
import { problemsOf } from './contract.js';

const stateFile = path.join(config.dataDir, 'state.json');
let state = { modules: {} };
// id -> { status, error, building, pausing, manifest, widgets, startedAt, setup, check, crashes }
const live = new Map();

export async function loadState() {
  let saved = {};
  try {
    saved = JSON.parse(await fs.readFile(stateFile, 'utf8'));
  } catch (e) {
    // Starting from nothing would forget what the user allowed and which apps still need a review.
    if (e.code !== 'ENOENT') throw new Error(`${stateFile} cannot be read (${e.message}). Repair it, or remove it to start afresh (every app then asks for its permissions again).`);
  }
  state = { modules: {}, ...saved };
  delete state.assistantSession;   // older state files
  for (const id of Object.keys(state.modules)) if (!(await moduleExists(id))) delete state.modules[id];   // apps removed by hand
}
// Saves are chained, so two never interleave.
let saving = Promise.resolve();
export const saveState = () => (saving = saving.then(() => writeJson(stateFile, state), () => writeJson(stateFile, state)));
export const getState = () => state;

export const moduleDir = (id) => path.join(config.appsDir, id);
export const validId = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(id);
export const moduleExists = async (id) => validId(id) && exists(path.join(moduleDir(id), 'module.json'));

// An app's version is one whole number, raised by one each time OhJarvis changes the app.
// Older apps carried "x.y.z": that reads as its first part that is not zero.
export function versionOf(meta) {
  const v = meta?.version;
  if (Number.isInteger(v) && v > 0) return v;
  return String(v ?? '').match(/\d+/g)?.map(Number).find((n) => n > 0) || 1;
}

// What is wrong with a module.json, or null. The builder gets this back to fix it.
export function metaProblem(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return 'it must be a JSON object';
  for (const key of ['permissions', 'connectors', 'modules']) {
    if (meta[key] !== undefined && !(Array.isArray(meta[key]) && meta[key].every((x) => typeof x === 'string'))) return `"${key}" must be a list of names`;
  }
  for (const key of ['settings', 'events']) {
    if (meta[key] !== undefined && (typeof meta[key] !== 'object' || meta[key] === null || Array.isArray(meta[key]))) return `"${key}" must be an object`;
  }
  for (const [name, spec] of Object.entries(meta.settings || {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return `the setting "${name}" needs a name made of letters, digits and _`;
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return `the setting "${name}" must be an object`;
  }
  return null;
}

// module.json as the core uses it: whatever an app wrote, the shape is known.
const names = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const object = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
function normalise(meta) {
  const m = object(meta);
  return {
    ...m,
    name: typeof m.name === 'string' ? m.name : String(m.id ?? ''),
    description: typeof m.description === 'string' ? m.description : '',
    permissions: names(m.permissions),
    connectors: names(m.connectors),
    modules: names(m.modules),
    events: object(m.events),
    settings: Object.fromEntries(Object.entries(object(m.settings)).filter(([, spec]) => spec && typeof spec === 'object' && !Array.isArray(spec))),
  };
}
export const readMeta = async (id) => normalise(await readJson(path.join(moduleDir(id), 'module.json')));

export async function listIds() {
  const entries = await fs.readdir(config.appsDir, { withFileTypes: true }).catch(() => []);
  const ids = [];
  for (const e of entries) if (e.isDirectory() && (await moduleExists(e.name))) ids.push(e.name);
  return ids.sort();
}

// The saved state of one app, created on first use. Read paths use peek().
export function slot(id) {
  state.modules[id] ||= { port: null, token: crypto.randomBytes(24).toString('hex'), desired: 'stopped', granted: [] };
  return state.modules[id];
}
const peek = (id) => state.modules[id] || {};

// ---- permissions ---------------------------------------------------------------
// What still has to be allowed before the app may start.
export const pendingOf = (id, meta) => required(meta).filter((p) => !(peek(id).granted || []).includes(p));
export const allowed = (id, key) => (peek(id).granted || []).includes(key);
// Whether app `id` may reach app `target` (call it, or receive its events):
// it lists the target, or "*", under "modules", and the user allowed that.
export const mayReach = (id, meta, target) => meta.modules.some((k) => (k === target || k === '*') && allowed(id, `module:${k}`));
export function liveOf(id) {
  if (!live.has(id)) live.set(id, { status: 'stopped' });
  return live.get(id);
}
export function forget(id) {
  live.delete(id);
  delete state.modules[id];
}
export function moduleByToken(token) {
  return (token && Object.keys(state.modules).find((id) => state.modules[id].token === token)) || null;
}
// Refuses while the app is being built, reviewed, saved or restored.
export function assertIdle(id) {
  const l = liveOf(id);
  if (l.building || l.pausing) throw new Error(`"${id}" is busy (${l.building || 'saving a copy'}). Try again when it is done.`);
}

const portFree = (port) => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(false));
  s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
});
// A port for an app: its own if still free, otherwise the first free one.
export async function portFor(id) {
  const s = slot(id);
  if (s.port && (await portFree(s.port))) return s.port;
  const taken = new Set([config.port, config.tlsPort, ...Object.values(state.modules).map((m) => m.port)]);
  for (let p = config.modulePortBase; p < config.modulePortBase + 1000; p++) {
    if (!taken.has(p) && (await portFree(p))) return (s.port = p);
  }
  throw new Error('no free port for the app');
}

export async function callModule(id, pathname, { method = 'GET', body, timeout = 4000 } = {}) {
  const s = peek(id);
  if (!s.port) throw new Error(`"${id}" is not running`);
  const res = await fetch(`http://127.0.0.1:${s.port}${pathname}`, {
    method,
    headers: { authorization: `Bearer ${s.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  return res.json();
}

// An app is usable when it is running, or running but waiting for settings.
export const isUp = (status) => status === 'running' || status === 'setup';

// Bring the live view of one app up to date. Refreshes of one app run one after
// the other, so an older answer never overwrites a newer one.
export function refresh(id) {
  const l = liveOf(id);
  l.refreshing = (l.refreshing || Promise.resolve()).then(() => readLive(id)).catch(() => l);
  return l.refreshing;
}
async function readLive(id) {
  const l = liveOf(id);
  if (l.status === 'starting' || l.pausing) return l;
  if (!runner.isRunning(id)) {
    const crashed = peek(id).desired === 'running';
    l.status = crashed ? 'error' : 'stopped';
    l.error = crashed ? `The app stopped unexpectedly.\n${runner.logs(id).slice(-1500)}` : null;
    l.widgets = [];
    l.setup = [];
    l.startedAt = null;
    return l;
  }
  try {
    const health = await callModule(id, '/health', { timeout: 2000 });
    l.startedAt ||= Math.round((Date.now() - health.uptime * 1000) / 60000) * 60000;   // to the minute: it must not change on every refresh
    if (!health.ok) {
      l.status = 'error';
      l.error = health.error || 'the app failed to load';
      return l;
    }
    const [manifest, dash] = await Promise.all([callModule(id, '/manifest'), callModule(id, '/dashboard', { timeout: 8000 })]);
    l.setup = health.setup || [];
    l.status = l.setup.length ? 'setup' : 'running';
    l.error = dash.error ? `dashboard.js: ${dash.error}` : null;
    l.manifest = manifest;
    l.widgets = Array.isArray(dash.widgets) ? dash.widgets : [];
  } catch (e) {
    l.status = 'error';
    l.error = `The app does not answer: ${e.message}`;
  }
  return l;
}

export async function view(id) {
  const meta = await readMeta(id).catch(() => null);
  const l = liveOf(id);
  const s = peek(id);
  const up = isUp(l.status);
  return {
    id,
    name: meta?.name || id,
    description: meta ? meta.description : 'module.json is unreadable',
    version: meta ? versionOf(meta) : null,
    connectors: meta?.connectors || [],
    emits: meta?.events || {},                   // events this app announces: { name: description }
    rules: l.building ? [] : await problemsOf(moduleDir(id), id),   // where it departs from the app rules; empty when it follows them
    foreign: !!s.foreign,                        // came from outside and is not approved yet
    permissions: meta ? required(meta).map((key) => ({ key, text: describe(key), granted: allowed(id, key) })) : [],
    review: s.review || null,
    asking: s.asking?.questions || null,         // the builder waits for an answer
    check: up ? l.check || null : null,          // last live check of the outside system
    screen: up && !!l.manifest?.screen,
    events: up ? l.manifest?.events || [] : [],
    webhooks: up ? l.manifest?.webhooks || [] : [],
    tasks: up ? l.manifest?.tasks || [] : [],
    status: !up && l.status === 'stopped' && meta && (s.foreign || pendingOf(id, meta).length) ? 'approval' : l.status,
    building: l.building || null,
    error: l.error || null,
    started: up ? l.startedAt || null : null,
    setup: up ? l.setup || [] : [],
    settings: meta ? loadSettings(moduleDir(id), meta).view : [],
    operations: up ? l.manifest?.operations || [] : [],
    widgets: l.status === 'running' ? l.widgets || [] : [],
  };
}

// Every app; one that cannot be read shows as broken instead of hiding the others.
export async function viewAll() {
  return Promise.all((await listIds()).map((id) => view(id).catch((e) => ({
    id, name: id, description: '', status: 'error', error: e.message, permissions: [], settings: [], setup: [], operations: [], widgets: [], rules: [],
    connectors: [], emits: {}, events: [], webhooks: [], tasks: [], foreign: !!peek(id).foreign,
  }))));
}

let last = '';
let refreshing = null;
// Brings every app up to date and tells the dashboards if anything changed. One pass at a time.
export function refreshAll() {
  refreshing ||= (async () => {
    try {
      await Promise.all((await listIds()).map((id) => refresh(id)));
      const apps = await viewAll();
      const now = JSON.stringify(apps);
      if (now !== last) { last = now; publish('modules', apps); }
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}
export async function announce() {
  const apps = await viewAll();
  last = JSON.stringify(apps);
  publish('modules', apps);
}
