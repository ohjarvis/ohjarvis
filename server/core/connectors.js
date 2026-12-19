// MCP connectors: external systems set up once in OhJarvis and used by apps
// through the gateway, so credentials never enter an app.
//
// Two kinds of MCP server are supported:
//   { url, headers }           reachable over HTTP (streamable HTTP)
//   { command, args, env }     started as a local program, spoken to over stdin/stdout
import path from 'node:path';
import { spawn } from 'node:child_process';
import { config } from './config.js';
import { readJson, writeJson, publish, onJsonLines } from './util.js';

const file = path.join(config.dataDir, 'connectors.json');
const PROTOCOL = '2025-06-18';
const sessions = new Map(); // name -> open session
let nextId = 1;

export const listConnectors = () => readJson(file, {});

// What is shown on screen and to the assistant: what a connector is, never its
// secrets (a key is often part of an address, or an argument of the program).
export async function connectorsView() {
  return Object.entries(await listConnectors()).map(([name, c]) => ({
    name,
    kind: c.command ? 'local program' : 'http',
    target: c.command ? path.basename(c.command) : URL.parse(c.url)?.host || 'unknown address',
  }));
}

function close(name, only) {
  const s = sessions.get(name);
  if (!s || (only && s !== only)) return;
  s.dead ||= 'closed';
  s.child?.kill();
  sessions.delete(name);
}

// replace: the user, on the dashboard, may set up a connector again under the
// same name (with a new token). The assistant may not: it would drop the token.
export async function addConnector(name, { url, headers, command, args, env }, { replace = false } = {}) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error('connector names use lowercase letters, digits and dashes');
  let entry;
  if (command) {
    entry = { command: String(command), args: Array.isArray(args) ? args.map(String) : [], env: env && typeof env === 'object' ? env : {} };
  } else {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('a connector address starts with http:// or https://');
    entry = { url, headers: headers && typeof headers === 'object' ? headers : {} };
  }
  const all = await listConnectors();
  if (all[name] && !replace) throw new Error(`there is already a connector "${name}". To change it, the user sets it up again on the Connectors page`);
  all[name] = entry;
  await writeJson(file, all, { mode: 0o600 });
  close(name);
  publish('connectors', await connectorsView());
}

export async function removeConnector(name) {
  const all = await listConnectors();
  if (!all[name]) throw new Error(`there is no connector "${name}"`);
  delete all[name];
  await writeJson(file, all, { mode: 0o600 });
  close(name);
  publish('connectors', await connectorsView());
}

// The connection itself broke (the program stopped, the server forgot the
// session): the call never reached the tool, so it may be tried again once.
class Broken extends Error {}
const message = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method, ...(params ? { params } : {}) });
const answerOf = (msg) => { if (msg.error) throw new Error(msg.error.message || 'error'); return msg.result; };

// ---- HTTP transport -----------------------------------------------------------
async function httpRequest(s, method, params, notify) {
  const id = notify ? undefined : nextId++;
  const res = await fetch(s.conn.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(s.id ? { 'mcp-session-id': s.id } : {}),
      ...(s.protocol ? { 'mcp-protocol-version': s.protocol } : {}),
      ...s.conn.headers,
    },
    body: message(id, method, params),
    signal: AbortSignal.timeout(60000),
  });
  if (res.status === 404 && s.id) { res.body?.cancel(); throw new Broken('the server ended the session'); }
  if (!res.ok) { res.body?.cancel(); throw new Error(`answered HTTP ${res.status}`); }
  if (res.headers.get('mcp-session-id')) s.id = res.headers.get('mcp-session-id');
  if (notify) { res.body?.cancel(); return null; }
  const text = await res.text();
  let msg;
  if ((res.headers.get('content-type') || '').includes('text/event-stream')) {
    for (const line of text.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try { const m = JSON.parse(line.slice(5)); if (m.id === id && !m.method) msg = m; } catch { /* keep-alive */ }
    }
  } else {
    msg = JSON.parse(text);
  }
  if (!msg) throw new Error('sent no answer');
  return answerOf(msg);
}

// ---- local program transport ------------------------------------------------------
function startProgram(s) {
  const child = spawn(s.conn.command, s.conn.args || [], { env: { ...process.env, ...s.conn.env }, stdio: ['pipe', 'pipe', 'pipe'] });
  s.child = child;
  s.waiting = new Map();
  s.stderr = '';
  const fail = (reason) => {
    s.dead ||= reason;
    for (const w of s.waiting.values()) w.reject(new Error(s.dead));
    s.waiting.clear();
  };
  onJsonLines(child.stdout, (msg) => {
    if (msg.method) {
      // The program asks something of us: answer a ping, refuse the rest.
      if (msg.id !== undefined) child.stdin.write(JSON.stringify(msg.method === 'ping' ? { jsonrpc: '2.0', id: msg.id, result: {} } : { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not supported' } }) + '\n');
      return;
    }
    const w = s.waiting.get(msg.id);
    if (!w) return;
    s.waiting.delete(msg.id);
    try { w.resolve(answerOf(msg)); } catch (e) { w.reject(e); }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { s.stderr = (s.stderr + chunk).slice(-600); });
  child.stdin.on('error', (e) => fail(`the program stopped reading (${e.code || e.message})`));
  child.on('error', (e) => fail(e.code === 'ENOENT' ? `the program "${s.conn.command}" was not found` : e.message));
  child.on('exit', (code) => fail(`the program stopped (code ${code})${s.stderr ? ': ' + s.stderr.trim().split('\n').pop() : ''}`));
}

function programRequest(s, method, params, notify) {
  if (!s.child) startProgram(s);
  if (s.dead) throw new Broken(s.dead);
  const id = notify ? undefined : nextId++;
  s.child.stdin.write(message(id, method, params) + '\n');
  if (notify) return null;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { s.waiting.delete(id); reject(Object.assign(new Error('no answer in time'), { timeout: true })); }, 60000);
    s.waiting.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
  });
}

const request = (s, method, params, notify = false) => (s.conn.command ? programRequest : httpRequest)(s, method, params, notify);

// ---- MCP session ---------------------------------------------------------------------
// One session per connector, shared by every call: the entry is in place before
// the first await, so two calls at once never start two programs.
function session(name) {
  const open = sessions.get(name);
  if (open && !open.dead) return open;
  const s = { name };
  s.ready = (async () => {
    s.conn = (await listConnectors())[name];
    if (!s.conn) throw new Error(`there is no connector "${name}" set up in Oh'Jarvis`);
    const init = await request(s, 'initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'ohjarvis', version: '1' } });
    s.protocol = init?.protocolVersion || PROTOCOL;
    await request(s, 'notifications/initialized', null, true);
  })();
  s.ready.catch(() => close(name, s));
  sessions.set(name, s);
  return s;
}

// A tool's own error, or a slow answer, is not tried again: the tool may have acted.
async function withSession(name, fn) {
  for (let attempt = 0; ; attempt++) {
    const s = session(name);
    try {
      await s.ready;
      return await fn((method, params) => request(s, method, params));
    } catch (e) {
      if (e instanceof Broken || e.timeout || s.dead) close(name, s);
      if (e instanceof Broken && attempt === 0) continue;
      throw new Error(`connector "${name}": ${e.message}`);
    }
  }
}

export const connectorTools = (name) =>
  withSession(name, async (rpc) => {
    const tools = [];
    let cursor;
    for (let page = 0; page < 20; page++) {
      const r = await rpc('tools/list', cursor ? { cursor } : undefined);
      tools.push(...(r?.tools || []));
      cursor = r?.nextCursor;
      if (!cursor) break;
    }
    return tools.map((t) => ({ name: t.name, description: t.description || '' }));
  });

export const callConnector = (name, tool, args) =>
  withSession(name, async (rpc) => {
    const result = await rpc('tools/call', { name: tool, arguments: args || {} });
    const text = (result?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    if (result?.isError) throw new Error(text || 'the tool reported an error');
    return result?.structuredContent ?? text;
  });

export function closeConnectors() { for (const name of [...sessions.keys()]) close(name); }
