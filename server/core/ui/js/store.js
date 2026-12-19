// The dashboard's live data, kept up to date by the server's event stream.
export const store = {
  modules: [],
  system: { connectors: [], channels: {}, channelFields: {} },
  automations: [],
  feed: [],          // recent events, oldest first
  steps: {},         // app id -> what its build is doing right now
};

const listeners = {};
export const on = (name, fn) => { (listeners[name] ||= []).push(fn); };
export const fire = (name, data) => { for (const fn of listeners[name] || []) fn(data); };

const labels = { running: 'Running', stopped: 'Stopped', starting: 'Starting', error: 'Not working', setup: 'Needs setup', checking: 'Starting', approval: 'Needs your approval' };
export const stateOf = (m) => (m.building ? 'building' : m.asking ? 'asking' : m.status);
export const labelOf = (m) => (m.building ? 'Building' : m.asking ? 'Has a question' : labels[m.status] || m.status);
// A name written for code ("alert_move_percent") as a person reads it ("Alert move percent").
export const words = (name) => { const t = String(name).replaceAll('_', ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

// An app's name from its id; what has no app of its own is Jarvis. An app that is gone keeps a readable id.
export const appName = (id) => (!id || id === 'jarvis' ? 'Jarvis' : store.modules.find((m) => m.id === id)?.name || words(id.replaceAll('-', ' ')));
// A tool as the model calls it ("home-sim › set_light"), as a person reads it ("Home simulator · set light").
export const toolName = (name) => { const [id, op] = String(name).split(' › '); return op ? `${appName(id)} · ${op.replaceAll('_', ' ')}` : words(id); };

// What an app needs from the user, if anything: shown on Home and counted on the rail.
export function needsOf(m) {
  if (m.building) return null;
  if (m.asking) return { text: 'The builder has a question for you', tab: '' };
  if (m.status === 'error') return { text: (m.error || 'Not working').split('\n')[0], tab: '', err: true };
  if (m.foreign) return { text: 'Came from outside: review and approve it before it runs', tab: '' };
  if (m.status === 'approval') return { text: `Asks your permission: ${m.permissions.filter((p) => !p.granted).map((p) => p.text.toLowerCase()).join('; ')}`, tab: '' };
  if (m.setup.length) return { text: `Needs ${m.setup.map((s) => s.name).join(', ')}`, tab: '/settings' };
  if (m.check && !m.check.ok && m.check.fails >= 2) return { text: `Not reaching its device or service: ${m.check.text}`, tab: '', err: true };
  return null;
}
