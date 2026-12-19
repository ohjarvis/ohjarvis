#!/usr/bin/env node
// OhJarvis app framework. One copy, shared by every app (a "module" in code).
//
// A module is only a folder of fixed files; this host is the engine that turns
// them into a running service:
//   module.json        identity and declared settings
//   config/            setting values (settings.json) and secrets (secrets.env)
//   storage/*.sql      numbered migrations, applied once each to data/module.db
//   operations.js      what the user can ask for
//   dashboard.js       what the user can watch            (optional)
//   tasks.js           background work                    (optional)
//   events.js          reactions to other modules' events (optional)
//   webhooks.js        calls received from outside        (optional)
//   health.js          live check of the outside system   (optional)
//   screen/            its own interactive screen         (optional)
//   tests.js           checks run before every deploy
//
// It serves the module contract to the core over HTTP:
//   GET /health /manifest /dashboard /activity /logs /check
//   POST /op/<name> /event /webhook/<name>
//
// Every app runs on this one host, so every app lives by the same rules: what
// it may reach (its own folder, its database, the network, and OhJarvis only
// through the `jarvis` object), and how its dashboard is shaped (design.js).
import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import Module, { registerHooks, syncBuiltinESMExports } from 'node:module';
import { DatabaseSync, constants as SQL } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { loadSettings } from './settings.js';
import { normalise, lintDashboard, lintOperations } from './design.js';

// Test mode: load the module on an empty database, run tests.js, print the
// results and exit. Nothing leaves the process: no network, no calls to the core.
const TEST = process.env.JARVIS_TEST === '1';
const testSent = [];
const testEmitted = new Set();   // every event name announced during the tests
let fetchStub = null;
const MODULE_DIR = path.resolve(process.env.MODULE_DIR);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(MODULE_DIR, 'data'));
const PORT = Number(process.env.PORT);
const CORE = process.env.CORE_URL ? new URL(process.env.CORE_URL) : null;
const CORE_PORTS = new Set((process.env.CORE_PORTS || '').split(',').map(Number).filter(Boolean));
const TOKEN = process.env.MODULE_TOKEN || '';
const started = Date.now();
// What the core handed this process is the framework's, not the app's.
for (const key of ['MODULE_TOKEN', 'CORE_URL', 'CORE_PORTS']) delete process.env[key];

const meta = JSON.parse(fs.readFileSync(path.join(MODULE_DIR, 'module.json'), 'utf8'));
const settings = loadSettings(MODULE_DIR, meta, { stored: !TEST });   // tests never see this home's values

// ---- logs -----------------------------------------------------------------
const logs = [];
function log(...parts) {
  const text = parts.map((p) => (typeof p === 'string' ? p : p instanceof Error ? p.stack || p.message : JSON.stringify(p))).join(' ');
  logs.push({ ts: new Date().toISOString(), text });
  if (logs.length > 300) logs.shift();
  console.log(text);
}

// ---- storage ----------------------------------------------------------------
// node:sqlite does not obey Node's permission model: it can open any file. So
// app code reaches its database only through jarvis.db (prepare and exec), on a
// connection that may not attach other files, and cannot load node:sqlite itself.
const db = new DatabaseSync(path.join(DATA_DIR, 'module.db'));
db.setAuthorizer((action) => (action === SQL.SQLITE_ATTACH || action === SQL.SQLITE_DETACH ? SQL.SQLITE_DENY : SQL.SQLITE_OK));
const appDb = Object.freeze({ prepare: (sql) => db.prepare(sql), exec: (sql) => db.exec(sql) });
const refuse = (what) => () => { throw new Error(`${what} is not available to apps`); };
const SQLITE = /^(node:)?sqlite$/;
registerHooks({
  resolve(specifier, context, next) {
    if (SQLITE.test(specifier)) throw new Error('node:sqlite is not available to apps: use jarvis.db');
    return next(specifier, context);
  },
});
Module.registerHooks = refuse('module.registerHooks');   // or an app could undo the hook above
Module.register = refuse('module.register');
syncBuiltinESMExports();
const builtin = process.getBuiltinModule.bind(process);
process.getBuiltinModule = (id) => (SQLITE.test(id) ? refuse('node:sqlite')() : builtin(id));
process.kill = refuse('process.kill');
process._kill = refuse('process.kill');

// ---- network ------------------------------------------------------------------
// An app may use the network, with two exceptions that would let it out of its
// lane on this machine:
//  - OhJarvis's own address. Without this an app could use the dashboard's API
//    like the user does (allow itself permissions, talk to Jarvis, change other
//    apps). An app reaches OhJarvis through `jarvis` only, which the gateway
//    checks against what the user allowed.
//  - local sockets (files), which lead to system services of this machine.
// Every TCP and TLS connection of this process (fetch, http, packages) is made
// by net.Socket's connect, so that is where it is checked.
const rawConnect = net.Socket.prototype.connect;
let ownAddresses = new Set();
let ownAddressesAt = 0;
function isThisMachine(address) {
  const a = String(address).replace(/^::ffff:/i, '').replace(/%.*$/, '');
  if (a.startsWith('127.') || a === '::1' || a === '0.0.0.0' || a === '::') return true;
  if (Date.now() - ownAddressesAt > 60000) {
    ownAddresses = new Set(Object.values(os.networkInterfaces()).flat().map((i) => i?.address));
    ownAddressesAt = Date.now();
  }
  return ownAddresses.has(a);
}
const denied = (what) => Object.assign(new Error(what), { code: 'ERR_ACCESS_DENIED' });
const NOT_OHJARVIS = "apps reach Oh'Jarvis through the jarvis object, not through its address";
net.Socket.prototype.connect = function connect(...args) {
  const packed = Array.isArray(args[0]);            // net.connect and tls.connect pass [options, callback]
  const first = packed ? args[0][0] : args[0];
  let options;
  if (first && typeof first === 'object') options = first;
  else if (typeof first === 'string' && Number.isNaN(Number(first))) options = { path: first };
  else options = { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
  const stop = (why) => { process.nextTick(() => this.destroy(denied(why))); return this; };
  if (options.path) return stop('apps cannot open local sockets');
  if (!CORE_PORTS.has(Number(options.port))) return rawConnect.apply(this, args);
  const host = options.host || 'localhost';
  if (net.isIP(host)) return isThisMachine(host) ? stop(NOT_OHJARVIS) : rawConnect.apply(this, args);
  // A name: it is checked once it is known which address it stands for.
  const lookup = options.lookup || dns.lookup;
  const guarded = {
    ...options,
    host,
    lookup: (name, opts, done) => lookup(name, opts, (err, address, family) => {
      const found = Array.isArray(address) ? address.map((a) => a.address) : [address];
      if (!err && found.some(isThisMachine)) return done(denied(NOT_OHJARVIS));
      done(err, address, family);
    }),
  };
  if (packed) { args[0][0] = guarded; return rawConnect.apply(this, args); }
  const callback = args.find((a) => typeof a === 'function');
  return rawConnect.call(this, guarded, callback);
};
// The framework's own line to the core.
const coreAgent = new http.Agent({ keepAlive: true });
coreAgent.createConnection = (options) => { const socket = new net.Socket(options); rawConnect.call(socket, options); return socket; };
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS _jarvis_migrations (name TEXT PRIMARY KEY, applied_at TEXT);
  CREATE TABLE IF NOT EXISTS _jarvis_kv (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS _jarvis_activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, operation TEXT,
    params TEXT, ok INTEGER, result TEXT, ms INTEGER);
`);

function migrate() {
  const dir = path.join(MODULE_DIR, 'storage');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort() : [];
  const done = new Set(db.prepare('SELECT name FROM _jarvis_migrations').all().map((r) => r.name));
  for (const file of files) {
    if (done.has(file)) continue;
    db.exec('BEGIN');
    try {
      db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
      db.prepare('INSERT INTO _jarvis_migrations (name, applied_at) VALUES (?, ?)').run(file, new Date().toISOString());
      db.exec('COMMIT');
      log(`storage: applied ${file}`);
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`storage/${file}: ${e.message}`);
    }
  }
}

const kvGet = db.prepare('SELECT value FROM _jarvis_kv WHERE key = ?');
const kvSet = db.prepare('INSERT INTO _jarvis_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
const actAdd = db.prepare('INSERT INTO _jarvis_activity (ts, operation, params, ok, result, ms) VALUES (?, ?, ?, ?, ?, ?)');
const actList = db.prepare('SELECT ts, operation, params, ok, result, ms FROM _jarvis_activity ORDER BY id DESC LIMIT ?');
const actTrim = db.prepare('DELETE FROM _jarvis_activity WHERE id <= (SELECT MAX(id) FROM _jarvis_activity) - 1000');

// ---- calls back to the core (gateway: notify, events, calls, discovery, connectors, AI) ----
function core(pathname, body) {
  if (TEST) {
    const kind = pathname.split('/')[2];
    if (kind === 'event') testEmitted.add(String(body.event));
    testSent.push({ kind, ...body });
    return Promise.resolve(pathname.endsWith('/discover') ? [] : null);
  }
  if (!CORE) return Promise.reject(new Error("this module is not attached to an Oh'Jarvis core"));
  return new Promise((resolve, reject) => {
    const req = http.request({
      agent: coreAgent, host: CORE.hostname.replace(/^\[|\]$/g, ''), port: CORE.port, path: pathname, method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let data = {};
        try { data = JSON.parse(text); } catch { /* not JSON: judged by the status */ }
        if (res.statusCode >= 300 || data.ok === false) reject(new Error(data.error || `core answered ${res.statusCode}`));
        else resolve(data.result);
      });
    });
    req.on('error', (e) => reject(new Error(`Oh'Jarvis does not answer: ${e.message}`)));
    req.end(JSON.stringify(body));
  });
}

// ---- the app's door to the outside ------------------------------------------------
// One answer shape for every HTTP call an app makes: read whole, with the time it took.
const RESPONSE = Symbol('response');
const hostOf = (url) => { try { return new URL(url).host; } catch { return String(url).slice(0, 60); } };
function answer(status, headers, bytes, ms) {
  let text;
  const body = () => (text ??= new TextDecoder().decode(bytes));
  return { ok: status >= 200 && status < 300, status, ms, headers, text: body, json: () => JSON.parse(body()), bytes: () => bytes };
}
const WHY = {
  ENOTFOUND: 'address not found', EAI_AGAIN: 'address not found', ECONNREFUSED: 'connection refused',
  ECONNRESET: 'connection closed unexpectedly', UND_ERR_SOCKET: 'connection closed unexpectedly',
  ETIMEDOUT: 'no answer in time', UND_ERR_CONNECT_TIMEOUT: 'no answer in time', UND_ERR_HEADERS_TIMEOUT: 'no answer in time',
  EHOSTUNREACH: 'not reachable from here', ENETUNREACH: 'not reachable from here',
};
function unreachable(url, e) {
  const code = e.cause?.code || e.code || '';
  const why = e.name === 'TimeoutError' || e.name === 'AbortError' ? 'no answer in time'
    : code === 'ERR_ACCESS_DENIED' ? e.cause?.message || e.message
    : WHY[code] || (/CERT|SSL|TLS/i.test(code) ? `security certificate problem (${code})` : String(e.cause?.message || e.message).slice(0, 200));
  return new Error(`could not reach ${hostOf(url)}: ${why}`);
}
const toBytes = (v) => (v === undefined || v === null ? new Uint8Array() : v instanceof Uint8Array ? v : new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v)));
async function request(url, { method = 'GET', headers = {}, body, timeout = 15000 } = {}) {
  if (TEST) {
    if (!fetchStub) throw new Error('tests must not use the network: call t.stubFetch(...) first');
    const out = await fetchStub(String(url), { method, headers, body });
    return out?.[RESPONSE] ? answer(out.status, out.headers, toBytes(out.body), 0) : answer(200, {}, toBytes(out), 0);
  }
  const plain = body === undefined || typeof body === 'string' || body instanceof Uint8Array;
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      method,
      headers: { ...(plain ? {} : { 'content-type': 'application/json' }), ...headers },
      body: plain ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(Math.min(Math.max(Number(timeout) || 15000, 100), 120000)),
    });
    const bytes = new Uint8Array(await res.arrayBuffer());
    return answer(res.status, Object.fromEntries(res.headers), bytes, Math.round(performance.now() - t0));
  } catch (e) {
    throw unreachable(url, e);
  }
}

// ---- what module code receives ------------------------------------------------
const jarvis = {
  id: meta.id,
  settings: settings.values,
  db: appDb,
  dataDir: DATA_DIR,
  log,
  state: {
    get(key, fallback = null) { const r = kvGet.get(key); return r ? JSON.parse(r.value) : fallback; },
    set(key, value) { kvSet.run(key, JSON.stringify(value)); },
  },
  connector(name) {
    return { call: (tool, args = {}) => core(`/gateway/connectors/${encodeURIComponent(name)}/call`, { tool, args }) };
  },
  ai(prompt) { return core('/gateway/ai', { prompt }); },
  // Tell the user something on your own initiative (shown and spoken by Jarvis).
  notify(text, { level = 'info' } = {}) { return core('/gateway/notify', { text, level }).catch((e) => log('notify failed:', e.message)); },
  // Run an operation of another module (listed under "modules" in module.json).
  call(module, operation, params = {}) { return core('/gateway/call', { module, operation, params }); },
  // Announce that something happened. Automations and other modules can react.
  emit(event, data = {}) { return core('/gateway/event', { event, data }).catch((e) => log('emit failed:', e.message)); },
  // Devices found on the home network (needs the "discovery" permission).
  async discover() { return (await core('/gateway/discover', {})) || []; },
  // Any HTTP call: resolves { ok, status, ms, headers, text(), json(), bytes() } whatever the status,
  // and throws a message that says what happened when the address cannot be reached.
  fetch: request,
  // The same for JSON APIs: JSON in and out, and an error unless the answer is 2xx.
  async fetchJson(url, options = {}) {
    const res = await request(url, { ...options, headers: { accept: 'application/json', ...options.headers } });
    const text = res.text();
    if (!res.ok) throw new Error(`${hostOf(url)} answered ${res.status}: ${text.slice(0, 200)}`);
    try { return text ? JSON.parse(text) : null; } catch { return text; }
  },
};

// ---- load the module's fixed files ----------------------------------------------
async function load(file, required) {
  const full = path.join(MODULE_DIR, file);
  if (!fs.existsSync(full)) {
    if (required) throw new Error(`${file} is missing`);
    return null;
  }
  const mod = await import(pathToFileURL(full).href);
  if (mod.default === undefined) throw new Error(`${file} must have a default export`);
  return mod.default;
}

const operations = new Map();
const timers = [];
let tasks = new Map();       // tasks.js: name -> { every, immediate, run }
let dashboardFn = null;
let reactions = new Map();   // events.js: 'module-id/event_name' -> fn
let hooks = new Map();       // webhooks.js: name -> fn
let checkFn = null;          // health.js
// An object of named functions (events.js, webhooks.js) as a Map: only its own entries count.
function named(file, obj) {
  if (!obj || typeof obj !== 'object') throw new Error(`${file} must export an object`);
  for (const [name, fn] of Object.entries(obj)) if (typeof fn !== 'function') throw new Error(`${file}: "${name}" must be a function`);
  return new Map(Object.entries(obj));
}
const MAX_TIMER = 2 ** 31 - 1;   // longer timers fire at once in Node
// Runs a task every `every` seconds, never twice at the same time.
function schedule(name, task) {
  let running = false;
  let last = Date.now();
  const run = async () => {
    if (running) return;
    running = true;
    last = Date.now();
    try { await task.run(jarvis); } catch (e) { log(`task ${name} failed:`, e); } finally { running = false; }
  };
  const ms = task.every * 1000;
  timers.push(ms <= MAX_TIMER ? setInterval(run, ms) : setInterval(() => { if (Date.now() - last >= ms) run(); }, 3600000));
  if (task.immediate) setTimeout(run, 0);
}
const hasScreen = fs.existsSync(path.join(MODULE_DIR, 'screen', 'index.html'));
let loadError = null;
const needsSetup = TEST ? [] : settings.missing;
if (TEST) for (const s of settings.missing) jarvis.settings[s.name] = 'test';

try {
  migrate();
  const ops = await load('operations.js', true);
  for (const [name, op] of Object.entries(ops)) {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`operations.js: "${name}" must be snake_case`);
    if (typeof op.run !== 'function') throw new Error(`operations.js: "${name}" needs a run function`);
    operations.set(name, { name, description: op.description || '', params: op.params || {}, confirm: !!op.confirm, run: op.run });
  }
  dashboardFn = await load('dashboard.js', false);
  if (dashboardFn && typeof dashboardFn !== 'function') throw new Error('dashboard.js must export a function');
  const taskList = (await load('tasks.js', false)) || {};
  if (typeof taskList !== 'object') throw new Error('tasks.js must export an object');
  for (const [name, task] of Object.entries(taskList)) {
    if (typeof task?.run !== 'function') throw new Error(`tasks.js: "${name}" needs a run function`);
    if (!(Number(task.every) >= 1)) throw new Error(`tasks.js: "${name}" needs "every", a number of seconds (at least 1)`);
    tasks.set(name, { every: Number(task.every), immediate: !!task.immediate, run: task.run });
  }
  reactions = named('events.js', (await load('events.js', false)) || {});
  hooks = named('webhooks.js', (await load('webhooks.js', false)) || {});
  checkFn = await load('health.js', false);
  if (checkFn && typeof checkFn !== 'function') throw new Error('health.js must export a function');
  if (!needsSetup.length && !TEST) for (const [name, task] of tasks) schedule(name, task);
  log(needsSetup.length
    ? `app "${meta.id}" is waiting for setup: ${needsSetup.map((s) => s.name).join(', ')}`
    : `app "${meta.id}" ready: ${operations.size} operation(s), ${tasks.size} task(s)`);
} catch (e) {
  loadError = e.stack || String(e);
  log('app failed to load:', e);
}

// ---- operations ---------------------------------------------------------------------
function checkParams(spec, input) {
  const out = {};
  for (const [key, s] of Object.entries(spec)) {
    let v = input[key];
    if (v === undefined || v === null || v === '') {
      if (s.required) throw new Error(`missing parameter "${key}"`);
      if ('default' in s) out[key] = s.default;
      continue;
    }
    if (s.type === 'number' || s.type === 'integer') {
      v = Number(v);
      if (Number.isNaN(v)) throw new Error(`parameter "${key}" must be a number`);
    } else if (s.type === 'boolean' && typeof v === 'string') {
      v = ['true', 'on', 'yes', '1'].includes(v.toLowerCase());
    }
    if (s.enum && !s.enum.includes(v)) throw new Error(`parameter "${key}" must be one of: ${s.enum.join(', ')}`);
    out[key] = v;
  }
  return out;
}

async function runOperation(name, input) {
  const op = operations.get(name);
  if (!op) return { ok: false, error: `unknown operation "${name}"` };
  const t0 = Date.now();
  let out;
  try {
    if (needsSetup.length) throw new Error(`this app needs setup first: ${needsSetup.map((s) => s.name).join(', ')}`);
    const result = await op.run(jarvis, checkParams(op.params, input || {}));
    out = { ok: true, result: result === undefined ? null : result };
  } catch (e) {
    log(`operation ${name} failed:`, e.message || e);
    out = { ok: false, error: e.message || String(e) };
  }
  const shown = JSON.stringify(out.ok ? out.result : out.error) || '';
  actAdd.run(new Date().toISOString(), name, JSON.stringify(input || {}), out.ok ? 1 : 0, shown.slice(0, 500), Date.now() - t0);
  actTrim.run();
  return out;
}

// ---- events, webhooks, live check ------------------------------------------------------
async function react(source, event, data) {
  const fn = reactions.get(`${source}/${event}`) || reactions.get(`${source}/*`) || reactions.get('*');
  if (!fn || needsSetup.length) return;
  try { await fn(jarvis, data ?? {}, { module: source, event }); } catch (e) { log(`reaction to ${source}/${event} failed:`, e.message || e); throw e; }
}
// A webhook handler returns the answer: any value (sent as JSON), or
// { status, headers, body } for full control.
async function receive(name, request) {
  const fn = hooks.get(name);
  if (!fn) return { status: 404, body: { error: `no webhook "${name}"` } };
  if (needsSetup.length) return { status: 503, body: { error: 'this app is not set up yet' } };   // its secrets may be missing
  try {
    const out = await fn(jarvis, request);
    if (out && typeof out === 'object' && ('status' in out || 'body' in out)) return { status: Number(out.status) || 200, headers: out.headers || {}, body: out.body ?? null };
    return { status: 200, body: out ?? { ok: true } };
  } catch (e) {
    log(`webhook ${name} failed:`, e.message || e);
    return { status: 500, body: { error: e.message || String(e) } };
  }
}
async function liveCheck() {
  if (!checkFn) return { ok: true, text: '' };
  if (needsSetup.length) return { ok: false, text: 'waiting for setup' };
  try { return { ok: true, text: clip(await checkFn(jarvis), 300) }; } catch (e) { return { ok: false, text: clip(e.message || String(e), 300) }; }
}

const clip = (v, max) => { const s = v === undefined || v === null ? '' : String(v); return s.length > max ? s.slice(0, max - 1) + '…' : s; };

// ---- test mode ---------------------------------------------------------------------------
// The app's own tests, and the design rules every app is held to (design.js):
// both must pass before OhJarvis deploys an app.
if (TEST) {
  const results = [];
  const problems = new Set();
  // The dashboard as the app returns it, checked against the design rules.
  const look = async (when) => {
    if (!dashboardFn) return;
    let raw;
    try { raw = await dashboardFn(jarvis); } catch (e) { problems.add(`dashboard.js fails ${when}: ${e.message || e}`); return; }
    for (const p of lintDashboard(raw, operations)) problems.add(p);
  };
  const t = {
    jarvis,
    sent: testSent,            // notifications, module calls, connector calls and AI prompts the module made
    stubFetch(fn) { fetchStub = fn; },
    response: (status, body, headers = {}) => ({ [RESPONSE]: true, status: Number(status) || 200, body, headers }),
    async call(name, params = {}) { const out = await runOperation(name, params); if (!out.ok) throw new Error(out.error); return out.result; },
    async task(name) { if (!tasks.has(name)) throw new Error(`no task "${name}"`); return tasks.get(name).run(jarvis); },
    event(module, event, data = {}) { return react(module, event, data); },      // as if another module emitted it
    webhook(name, request = {}) { return receive(name, { method: 'POST', query: {}, headers: {}, body: null, ...request }); },
    async dashboard() { return normalise((await dashboardFn?.(jarvis)) || [], operations); },
    assert(condition, message) { if (!condition) throw new Error(message || 'assertion failed'); },
    equal(actual, expected, message) {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${message || 'not equal'}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    },
    async fails(fn, message) {
      try { await fn(); } catch { return; }
      throw new Error(message || 'expected an error, but none was thrown');
    },
  };
  if (loadError) {
    results.push({ name: 'the module loads', ok: false, error: loadError });
  } else {
    try {
      const file = path.join(MODULE_DIR, 'tests.js');
      const mod = fs.existsSync(file) ? await import(pathToFileURL(file).href) : {};
      Object.assign(jarvis.settings, mod.settings || {});
      const tests = Object.entries(mod.default || {});
      if (!tests.length) results.push({ name: 'tests.js', ok: false, error: 'tests.js is missing or has no test. Every app has tests of its operations.' });
      await look('on a new, empty database');
      for (const [name, fn] of tests) {
        fetchStub = null;
        testSent.length = 0;
        try { await fn(t); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, error: e.message || String(e) }); }
      }
      fetchStub = null;
      await look('with the data the tests left');
    } catch (e) {
      results.push({ name: 'tests.js loads', ok: false, error: e.stack || String(e) });
    }
    if (!dashboardFn) problems.add('dashboard.js is missing: every app shows its state and its controls');
    for (const p of lintOperations(operations)) problems.add(p);
    for (const name of testEmitted) if (!Object.hasOwn(meta.events || {}, name)) problems.add(`the event "${name}" is announced with jarvis.emit but not declared under "events" in module.json`);
    results.push(problems.size
      ? { name: 'the app rules', rules: true, ok: false, error: [...problems].map((p) => `- ${p}`).join('\n') }
      : { name: 'the app rules', rules: true, ok: true });
  }
  console.log('JARVIS_TEST_RESULT ' + JSON.stringify(results));
  db.close();
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

// ---- HTTP -------------------------------------------------------------------------------
function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) return send(res, 401, { ok: false, error: 'unauthorized' });
    const url = new URL(req.url, 'http://module');
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, { ok: !loadError, uptime: Math.round((Date.now() - started) / 1000), error: loadError, setup: needsSetup });
    }
    if (req.method === 'GET' && url.pathname === '/manifest') {
      return send(res, 200, {
        operations: [...operations.values()].map(({ name, description, params, confirm }) => ({ name, description, params, confirm })),
        events: [...reactions.keys()],
        webhooks: [...hooks.keys()],
        tasks: [...tasks].map(([name, t]) => ({ name, every: t.every })),
        check: !!checkFn,
        screen: hasScreen,
      });
    }
    if (req.method === 'GET' && url.pathname === '/dashboard') {
      if (!dashboardFn || needsSetup.length) return send(res, 200, { widgets: [] });
      try {
        return send(res, 200, { widgets: normalise((await dashboardFn(jarvis)) || [], operations) });
      } catch (e) {
        return send(res, 200, { widgets: [], error: e.message || String(e) });
      }
    }
    if (req.method === 'GET' && url.pathname === '/activity') {
      return send(res, 200, { activity: actList.all(Math.min(Number(url.searchParams.get('limit')) || 30, 200)) });
    }
    if (req.method === 'GET' && url.pathname === '/logs') return send(res, 200, { logs });
    if (req.method === 'GET' && url.pathname === '/check') return send(res, 200, await liveCheck());
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString('utf8');
      const input = raw ? JSON.parse(raw) : {};
      if (url.pathname.startsWith('/op/')) return send(res, 200, await runOperation(decodeURIComponent(url.pathname.slice(4)), input));
      if (url.pathname === '/event') { await react(input.module, input.event, input.data).catch(() => {}); return send(res, 200, { ok: true }); }
      if (url.pathname.startsWith('/webhook/')) return send(res, 200, await receive(decodeURIComponent(url.pathname.slice(9)), input));
    }
    send(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    send(res, 500, { ok: false, error: e.message || String(e) });
  }
});
server.listen(PORT, '127.0.0.1');

function shutdown() {
  timers.forEach(clearInterval);
  server.close();
  try { db.close(); } catch { /* already closed */ }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
