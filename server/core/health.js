// Watches the apps that can check the outside system they depend on
// (health.js). An app whose check keeps failing is not left to rot: Jarvis
// tells the user and offers to have it repaired.
import { listIds, liveOf, readMeta, callModule } from './registry.js';
import { record, publish } from './util.js';
import * as confirm from './confirm.js';
import { push } from './push.js';

const EVERY = 5 * 60000;
const FAILS_BEFORE_OFFER = 3;
const offered = new Map(); // app id -> when a repair was last offered

// Runs the app's own live check once, if it has one and is running. Returns
// { ok, text } or null, and keeps the result (with the count of failures in a row).
export async function runCheck(id) {
  const l = liveOf(id);
  if (l.status !== 'running' || !l.manifest?.check) return null;
  const out = await callModule(id, '/check', { timeout: 30000 }).catch((e) => ({ ok: false, text: e.message }));
  const fails = out.ok ? 0 : (l.check?.fails || 0) + 1;
  if (!out.ok && fails === 1) record('system', id, `live check failed: ${out.text}`, false);
  if (out.ok && l.check && !l.check.ok) record('system', id, 'live check passes again');
  l.check = { ok: !!out.ok, text: out.text || '', ts: Date.now(), fails };
  return l.check;
}

async function watch(id, repair) {
  if (liveOf(id).building) return;
  const check = await runCheck(id);
  // A build that started during the check stopped the app: that failure does not count.
  if (!check || check.ok || liveOf(id).building) return;
  if (check.fails < FAILS_BEFORE_OFFER || Date.now() - (offered.get(id) || 0) < 12 * 3600000) return;
  offered.set(id, Date.now());
  const name = (await readMeta(id).catch(() => ({}))).name || id;
  const text = `"${name}" has not been working for a while: ${check.text}. I can look into it and repair it.`;
  publish('chat', { role: 'notify', module: name, text, alert: true });
  push(name, text, true);
  confirm.ask(`Have "${name}" investigated and repaired`, () => repair(id, check.text), { ttl: 6 * 3600000, offer: true });
}

// `repair(id, problem)` starts a repair build (given by the builder, which needs this file too).
export function startHealth(repair) {
  setInterval(async () => { for (const id of await listIds()) await watch(id, repair).catch(() => {}); }, EVERY).unref();
}
