// OhJarvis dashboard: start-up, live updates from the server, and which page is shown.
import { $, el, api, post, enter, at } from './dom.js';
import { store, on, needsOf, appName, toolName } from './store.js';
import * as chat from './chat.js';
import { say, startVoice } from './voice.js';
import { presence, setBusy } from './orb.js';
import * as home from './home.js';
import * as app from './app.js';
import { automations, network, connectors, gallery, activity } from './pages.js';
import { system } from './system.js';
import { memory } from './memory.js';

if (new URLSearchParams(location.search).has('wall')) document.body.classList.add('wall');
const pages = { home, app, automations, memory, network, connectors, gallery, activity, system };
const pageName = () => { const [, name = ''] = location.hash.split('/'); return pages[name] ? name : 'home'; };

// ---- pages ------------------------------------------------------------------
let current = null;
function route() {
  const key = pageName();
  if (current && current !== pages[key]) current.leave?.();
  if (current !== pages[key]) { enter($('view')); $('view').scrollTop = 0; }
  current = pages[key];
  for (const a of $('rail').querySelectorAll('a')) {
    const on = a.dataset.page === key || (key === 'app' && a.dataset.page === 'home');
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  const here = key === 'app' ? appName(location.hash.split('/')[2]) : key === 'home' ? '' : $('rail').querySelector(`a[data-page="${key}"]`).dataset.tip;
  document.title = here ? `${here} · Oh'Jarvis` : "Oh'Jarvis";
  chat.setTalking(false);
  current.render($('view'), location.hash.split('/').slice(2));
}
addEventListener('hashchange', route);
// New data arrived: bring the page up to date, unless the user is in the middle of something.
function refresh(...names) {
  if (!current || !names.includes(pageName())) return;
  if (current.update) return current.update();
  current.render($('view'), location.hash.split('/').slice(2));
}

// ---- top bar ------------------------------------------------------------------
function tick() {
  const now = new Date();
  const part = (options) => now.toLocaleString([], options);
  $('clock').textContent = part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  $('seconds').textContent = String(now.getSeconds()).padStart(2, '0');
  $('weekday').textContent = part({ weekday: 'long' });
  $('date').textContent = part({ day: 'numeric', month: 'long' });
  setTimeout(tick, 1000 - (Date.now() % 1000));   // on the second, so none is skipped
}
tick();

function renderSystem() {
  const sys = store.system;
  const chips = $('chips');
  chips.replaceChildren();
  const chip = (text, bad, href) => { const c = el(href ? 'a' : 'span', 'chip' + (bad ? ' bad' : ''), text); if (href) c.href = href; chips.append(c); };
  if (!sys.claude) chip('Claude Code missing', true);
  else if (sys.account?.signedIn === false) chip('Sign in to Claude', true, '#/system');
  else chip('Jarvis ready');
  const canListen = window.isSecureContext && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  if (canListen) chip('Voice ready');
  else if (!window.isSecureContext && sys.securePort) chip('Voice: switch to secure address', true, `https://${location.hostname}:${sys.securePort}/${location.search}${location.hash}`);
  else chip('Voice not available', true);
  $('notice').hidden = !sys.claudeHint;
  $('notice').textContent = sys.claudeHint || '';
  badges();
}
// The rail counts what is active, and what needs the user (the same as Home shows).
function badges() {
  const counts = { automations: store.automations.filter((a) => a.enabled).length, connectors: store.system.connectors.length, home: store.modules.filter(needsOf).length };
  for (const a of $('rail').querySelectorAll('a')) {
    a.querySelector('b')?.remove();
    const n = counts[a.dataset.page];
    if (n) a.append(el('b', '', n));
    a.setAttribute('aria-label', a.dataset.tip + (n ? ` (${n})` : ''));
  }
}
function ticker(f) {
  const span = $('ticker').querySelector('span');
  span.replaceChildren(el('b', '', appName(f.module)), f.text);
}

// ---- live updates ---------------------------------------------------------------
function onEvent({ type, data }) {
  if (type === 'modules') {
    store.modules = data;
    for (const m of data) if (!m.building) delete store.steps[m.id];
    badges();
    refresh('home', 'app');
  } else if (type === 'system') { store.system = data; renderSystem(); refresh('connectors', 'system'); }
  else if (type === 'feed') { store.feed.push(data); if (store.feed.length > 400) store.feed.shift(); ticker(data); refresh('activity'); }
  else if (type === 'build') { if (data.detail) store.steps[data.id] = data.text; refresh('home', 'app'); }
  else if (type === 'automations') { store.automations = data; badges(); refresh('automations', 'home'); }
  else if (type === 'chat') chat.addMessage(data, true);
  else if (type === 'chat-delta') chat.showDelta(data.text);
  else if (type === 'chat-reset') chat.showWelcome();
  else if (type === 'tool') { presence('thinking', toolName(data.name)); chat.dropLive(); chat.addMessage({ role: 'tool', text: data.name }); }
  else if (type === 'memory') { memory.changed(); refresh('memory'); }
  else if (type === 'busy') setBusy(data);
  else if (type === 'confirm') { chat.confirms.set(data.id, data); chat.renderConfirms(); chat.setTalking(true); say(`Please confirm: ${data.text}`); }
  else if (type === 'confirm-done') { chat.confirms.delete(data.id); chat.renderConfirms(); }
}
on('voices', () => refresh('system'));
on('repaint', () => (current?.repaint || current?.render)?.($('view'), location.hash.split('/').slice(2)));

addEventListener('keydown', (e) => {
  if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) { e.preventDefault(); chat.setTalking(true); $('input').focus(); }
});
startVoice({ send: chat.send, problem: chat.problem });

// Everything the dashboard shows, read at once: at start, and again after the
// connection to the server was lost (events sent meanwhile were missed).
async function load() {
  const s = await api('GET', '/api/state');
  // A server that does not know its time zone (a new container) takes this browser's.
  if (s.system.settings?.timeZoneKnown === false) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    await post('/api/settings', { timeZone }).then(() => { s.system.settings.timeZone = timeZone; }, () => {});
  }
  Object.assign(store, { modules: s.modules, system: s.system, automations: s.automations, feed: s.feed });
  renderSystem();
  chat.showWelcome();
  s.chat.forEach((m) => chat.addMessage(m));
  chat.confirms.clear();
  s.confirmations.forEach((c) => chat.confirms.set(c.id, c));
  chat.renderConfirms();
  if (s.feed.length) ticker(s.feed[s.feed.length - 1]);
}

// Reads everything again until it works, saying meanwhile that OhJarvis does not answer.
async function loadUntilDone() {
  for (let wait = 1000; ; wait = Math.min(wait * 2, 15000)) {
    try { return await load(); } catch {
      $('notice').hidden = false;
      $('notice').textContent = "Oh'Jarvis is not answering. Trying again…";
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

let lost = false;
function connect() {
  const es = new EventSource(at('/api/events'));
  es.onmessage = (e) => onEvent(JSON.parse(e.data));
  es.onerror = () => {
    lost = true;
    $('notice').hidden = false;
    $('notice').textContent = "Lost the connection to Oh'Jarvis. Reconnecting…";
    // The browser retries by itself, unless the server refused the stream: then start over.
    if (es.readyState === EventSource.CLOSED) setTimeout(connect, 3000);
  };
  es.onopen = async () => {
    if (!lost) return;
    lost = false;
    await loadUntilDone();
    refresh(pageName());
  };
}

async function boot() {
  await loadUntilDone();
  route();
  connect();
}
boot();
