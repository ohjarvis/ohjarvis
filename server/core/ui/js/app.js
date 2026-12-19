// One app's page: what it shows and controls, its own screen if it has one,
// what Jarvis can ask it, its settings and permissions, and its history.
import { $, el, api, post, button, card, glyph, tint, clock, when, oops, toast, ask, paint, enter, at } from './dom.js';
import { store, stateOf, labelOf, words, appName } from './store.js';
import { widgetNode, tableNode } from './widgets.js';
import { send, compose } from './chat.js';
import { screen, showing } from './screen.js';

let detail = null;          // the last full state fetched for the open app
let seen = '';              // that state as text, to tell when nothing changed
let openId = null;
let timer = null;
let asked = 0;              // numbers the requests: an answer that arrives after a newer one is dropped
const drafts = {};          // values typed but not saved, kept across redraws
let openDiff = null;        // { name, text }
let openTry = null;         // operation whose "try it" form is open
let tryResult = null;

// question: what to ask first, as ask() takes it: [title, options].
const act = async (id, action, question, body) => {
  if (question && !(await ask(...question))) return;
  try {
    await post(`/api/modules/${id}/${action}`, body);
    if (action === 'delete') location.hash = '#/'; else load(true);
  } catch (e) { oops(e); }
};

function banner(title, body, buttons = [], cls = '') {
  const b = el('div', 'banner ' + cls);
  const text = el('div');
  text.append(el('h4', '', title));
  (Array.isArray(body) ? body : [body]).filter(Boolean).forEach((x) => text.append(x instanceof Node ? x : el('p', '', x)));
  const actions = el('div', 'actions');
  buttons.forEach((x) => actions.append(x));
  b.append(text, actions);
  return b;
}

function banners(d) {
  const out = [];
  if (d.building) {
    out.push(banner(d.building, el('p', 'mono', store.steps[d.id] || 'Working…'), [], 'info'));
    return out;
  }
  if (d.asking) {
    const input = el('input', 'in');
    input.placeholder = 'Your answer';
    input.value = drafts[`${d.id}/answer`] || '';
    input.oninput = () => { drafts[`${d.id}/answer`] = input.value; };
    const go = () => { if (!input.value.trim()) return; delete drafts[`${d.id}/answer`]; act(d.id, 'answer', null, { text: input.value }); };
    input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    const row = el('div', 'answer');
    row.append(input, button('Answer', go, 'primary'));
    out.push(banner('The builder needs to know', [d.asking, row]));
  }
  const pending = d.permissions.filter((p) => !p.granted);
  if (d.foreign) {
    const body = [];
    if (d.review) {
      const verdict = (d.review.text.match(/VERDICT:\s*(SAFE|CAUTION|DANGEROUS)/) || [])[1] || 'CAUTION';
      body.push(el('div', `verdict ${verdict}`, `Review: ${verdict.charAt(0)}${verdict.slice(1).toLowerCase()}`), d.review.text.replace(/^.*VERDICT:.*\n?/m, '').trim());
    } else {
      body.push('This app came from outside (an import or the gallery) and has not run here. Have its code reviewed, then decide.');
    }
    if (pending.length) { const ul = el('ul'); pending.forEach((p) => ul.append(el('li', '', p.text))); body.push('It asks to:', ul); }
    out.push(banner('Not approved yet', body, [button(d.review ? 'Review again' : 'Review the code', () => act(d.id, 'review')), button('Approve and start', () => act(d.id, 'approve', [`Approve ${d.name}?`, { detail: 'It will run on this machine.', yes: 'Approve and start' }]), 'primary')]));
  } else if (pending.length) {
    const ul = el('ul');
    pending.forEach((p) => ul.append(el('li', '', p.text)));
    out.push(banner('This app asks your permission to', ul, [button('Allow and start', () => act(d.id, 'approve'), 'primary')]));
  }
  if (d.error) out.push(banner('Something is wrong', el('pre', '', d.error), [button('Repair', () => act(d.id, 'repair', null, { problem: d.error }), 'primary')], 'err'));
  else if (d.check && !d.check.ok) out.push(banner('It cannot reach what it depends on', d.check.text, [button('Repair', () => act(d.id, 'repair', null, { problem: d.check.text }))], 'err'));
  if (d.setup.length) out.push(banner('Almost ready', `It needs: ${d.setup.map((s) => s.name).join(', ')}.`, [button('Open settings', () => { location.hash = `#/app/${d.id}/settings`; }, 'primary')]));
  // Every app is held to the same rules: where this one departs from them, and the way back.
  const rules = d.rules || [];
  if (rules.length) {
    const ul = el('ul');
    rules.slice(0, 6).forEach((r) => ul.append(el('li', '', r)));
    if (rules.length > 6) ul.append(el('li', '', `and ${rules.length - 6} more`));
    out.push(banner('Does not follow the app rules', ['It still runs. Every app is held to the same rules; this one departs from them here:', ul],
      d.foreign ? [] : [button('Bring it in line', () => act(d.id, 'conform'), 'primary')], 'info'));
  }
  return out;
}

// ---- tabs -----------------------------------------------------------------------
function overview(d, root) {
  banners(d).forEach((b) => root.append(b));
  const grid = el('div', 'widgets');
  d.widgets.filter((w) => w.type === 'stat').forEach((w) => grid.append(widgetNode(w, d.id)));
  if (!d.widgets.length && d.status === 'running') grid.append(Object.assign(card('', 'wide'), { textContent: 'This app shows nothing yet.' }));
  // Everything else is packed into two columns, each new card under the shorter one, so no holes appear.
  const rest = d.widgets.filter((w) => w.type !== 'stat');
  const columns = el('div', 'columns' + (rest.length < 2 ? ' one' : ''));
  const cols = rest.length < 2 ? [el('div')] : [el('div'), el('div')];
  const height = cols.map(() => 0);
  rest.forEach((w) => {
    const i = height.indexOf(Math.min(...height));
    cols[i].append(widgetNode(w, d.id));
    height[i] += roughHeight(w) + 14;
  });
  columns.append(...cols);
  root.append(grid, columns);
}
// A widget's height before it is drawn, near enough to balance two columns.
function roughHeight(w) {
  const n = (w.items || w.rows || w.fields || w.lines || []).length;
  if (w.type === 'controls') return 60 + w.items.filter((c) => c.type !== 'button').length * 40 + (w.items.some((c) => c.type === 'button') ? 46 : 0);
  if (w.type === 'form') return 110 + n * 44;
  if (w.type === 'chart') return 210;
  if (w.type === 'gauge') return 190;
  if (w.type === 'image') return 300;
  if (w.type === 'log') return 60 + Math.min(n, 16) * 17;
  if (w.type === 'text') return 60 + Math.ceil(String(w.text || '').length / 70) * 20;
  return 56 + n * 36;
}

function abilities(d, root) {
  const ops = card('What Jarvis can ask this app');
  d.operations.forEach((o) => {
    const row = el('div', 'op');
    const head = el('div', 'op-head');
    const params = Object.entries(o.params || {}).map(([k, s]) => (s.required ? k : k + '?')).join(', ');
    const code = el('code', '', `${o.name}(${params})`);
    if (o.confirm) code.append(el('span', 'tag', 'Asks you first'));
    head.append(code, button(openTry === o.name ? 'Close' : 'Try', () => { openTry = openTry === o.name ? null : o.name; tryResult = null; load(true); }, 'small quiet'));
    row.append(head, el('p', '', o.description));
    if (openTry === o.name) {
      const form = el('div', 'try');
      const inputs = Object.entries(o.params || {}).map(([k, s]) => {
        const i = el('input', 'in');
        i.placeholder = `${s.type || 'string'}${s.required ? '' : ', optional'}${s.description ? ' · ' + s.description : ''}`;
        i.value = drafts[`${d.id}/try/${o.name}/${k}`] || '';
        i.oninput = () => { drafts[`${d.id}/try/${o.name}/${k}`] = i.value; };
        const l = el('label');
        l.append(k, i);
        form.append(l);
        return [k, i];
      });
      const out = el('pre', tryResult && !tryResult.ok ? 'bad' : '', tryResult ? (tryResult.waiting ? 'Waiting for your confirmation.' : JSON.stringify(tryResult.ok ? tryResult.result : tryResult.error, null, 2)) : '');
      form.append(button('Run it', async () => {
        tryResult = await post(`/api/modules/${d.id}/op/${o.name}`, Object.fromEntries(inputs.filter(([, i]) => i.value !== '').map(([k, i]) => [k, i.value]))).catch((e) => ({ ok: false, error: e.message }));
        document.activeElement?.blur();
        load(true);
      }, 'primary small'), out);
      row.append(form);
    }
    ops.append(row);
  });
  if (!d.operations.length) ops.append(el('p', 'muted', 'Nothing while the app is not running.'));

  const act = card('Recent activity');
  act.append(d.activity.length
    ? tableNode(['Time', 'Operation', 'Input', 'Result'], d.activity.map((a) => [clock(a.ts), a.operation, a.params === '{}' ? '' : a.params, el('td', a.ok ? '' : 'failed', a.result.length > 140 ? a.result.slice(0, 140) + ' …' : a.result)]), 'activity')
    : el('p', 'muted', 'No operation has been called yet.'));

  const more = card('On its own');
  const line = (label, value) => { const r = el('div', 'row'); r.append(el('span', '', label), el('span', 'muted', value)); more.append(r); };
  // A long explanation goes under its name instead of beside it, so neither is cut off.
  const stacked = (label, text) => { const r = el('div', 'row stack'); const box = el('div'); box.append(el('span', '', label), el('small', '', text)); r.append(box); more.append(r); };
  d.tasks.forEach((t) => line(words(t.name), `every ${t.every >= 3600 ? Math.round(t.every / 360) / 10 + ' h' : t.every >= 60 ? Math.round(t.every / 6) / 10 + ' min' : t.every + ' s'}`));
  Object.entries(d.emits).forEach(([name, text]) => stacked(`Announces "${name.replaceAll('_', ' ')}"`, text));
  d.events.forEach((k) => { const [id, event] = String(k).split('.'); line('Reacts to', event ? `${appName(id)}: ${event.replaceAll('_', ' ')}` : k); });
  d.webhooks.forEach((k) => stacked('Receives calls at', at(`/hook/${d.id}/${k}`)));
  if (d.check) line('Live check', d.check.ok ? `passing${d.check.text ? ' · ' + d.check.text : ''}` : `failing · ${d.check.text}`);

  const log = card('Log');
  log.append(el('pre', 'block', d.logs.map((l) => (l.ts ? clock(l.ts) + '  ' : '') + l.text).join('\n') || 'Nothing logged.'));
  const grid = el('div', 'widgets');
  // The wide ones have the page to themselves; the log is beside what the app does on its own, if anything.
  const alone = more.childElementCount < 2;
  for (const c of [ops, act, ...(alone ? [log] : [])]) c.classList.add('wide');
  grid.append(ops, act, ...(alone ? [] : [more]), log);
  root.append(grid);
}

// Settings are the few things the user changes themselves: what the app needs
// to reach its device or service, and the user's own choices. Each is shown as
// what it is: a switch, a number, a list, a secret.
function settingRow(d, s) {
  const key = `${d.id}/${s.name}`;
  const row = el('div', 'setting');
  const name = el('div');
  const missing = !s.set && s.required;
  name.append(el('b', missing ? 'missing' : '', words(s.name) + (missing ? ' · needed' : '')), el('small', '', s.type === 'list' ? `${s.description.replace(/[.\s]+$/, '')}. Separate with commas.` : s.description));
  const store = async (value) => {
    try { await post(`/api/modules/${d.id}/settings`, { name: s.name, value }); delete drafts[key]; document.activeElement?.blur(); toast('Saved'); load(true); } catch (e) { oops(e); }
  };
  if (s.type === 'boolean') {
    const on = s.value === true || s.value === 'true';
    const toggle = el('button', 'switch');
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', String(on));
    toggle.setAttribute('aria-label', words(s.name));
    toggle.onclick = () => store(!on);
    row.classList.add('t');
    row.append(name, toggle);
    return row;
  }
  const input = el('input', 'in');
  input.type = s.secret ? 'password' : s.type === 'number' ? 'number' : 'text';
  if (s.type === 'number') input.step = 'any';
  input.autocomplete = 'off';
  input.setAttribute('aria-label', words(s.name));
  input.placeholder = s.secret ? (s.set ? 'Stored. Type to replace it' : 'Type it here') : '';
  input.value = drafts[key] ?? (s.secret ? '' : s.value);
  const save = () => store(input.value);
  // Nothing to save until something is typed.
  const saveButton = button('Save', save, 'small');
  const changed = () => { saveButton.disabled = input.value === (s.secret ? '' : String(s.value ?? '')); };
  input.oninput = () => { drafts[key] = input.value; changed(); };
  changed();
  input.onkeydown = (e) => { if (e.key === 'Enter') save(); };
  row.append(name, input, saveButton);
  return row;
}

function settings(d, root) {
  const grid = el('div', 'widgets');
  const box = card('Settings', 'wide');
  const access = d.settings.filter((s) => s.secret || s.required);
  const choices = d.settings.filter((s) => !s.secret && !s.required);
  if (access.length) { box.append(el('div', 'group', 'To reach it')); access.forEach((s) => box.append(settingRow(d, s))); }
  if (choices.length) { box.append(el('div', 'group', 'Your choices')); choices.forEach((s) => box.append(settingRow(d, s))); }
  if (!d.settings.length) box.append(el('p', 'muted', 'This app has nothing to set.'));
  grid.append(box, Object.assign(el('p', 'hint wide'), { textContent: `Settings are only what you decide yourself and what the app needs to sign in. Anything else about how it works, ask Jarvis: "Change the ${d.name} app: …".` }));

  const perms = card('Permissions');
  d.permissions.forEach((p) => { const r = el('div', 'row'); r.append(el('span', '', p.text), el('span', p.granted ? 's-ok' : 's-warn', p.granted ? 'allowed' : 'waiting')); perms.append(r); });
  if (!d.permissions.length) perms.append(el('p', 'muted', 'It only uses its own folder and the network.'));
  const manage = card('Manage');
  const row = el('div', 'actions');
  row.append(button('Snapshot', () => act(d.id, 'snapshot')), button('Export', () => { location.href = at(`/api/modules/${d.id}/export`); }),
    button('Publish to gallery', async () => { try { await post(`/api/modules/${d.id}/publish`); toast('Published in the gallery'); } catch (e) { oops(e); } }),
    button('Delete', () => act(d.id, 'delete', [`Delete ${d.name}?`, { detail: 'It is kept in the trash folder on the server.', yes: 'Delete', danger: true }]), 'danger'));
  manage.append(row);
  grid.append(perms, manage);
  root.append(grid);
}

function diffNode(text) {
  const pre = el('pre', 'diff');
  for (const line of text.split('\n')) {
    if (line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) continue;
    const cls = line.startsWith('diff ') ? 'file' : line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '';
    pre.append(el('span', cls, (cls === 'file' ? line.replace(/^diff --git a\/(\S+).*/, '$1') : line) + '\n'));
  }
  if (!pre.childElementCount) pre.textContent = 'No file changed.';
  return pre;
}

function history(d, root) {
  const grid = el('div', 'widgets');
  const builds = card('Builds · what changed', 'wide');
  d.builds.forEach((b) => {
    const row = el('div', 'build');
    const head = el('div', 'build-head');
    const files = b.files || [];
    const sum = b.ok
      ? `${b.version ? 'v' + b.version + ' · ' : ''}${files.length} file${files.length === 1 ? '' : 's'} +${files.reduce((n, f) => n + f.added, 0)} −${files.reduce((n, f) => n + f.removed, 0)}${b.tests ? ` · ${b.tests} tests` : ''}${b.fixes ? ` · ${b.fixes} fix${b.fixes === 1 ? '' : 'es'}` : ''}${b.check ? (b.check.ok ? ' · live check ok' : ' · live check failed') : ''}`
      : 'failed, rolled back';
    head.append(el('time', '', when(b.ts)), el('span', '', b.request), el('em', b.ok ? '' : 'bad', sum));
    head.title = b.ok ? b.summary || '' : b.error || '';
    if (b.diff) head.append(button(openDiff?.name === b.diff ? 'Hide' : 'Changes', async () => {
      openDiff = openDiff?.name === b.diff ? null : { name: b.diff, text: (await api('GET', `/api/modules/${d.id}/diff/${b.diff}`)).diff };
      load(true);
    }, 'small quiet'));
    row.append(head);
    if (b.diff && openDiff?.name === b.diff) row.append(diffNode(openDiff.text));
    builds.append(row);
  });
  if (!d.builds.length) builds.append(el('p', 'muted', 'No build recorded.'));
  const snaps = card('Snapshots', 'wide');
  d.snapshots.slice(0, 15).forEach((s) => {
    const r = el('div', 'row');
    r.append(el('span', 'mono', s.replace(/\.tgz$/, '')), button('Restore', () => act(d.id, 'restore', [`Put ${d.name} back to ${s.replace(/\.tgz$/, '')}?`, { detail: 'Its current code and data are replaced.', yes: 'Restore', danger: true }], { snapshot: s }), 'small quiet'));
    snaps.append(r);
  });
  if (!d.snapshots.length) snaps.append(el('p', 'muted', 'No snapshot yet.'));
  grid.append(builds, snaps);
  root.append(grid);
}

function about(d, root) {
  const c = card('');
  c.append(el('pre', 'block readme', d.readme.replace(/^# .*\n+/, '') || d.description));
  root.append(c);
}

const TABS = { '': ['Overview', overview], screen: ['Screen', screen], abilities: ['Abilities', abilities], settings: ['Settings', settings], history: ['History', history], about: ['About', about] };

function draw(root, tab) {
  const d = detail;
  if (!TABS[tab] || (tab === 'screen' && !d.screen)) tab = '';
  // The app's own screen stays alive across refreshes, until a new version of the app.
  if (tab === 'screen' && root.dataset.tab === 'screen' && showing(d, root)) { screen(d, root); return; }
  root.dataset.tab = tab;
  root.style.setProperty('--tint', tint(d.id));

  const head = el('div', 'page-head');
  const back = el('a', 'back');
  back.href = '#/';
  back.setAttribute('aria-label', 'Back to your apps');
  back.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
  const title = el('div', 'grow');
  const h = el('h2', '', d.name);
  h.append(el('span', `state ${stateOf(d)}`, d.building || labelOf(d)));
  title.append(h, el('p', '', d.description), el('p', 'meta', [d.version && 'v' + d.version, d.started && `running since ${since(d.started)}`, `${d.operations.length} abilities`].filter(Boolean).join('  ·  ')));
  const actions = el('div', 'actions');
  if (!d.building) {
    if (d.status === 'stopped' || d.status === 'error') actions.append(button('Start', () => act(d.id, 'start'), 'primary'));
    if (!['stopped', 'approval'].includes(d.status)) actions.append(button('Stop', () => act(d.id, 'stop')));
    actions.append(button('Change it', () => compose(`Change the ${d.name} app: `), 'quiet'));
  }
  head.append(back, glyph(d), title, actions);

  const tabs = el('nav', 'tabs');
  tabs.setAttribute('aria-label', 'Parts of this app');
  for (const [key, [label]] of Object.entries(TABS)) {
    if (key === 'screen' && !d.screen) continue;
    const b = el('a', key === tab ? 'on' : '', label);
    b.href = `#/app/${d.id}${key ? '/' + key : ''}`;
    if (key === tab) b.setAttribute('aria-current', 'page');
    tabs.append(b);
  }
  const body = el('div');
  TABS[tab][1](d, body);
  const scroll = $('view').scrollTop;
  paint(root, head, tabs, body);
  $('view').scrollTop = scroll;
}

// "14:32" today, "3 Dec 14:32" before.
const since = (ts) => (new Date(ts).toDateString() === new Date().toDateString() ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : when(ts));

async function load(force = false) {
  if (!openId) return;
  const id = openId;
  const mine = ++asked;
  let res;
  try { res = await fetch(at(`/api/modules/${id}`)); } catch { return; }   // the server is restarting: the next round tries again
  if (id !== openId || mine !== asked) return;
  if (res.status === 404) { location.hash = '#/'; return; }
  if (!res.ok) return;
  const body = await res.text();
  if (id !== openId || mine !== asked) return;
  // Nothing new: leave the page as it is.
  const text = body + (store.steps[id] || '');
  if (!force && text === seen) return;
  seen = text;
  detail = JSON.parse(body);
  draw($('view'), location.hash.split('/')[3] || '');
}

export function render(root, [id]) {
  if (openId !== id) { openId = id; detail = null; openDiff = null; openTry = null; tryResult = null; seen = ''; enter(root); delete root.dataset.tab; }
  clearInterval(timer);
  timer = setInterval(load, 2500);
  if (detail) draw(root, location.hash.split('/')[3] || '');
  load(true);
}
export function leave() { clearInterval(timer); openId = null; detail = null; delete $('view').dataset.tab; }
export function update() { load(); }
export function repaint() { load(true); }
