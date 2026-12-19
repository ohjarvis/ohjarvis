import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';

export const sh = promisify(execFile);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const exists = (p) => fs.access(p).then(() => true, () => false);

// One bus for everything the UI shows live: modules, chat, build progress.
export const bus = new EventEmitter();
bus.setMaxListeners(0);
export const publish = (type, data) => bus.emit('event', { type, data });

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (e) {
    if (fallback !== undefined) return fallback;
    throw e;
  }
}

let writes = 0;
// mode 0o600 for a file holding secrets: only the user OhJarvis runs as may read it.
export async function writeJson(file, data, { mode = 0o644 } = {}) {
  const tmp = `${file}.${process.pid}.${++writes}.tmp`;   // two writes at once never share a temporary file
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  await fs.rename(tmp, file);
}

// Calls fn with each JSON message of a stream that writes one per line (Claude
// Code, MCP programs). Text is decoded as a whole, so a character split
// between two chunks stays whole; lines that are not JSON are skipped.
export function onJsonLines(stream, fn) {
  stream.setEncoding('utf8');
  let buffer = '';
  const line = (text) => {
    if (!text.trim()) return;
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    fn(msg);
  };
  stream.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const text = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      line(text);
    }
  });
  stream.on('end', () => { line(buffer); buffer = ''; });
}

// At most `max` times in `ms` per key. Returns true when this time is allowed.
export function rateLimit(max, ms) {
  const times = new Map();
  return (key) => {
    const now = Date.now();
    const recent = (times.get(key) || []).filter((t) => now - t < ms);
    if (recent.length >= max) { times.set(key, recent); return false; }
    recent.push(now);
    times.set(key, recent);
    return true;
  };
}

export const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

export const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');

// The event stream: one line for everything that happens in the ecosystem
// (operations, notifications, builds, automations, lifecycle). Kept in the
// store, shown live on the dashboard.
const feedHooks = [];
export const onFeed = (fn) => feedHooks.push(fn);
export function record(kind, module, text, ok = true) {
  const entry = { ts: Date.now(), kind, module, text: String(text).slice(0, 300), ok };
  for (const fn of feedHooks) fn(entry);
  publish('feed', entry);
}
