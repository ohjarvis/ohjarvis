// Home: how the house is doing, what needs you, and every app as a live tile.
import { el, glyph, tint, paint, clickable, request, toast } from './dom.js';
import { store, stateOf, labelOf, needsOf } from './store.js';
import { statNode, lineChart, runOp } from './widgets.js';
import { compose } from './chat.js';

const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
const open = (id, tab = '') => () => { location.hash = `#/app/${id}${tab}`; };

function tile(m, index) {
  const t = el('article', `tile ${stateOf(m)}`);
  t.style.animationDelay = `${index * 50}ms`;
  t.style.setProperty('--tint', tint(m.id));
  const head = el('div', 'tile-head');
  const title = el('div');
  title.style.minWidth = 0;
  title.append(el('h4', '', m.name), el('span', `state ${stateOf(m)}`, labelOf(m)));
  head.append(glyph(m), title);
  t.append(head);
  const need = needsOf(m);

  if (m.building) {
    t.append(el('p', 'desc', m.description));
    const p = el('div', 'progress');
    p.append(el('span', '', m.building), el('small', '', store.steps[m.id] || ''), el('i'));
    t.append(p);
  } else if (need) {
    t.append(el('p', 'desc', m.description), el('div', 'note', need.text));
  } else if (m.status === 'stopped') {
    t.append(el('p', 'desc', m.description));
  } else {
    // The first toggles of the app are usable right from the tile.
    const toggles = m.widgets.filter((w) => w.type === 'controls').flatMap((w) => w.items).filter((c) => c.type === 'toggle' && c.action).slice(0, 4);
    if (toggles.length) {
      const quick = el('div', 'quick');
      toggles.forEach((c) => {
        const b = el('button', c.on ? 'on' : '', c.label);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(!!c.on));
        b.onclick = (e) => {
          e.stopPropagation();
          // What the button shows now is what the user wants: send that, not the opposite of the last data.
          const me = e.currentTarget;
          const next = !me.classList.contains('on');
          me.classList.toggle('on', next);
          me.setAttribute('aria-pressed', String(next));
          runOp(m.id, c.action, next, 'on');
        };
        b.onkeydown = (e) => e.stopPropagation();
        quick.append(b);
      });
      t.append(quick);
    } else {
      t.append(el('p', 'desc', m.description));
    }
    const chart = m.widgets.find((w) => w.type === 'chart' && (w.points || []).length > 1);
    if (chart) t.append(lineChart(chart.points, 'spark'));
    const four = m.widgets.filter((w) => w.type === 'stat').slice(0, 4);
    const minis = el('div', 'minis');
    four.forEach((w) => minis.append(statNode(w, true)));
    t.append(minis);
  }
  return clickable(t, open(m.id, need?.tab), `${m.name}: ${labelOf(m)}`);
}

// An app exported from another OhJarvis.
function importButton() {
  const label = el('label', 'btn quiet small', 'Import');
  label.title = "Import an app exported from another Oh'Jarvis";
  const file = el('input', 'visually-hidden');
  Object.assign(file, { type: 'file', accept: '.tgz,.gz' });
  file.setAttribute('aria-label', 'Import an app');
  file.onchange = async () => {
    const chosen = file.files[0];
    file.value = '';                 // the same file can be chosen again after a failure
    if (!chosen) return;
    toast(`Importing ${chosen.name}…`);
    try {
      const res = await request('POST', '/api/import', chosen, 'application/gzip');
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || res.statusText);
      location.hash = `#/app/${d.id}`;
    } catch (e) { toast(`The import failed: ${e.message}`, true); }
  };
  label.append(file);
  return label;
}

export function render(root) {
  const { modules } = store;
  const online = modules.filter((m) => m.status === 'running').length;
  const needs = modules.map((m) => [m, needsOf(m)]).filter(([, n]) => n);
  const building = modules.filter((m) => m.building).length;
  const things = modules.reduce((n, m) => n + (m.status === 'running' ? m.operations.length : 0), 0);
  const running = store.automations.filter((a) => a.enabled).length;

  const hero = el('div', 'hero');
  const words = el('div');
  const h = el('h2', '', `${greeting()}. `);
  h.append(el('b', '', !modules.length ? 'Let’s build your home.' : needs.length ? `${needs.length} thing${needs.length === 1 ? '' : 's'} need${needs.length === 1 ? 's' : ''} you.` : 'All is well.'));
  words.append(h, el('p', '', modules.length
    ? `${online} of ${modules.length} apps online${building ? `, ${building} being built` : ''}. Jarvis can do ${things} things for you${running ? ` and runs ${running} automation${running === 1 ? '' : 's'} on its own` : ''}.`
    : 'Describe what you want in one sentence. Jarvis designs the app, builds it, tests it and runs it here.'));
  const pills = el('div', 'pills');
  const pill = (value, text, cls = '', total) => { const p = el('div', 'pill ' + cls); const b = el('b', '', value); if (total !== undefined) b.append(el('small', '', '/' + total)); p.append(b, el('span', '', text)); return p; };
  pills.append(pill(online, 'Online', online ? 'good' : '', modules.length), pill(things, 'Abilities'), pill(needs.length, 'Need you', needs.length ? 'warn' : ''));
  hero.append(words, pills);

  const list = el('div', 'needs');
  needs.forEach(([m, n]) => {
    const row = el('div', 'need' + (n.err ? ' err' : ''));
    row.append(glyph(m), el('b', '', m.name), el('span', '', n.text), el('i', 'go', 'Open'));
    list.append(clickable(row, open(m.id, n.tab), `${m.name}: ${n.text}`));
  });

  const section = el('div', 'section');
  section.append(el('h3', '', 'Your apps'), importButton());

  const grid = el('div', 'grid');
  modules.forEach((m, i) => grid.append(tile(m, i)));
  const add = el('article', 'tile new');
  add.append(el('b', '', '+'), el('span', '', modules.length ? 'Describe a new app' : 'Describe your first app, for example "control my TV" or "track the price of electricity"'));
  grid.append(clickable(add, () => compose('Build an app that '), 'Describe a new app'));

  paint(root, hero, list, section, grid);
}
