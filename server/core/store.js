// What OhJarvis itself remembers across restarts: the conversation, the event
// stream, automations and small settings. One SQLite file, data/core.db.
// Jarvis's long-term memory (memory.js) keeps its own tables in the same file.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { onFeed } from './util.js';

let db;
const statements = new Map();
// Each statement is prepared once.
const q = (sql) => { if (!statements.has(sql)) statements.set(sql, open().prepare(sql)); return statements.get(sql); };
// For the parts of the core that keep tables of their own in this file.
export const sql = q;
export const exec = (text) => open().exec(text);
// Several changes that must all happen, or none.
export function atomic(fn) {
  exec('BEGIN');
  try { const out = fn(); exec('COMMIT'); return out; } catch (e) { exec('ROLLBACK'); throw e; }
}

function open() {
  if (db) return db;
  fs.mkdirSync(config.dataDir, { recursive: true });
  const file = path.join(config.dataDir, 'core.db');
  db = new DatabaseSync(file);
  for (const f of [file, `${file}-wal`, `${file}-shm`]) { try { fs.chmodSync(f, 0o600); } catch { /* not there yet */ } }   // it holds channel tokens
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, message TEXT);
    CREATE TABLE IF NOT EXISTS feed (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, kind TEXT, module TEXT, text TEXT, ok INTEGER);
    CREATE INDEX IF NOT EXISTS feed_ts ON feed (ts);
    CREATE TABLE IF NOT EXISTS automations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, trigger TEXT, actions TEXT,
      enabled INTEGER DEFAULT 1, last_run INTEGER, last_result TEXT, created INTEGER);
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
  `);
  prune();
  return db;
}

// The feed keeps 30 days, the conversation its last 2000 messages: pruned at
// start and every thousand new lines, so a server that runs for months stays small.
function prune() {
  q('DELETE FROM feed WHERE ts < ?').run(Date.now() - 30 * 86400000);
  q('DELETE FROM chat WHERE id <= (SELECT MAX(id) FROM chat) - 2000').run();
}
let added = 0;
const grew = () => { if (++added % 1000 === 0) prune(); };

// ---- event stream -------------------------------------------------------------
onFeed((e) => { q('INSERT INTO feed (ts, kind, module, text, ok) VALUES (?, ?, ?, ?, ?)').run(e.ts, e.kind, e.module || '', e.text, e.ok ? 1 : 0); grew(); });
const feedRow = (r) => ({ ...r, ok: !!r.ok });
export const recentFeed = (limit = 150) => q('SELECT ts, kind, module, text, ok FROM feed ORDER BY id DESC LIMIT ?').all(limit).reverse().map(feedRow);
export function feedSince(ts, { module, limit = 300 } = {}) {
  const rows = module
    ? q('SELECT ts, kind, module, text, ok FROM feed WHERE ts >= ? AND module = ? ORDER BY id DESC LIMIT ?').all(ts, module, limit)
    : q('SELECT ts, kind, module, text, ok FROM feed WHERE ts >= ? ORDER BY id DESC LIMIT ?').all(ts, limit);
  return rows.reverse().map(feedRow);
}

// ---- conversation -----------------------------------------------------------------
export function saveChat(message) { q('INSERT INTO chat (ts, message) VALUES (?, ?)').run(message.ts, JSON.stringify(message)); grew(); }
// "New conversation" hides what was said before. The lines themselves stay
// until the memory has read them (dropClearedChat), so nothing said just
// before is lost to it.
const cleared = () => getValue('chat.cleared', 0);
export const recentChat = (limit = 120) => q('SELECT message FROM chat WHERE id > ? ORDER BY id DESC LIMIT ?').all(cleared(), limit).reverse().map((r) => JSON.parse(r.message));
export function clearChat() { setValue('chat.cleared', q('SELECT MAX(id) AS top FROM chat').get().top || 0); }
export function dropClearedChat(upTo = Number.MAX_SAFE_INTEGER) { q('DELETE FROM chat WHERE id <= ? AND id <= ?').run(cleared(), upTo); }
export const lastChatId = () => q('SELECT MAX(id) AS top FROM chat').get().top || 0;
// What the user and Jarvis said to each other after one line of the
// conversation, oldest first (builds, notices and failed answers are left out).
export const dialogAfter = (id, limit = 400) => q(`SELECT id, message FROM chat WHERE id > ? AND json_extract(message, '$.role') IN ('user', 'jarvis') AND json_extract(message, '$.error') IS NOT 1 ORDER BY id LIMIT ?`)
  .all(id, limit).map((r) => ({ id: r.id, ...JSON.parse(r.message) }));
// The user's latest messages, newest first.
export const lastUserMessages = (since, limit = 6) => q(`SELECT id, message FROM chat WHERE ts >= ? AND json_extract(message, '$.role') = 'user' ORDER BY id DESC LIMIT ?`)
  .all(since, limit).map((r) => ({ id: r.id, ...JSON.parse(r.message) }));

// ---- small settings ------------------------------------------------------------------
export function getValue(key, fallback = null) {
  const row = q('SELECT value FROM kv WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : fallback;
}
export function setValue(key, value) {
  q('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

// ---- automations ------------------------------------------------------------------------
const autoRow = (r) => r && ({ ...r, trigger: JSON.parse(r.trigger), actions: JSON.parse(r.actions), enabled: !!r.enabled });
export const listAutomations = () => q('SELECT * FROM automations ORDER BY id').all().map(autoRow);
export const getAutomation = (id) => autoRow(q('SELECT * FROM automations WHERE id = ?').get(Number(id)));
export function addAutomation({ name, trigger, actions }) {
  const r = q('INSERT INTO automations (name, trigger, actions, created) VALUES (?, ?, ?, ?)').run(name, JSON.stringify(trigger), JSON.stringify(actions), Date.now());
  return getAutomation(r.lastInsertRowid);
}
const UPDATES = {
  enabled: 'UPDATE automations SET enabled = ? WHERE id = ?',
  last_run: 'UPDATE automations SET last_run = ? WHERE id = ?',
  last_result: 'UPDATE automations SET last_result = ? WHERE id = ?',
};
export function updateAutomation(id, fields) {
  for (const [k, v] of Object.entries(fields)) if (UPDATES[k]) q(UPDATES[k]).run(typeof v === 'boolean' ? (v ? 1 : 0) : v, Number(id));
}
export function removeAutomation(id) { return q('DELETE FROM automations WHERE id = ?').run(Number(id)).changes > 0; }
