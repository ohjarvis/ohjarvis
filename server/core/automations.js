// Automations: Jarvis acting on its own. An automation is a trigger plus a
// list of actions.
//
// Triggers
//   { type: 'time', at: '07:30', days: ['mon', ...] }      at a time of day (days optional = every day)
//   { type: 'interval', minutes: 30 }                      repeatedly
//   { type: 'notification', module: 'id', contains: 'x' }  when an app notifies the user (both fields optional)
//   { type: 'event', module: 'id', event: 'name' }         when an app reports an event (event optional = any)
//
// Actions
//   { module, operation, params }   run an operation of an app (plain code, no AI)
//   { notify: 'text' }              tell the user something
//   { ask: 'prompt' }               have Jarvis answer a prompt and send the answer (uses AI)
import { listAutomations, getAutomation, addAutomation, updateAutomation, removeAutomation } from './store.js';
import { publish, record, rateLimit } from './util.js';
import { notifyUser } from './push.js';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
let deps = {}; // { callOperation, ask }: provided at boot, to avoid circular imports
export const wire = (d) => { deps = d; };

const ID = /^[a-z0-9][a-z0-9-]*$/;
const EVENT = /^[a-z][a-z0-9_]{0,60}$/;
const text = (v) => typeof v === 'string' && v.trim() !== '';

export function validate({ name, trigger, actions }) {
  if (!text(name)) throw new Error('an automation needs a name');
  if (!trigger || typeof trigger !== 'object') throw new Error('an automation needs a trigger');
  if (trigger.type === 'time') {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(trigger.at || '')) throw new Error('a time trigger needs "at" as HH:MM (24 hours)');
    if (trigger.days && (!Array.isArray(trigger.days) || trigger.days.some((d) => !DAYS.includes(d)))) throw new Error(`"days" is a list of: ${DAYS.join(', ')}`);
  } else if (trigger.type === 'interval') {
    if (!(Number(trigger.minutes) >= 1)) throw new Error('an interval trigger needs "minutes" (1 or more)');
  } else if (trigger.type === 'event') {
    if (!ID.test(trigger.module || '')) throw new Error('an event trigger needs "module", an app id (and usually "event")');
    if (trigger.event !== undefined && !EVENT.test(trigger.event)) throw new Error('"event" is one event name, like "door_opened" (for several events, make one automation each, or leave it out for any event)');
  } else if (trigger.type === 'notification') {
    if (trigger.module !== undefined && !ID.test(trigger.module)) throw new Error('"module" is an app id');
    if (trigger.contains !== undefined && typeof trigger.contains !== 'string') throw new Error('"contains" is a piece of text');
  } else {
    throw new Error('trigger type must be "time", "interval", "notification" or "event"');
  }
  if (!Array.isArray(actions) || !actions.length) throw new Error('an automation needs at least one action');
  for (const a of actions) {
    const op = a && ID.test(a.module || '') && /^[a-z][a-z0-9_]*$/.test(a.operation || '') && (a.params === undefined || (a.params && typeof a.params === 'object'));
    if (!op && !text(a?.notify) && !text(a?.ask)) throw new Error('each action is {module, operation, params}, {notify: "text"} or {ask: "prompt"}');
  }
}

export const summarize = (a) => {
  const t = a.trigger;
  const when = t.type === 'time' ? `at ${t.at}${t.days?.length ? ' on ' + t.days.join(', ') : ' every day'}`
    : t.type === 'interval' ? `every ${t.minutes} min`
    : t.type === 'event' ? `when ${t.module} reports ${t.event ? String(t.event).replaceAll('_', ' ') : 'anything'}`
    : `when ${t.module || 'any app'} notifies${t.contains ? ` about "${t.contains}"` : ''}`;
  const what = a.actions.map((x) => (x.operation ? `${x.module} › ${x.operation}` : x.ask ? 'ask Jarvis' : 'notify')).join(', ');
  return `${when}: ${what}`;
};

export const automationsView = () => listAutomations().map((a) => ({ ...a, summary: summarize(a) }));
const changed = () => publish('automations', automationsView());

export function create(spec) {
  validate(spec);
  const a = addAutomation(spec);
  record('auto', 'jarvis', `automation "${a.name}" created (${summarize(a)})`);
  changed();
  return a;
}
export function remove(id) {
  if (!removeAutomation(id)) throw new Error(`there is no automation ${id}`);
  changed();
}
export function setEnabled(id, enabled) {
  if (!getAutomation(id)) throw new Error(`there is no automation ${id}`);
  updateAutomation(id, { enabled: !!enabled });
  changed();
}

// An app was deleted: what names it is paused, so that a new app given the
// same id later does not inherit automations the user made for the old one.
export function pauseFor(appId) {
  for (const a of listAutomations()) {
    if (!a.enabled || (a.trigger.module !== appId && !a.actions.some((x) => x.module === appId))) continue;
    updateAutomation(a.id, { enabled: false });
    record('auto', 'jarvis', `automation "${a.name}" paused: the app ${appId} was deleted`);
  }
  changed();
}

// Brakes. One automation runs at most 10 times a minute: more means it feeds
// itself (it reacts to an event its own action causes), so it is paused and the
// user told. All together, at most 60 a minute.
const own = rateLimit(10, 60000);
const all = rateLimit(60, 60000);
const running = new Set();

export async function run(id, reason = 'manual') {
  const a = getAutomation(id);
  if (!a) throw new Error(`there is no automation ${id}`);
  if (!own(a.id)) {
    updateAutomation(a.id, { enabled: false });
    changed();
    notifyUser({ from: 'jarvis', title: "Oh'Jarvis", text: `The automation "${a.name}" ran more than 10 times in a minute, so I paused it. It probably triggers itself.`, alert: true });
    return;
  }
  if (!all('*')) { record('auto', 'jarvis', `automation "${a.name}" skipped: too many automation runs in one minute`, false); return; }
  running.add(a.id);
  updateAutomation(id, { last_run: Date.now() });
  const results = [];
  let ok = true;
  try {
    for (const act of a.actions) {
      try {
        if (act.operation) {
          await deps.callOperation(act.module, act.operation, act.params || {}, `automation "${a.name}"`);
          results.push(`${act.module} › ${act.operation}: done`);
        } else if (act.notify) {
          notifyUser({ from: 'jarvis', title: a.name, text: act.notify });
          results.push('notified');
        } else if (act.ask) {
          notifyUser({ from: 'jarvis', title: a.name, ...await deps.ask(act.ask) });
          results.push('answered');
        }
      } catch (e) {
        ok = false;
        results.push(`failed: ${e.message}`);
      }
    }
  } finally {
    running.delete(a.id);
  }
  updateAutomation(id, { last_result: results.join('; ').slice(0, 500) });
  record('auto', 'jarvis', `automation "${a.name}" ran (${reason}): ${results.join('; ')}`, ok);
  changed();
}
const start = (a, reason) => { if (!running.has(a.id)) run(a.id, reason).catch(() => {}); };

// ---- triggers -----------------------------------------------------------------
// The last time a time trigger was due, at or before now (null if its day is excluded).
function lastDue(t, now) {
  const [h, m] = t.at.split(':').map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (d.getTime() > now) { d.setDate(d.getDate() - 1); d.setHours(h, m, 0, 0); }
  if (t.days?.length && !t.days.includes(DAYS[d.getDay()])) return null;
  return d.getTime();
}

// A time is caught up to 10 minutes late (after a restart, or on the night the
// clocks go forward), and runs once even when the clocks go back.
const LATE = 10 * 60000;
export function tick(now = Date.now()) {
  for (const a of listAutomations()) {
    if (!a.enabled) continue;
    const t = a.trigger;
    try {
      if (t.type === 'time') {
        const due = lastDue(t, now);
        if (due !== null && now - due < LATE && Math.max(a.last_run || 0, a.created || 0) < due) start(a, 'schedule');
      } else if (t.type === 'interval') {
        const every = t.minutes * 60000 - 5000;
        if (now - (a.last_run || 0) >= every && now - a.created >= every) start(a, 'schedule');
      }
    } catch (e) {
      record('auto', 'jarvis', `automation "${a.name}" could not be scheduled: ${e.message}`, false);
    }
  }
}

export function onNotification(appId, text) {
  for (const a of listAutomations()) {
    const t = a.trigger;
    if (!a.enabled || t.type !== 'notification') continue;
    if (t.module && t.module !== appId) continue;
    if (t.contains && !text.toLowerCase().includes(String(t.contains).toLowerCase())) continue;
    start(a, `notification from ${appId}`);
  }
}

export function onEvent(appId, event) {
  for (const a of listAutomations()) {
    const t = a.trigger;
    if (!a.enabled || t.type !== 'event' || t.module !== appId || (t.event && t.event !== event)) continue;
    start(a, `${appId} ${event}`);
  }
}

export function startScheduler() {
  const safeTick = () => { try { tick(); } catch (e) { console.error('automations:', e.message); } };
  safeTick();
  setInterval(safeTick, 20000);
}
