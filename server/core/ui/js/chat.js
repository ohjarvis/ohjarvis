// The conversation with Jarvis: the messages, the answer being written,
// confirmations only the user can answer, and the text input.
import { $, el, post } from './dom.js';
import { say } from './voice.js';
import { appName, toolName } from './store.js';

const log = $('log');
let liveNode = null;   // the answer being written

export const problem = (e) => addMessage({ role: 'system', text: e.message || String(e), error: true });
export function send(text) {
  post('/api/chat', { text }).catch(problem);
}
const scrollDown = () => { log.scrollTop = log.scrollHeight; };

export function addMessage(m, isNew = false) {
  log.querySelector('.welcome')?.remove();
  if (m.role === 'jarvis' && liveNode) { liveNode.remove(); liveNode = null; }
  const node = el('div', `msg ${m.role}${m.error ? ' error' : ''}${m.alert ? ' alert' : ''}`);
  if (m.role === 'notify') node.append(el('small', '', appName(m.module)));
  node.append(m.role === 'tool' ? toolName(m.text) : m.text);
  log.append(node);
  scrollDown();
  if (!isNew || m.error) return;
  // Spoken: the short version that came with the message, if there is one.
  if (['jarvis', 'notify', 'system'].includes(m.role)) {
    say(m.say || m.text);
    if (m.role === 'notify' && 'Notification' in window && Notification.permission === 'granted' && document.hidden) new Notification(appName(m.module), { body: m.text });
  }
}
// The answer as it is being written.
// Screen readers get it once, whole, when it is finished.
export function showDelta(text) {
  log.querySelector('.welcome')?.remove();
  if (!liveNode) { liveNode = el('div', 'msg jarvis live'); liveNode.setAttribute('aria-hidden', 'true'); log.append(liveNode); }
  liveNode.textContent = text;
  scrollDown();
}
export function dropLive() { if (liveNode) { liveNode.remove(); liveNode = null; } }

export function showWelcome() {
  const w = el('div', 'welcome');
  w.append(el('p', '', 'Talk to Jarvis. It routes what you ask to your apps, and builds new ones when you describe them.'));
  for (const text of ['What can you do?', 'Give me a briefing.', 'What happened in the last hours?']) {
    const b = el('button', '', text);
    b.type = 'button';
    b.onclick = () => send(text);
    w.append(b);
  }
  const build = el('button', '', 'Build an app that …');
  build.type = 'button';
  build.onclick = () => compose('Build an app that ');
  w.append(build);
  log.replaceChildren(w);
  liveNode = null;
}

// ---- the panel ---------------------------------------------------------------------------
// On a phone it slides over the page; while closed it cannot be reached with the keyboard.
const phone = matchMedia('(max-width: 860px)');
export function setTalking(open) {
  document.body.classList.toggle('talking', open);
  $('console').inert = phone.matches && !open;
}
phone.addEventListener('change', () => setTalking(document.body.classList.contains('talking')));
setTalking(false);
$('talk').onclick = () => setTalking(true);
$('talk-close').onclick = () => setTalking(false);
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && phone.matches && document.body.classList.contains('talking')) { setTalking(false); $('talk').focus(); }
});

// Put words in the input for the user to finish ("Build an app for my ...").
export function compose(text) {
  const i = $('input');
  i.value = text;
  setTalking(true);
  i.focus();
  i.setSelectionRange(text.length, text.length);
}
$('form').onsubmit = (e) => {
  e.preventDefault();
  const text = $('input').value.trim();
  if (!text) return;
  $('input').value = '';
  send(text);
};
$('reset').onclick = () => post('/api/chat/reset').catch(problem);

// ---- confirmations: only the user can answer these ------------------------------------------
export const confirms = new Map();
export function renderConfirms() {
  const box = $('confirms');
  box.replaceChildren();
  for (const c of confirms.values()) {
    const card = el('div', 'confirm');
    const row = el('div');
    let sent = false;
    const answer = (yes) => { if (sent) return; sent = true; post(`/api/confirm/${c.id}`, { yes }).catch((e) => { sent = false; problem(e); }); };
    const yes = el('button', 'yes', 'Confirm');
    yes.type = 'button';
    yes.onclick = () => answer(true);
    const no = el('button', '', 'Cancel');
    no.type = 'button';
    no.onclick = () => answer(false);
    row.append(yes, no);
    card.append(el('small', '', 'Jarvis needs your confirmation'), el('p', '', c.text), row);
    box.append(card);
  }
}
