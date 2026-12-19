// Confirmations: some actions only run after the user has said yes themselves,
// on the dashboard or with a plain "yes" / "confirm". The assistant cannot
// confirm on the user's behalf: nothing here is reachable from its tools.
import crypto from 'node:crypto';
import { publish, record } from './util.js';

const pending = new Map(); // id -> { id, text, run, expires, offer }
const TTL = 3 * 60000;

function sweep() {
  for (const [id, p] of pending) if (p.expires < Date.now()) { pending.delete(id); publish('confirm-done', { id }); }
}
setInterval(sweep, 30000).unref();   // an expired card leaves the dashboard by itself

// `offer`: raised by OhJarvis on its own (a repair, a permission after a build),
// not in answer to something the user just said, so a bare "yes" is never taken for it.
export function ask(text, run, { ttl = TTL, offer = false } = {}) {
  sweep();
  for (const [old, p] of pending) if (p.text === text) { pending.delete(old); publish('confirm-done', { id: old }); } // asked again: one card
  const id = crypto.randomBytes(6).toString('hex');
  pending.set(id, { id, text, run, expires: Date.now() + ttl, offer });
  publish('confirm', { id, text });
  record('system', 'jarvis', `waiting for confirmation: ${text}`);
  return id;
}

export const waiting = () => { sweep(); return [...pending.values()].map(({ id, text }) => ({ id, text })); };

export async function answer(id, yes) {
  sweep();
  const p = pending.get(id);
  if (!p) throw new Error('this confirmation is no longer waiting');
  pending.delete(id);
  publish('confirm-done', { id });
  if (!yes) {
    record('system', 'jarvis', `cancelled: ${p.text}`);
    return { cancelled: true, text: p.text };
  }
  return { text: p.text, result: await p.run() };
}

// A bare "yes" or "no" typed or spoken while exactly one confirmation the
// conversation asked for waits is the user's answer to it.
export function asAnswer(message) {
  sweep();
  const open = [...pending.values()].filter((p) => !p.offer);
  if (open.length !== 1) return null;
  const said = message.toLowerCase().replace(/[^\p{L} ]/gu, '').trim();
  if (/^(yes|yes please|confirm|confirmed|do it|go ahead|ok|okay|oui|confirme|vas y|ja|si|sí)$/.test(said)) return { id: open[0].id, yes: true };
  if (/^(no|cancel|stop|dont|do not|non|annule|nein)$/.test(said)) return { id: open[0].id, yes: false };
  return null;
}
