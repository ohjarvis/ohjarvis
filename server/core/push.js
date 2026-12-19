// Notifications that reach you when the dashboard is closed. Each channel is
// an outside service you chose and set up yourself:
//   ntfy      { url }               e.g. https://ntfy.sh/my-private-topic
//   telegram  { token, chat_id }    a bot you created
//   webhook   { url }               any address that accepts a JSON POST
import { getValue, setValue } from './store.js';
import { publish, record, rateLimit } from './util.js';

export const CHANNEL_FIELDS = { ntfy: ['url'], telegram: ['token', 'chat_id'], webhook: ['url'] };
const channels = () => getValue('channels', {});

export function setChannel(type, fields) {
  if (!CHANNEL_FIELDS[type]) throw new Error(`unknown channel "${type}". Known: ${Object.keys(CHANNEL_FIELDS).join(', ')}`);
  const clean = {};
  for (const f of CHANNEL_FIELDS[type]) {
    if (!fields?.[f]) throw new Error(`the ${type} channel needs "${f}"`);
    clean[f] = String(fields[f]).trim();
  }
  if (clean.url && !['http:', 'https:'].includes(new URL(clean.url).protocol)) throw new Error('the address starts with http:// or https://');
  setValue('channels', { ...channels(), [type]: clean });
}
export function removeChannel(type) {
  const all = channels();
  delete all[type];
  setValue('channels', all);
}
// What is shown on screen: which channels exist, never their secrets.
export const channelsView = () => Object.fromEntries(Object.entries(channels()).map(([type, c]) => [type, c.url ? URL.parse(c.url)?.host || 'configured' : 'configured']));

// A header carries only Latin-1: other text (emoji, accents beyond it, other
// scripts) is encoded the way mail headers are, which ntfy understands.
const headerText = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);
// fetch refuses an address with user:password in it: that part becomes a header.
function withLogin(url, headers = {}) {
  const u = new URL(url);
  if (!u.username && !u.password) return [url, headers];
  const login = Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64');
  u.username = u.password = '';
  return [u.href, { ...headers, authorization: `Basic ${login}` }];
}
const send = (url, init) => { const [to, headers] = withLogin(url, init.headers); return fetch(to, { ...init, headers, signal: AbortSignal.timeout(10000) }); };

const senders = {
  ntfy: (c, title, text, alert) => send(c.url, { method: 'POST', headers: { Title: headerText(title), Priority: alert ? 'high' : 'default' }, body: text }),
  telegram: (c, title, text) => fetch(`https://api.telegram.org/bot${c.token}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: c.chat_id, text: `${title}\n${text}` }), signal: AbortSignal.timeout(10000),
  }),
  webhook: (c, title, text, alert) => send(c.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, text, alert }) }),
};

// A channel that fails is said in the activity log, at most every ten minutes.
const sayFailure = rateLimit(1, 10 * 60000);

// Sends to every channel; returns { channel: 'sent' | error message }.
export async function push(title, text, alert = false) {
  const out = {};
  await Promise.all(Object.entries(channels()).map(async ([type, c]) => {
    try {
      const res = await senders[type](c, title, text, alert);
      res.body?.cancel();
      out[type] = res.ok ? 'sent' : `answered ${res.status}`;
    } catch (e) {
      out[type] = e.name === 'TimeoutError' ? 'no answer in 10 seconds' : e.cause?.code || e.message;
    }
    if (out[type] !== 'sent' && sayFailure(type)) record('system', 'jarvis', `a notification could not be sent through ${type}: ${out[type]}`, false);
  }));
  return out;
}

// Tells the user something: in the conversation, in the activity log (so
// briefings and history see it), and on their phone. say: what is spoken in
// place of the text, when that is long.
export function notifyUser({ from, title, text, say, alert = false }) {
  record('notify', from, text, !alert);
  publish('chat', { role: 'notify', module: title, text, say, alert });
  push(title, text, alert).catch(() => {});
}
