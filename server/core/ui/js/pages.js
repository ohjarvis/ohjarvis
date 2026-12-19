// The pages beside Home: automations, the home network, connectors, the
// gallery and the activity log. The System page is in system.js.
import { el, api, post, button, card, when, clock, oops, toast, ask, paint, pageIs } from './dom.js';
import { store, appName } from './store.js';
import { compose } from './chat.js';

export const head = (title, text, ...actions) => {
  const h = el('div', 'page-head');
  const t = el('div', 'grow');
  t.append(el('h2', '', title), el('p', '', text));
  const a = el('div', 'actions');
  actions.forEach((x) => a.append(x));
  h.append(t, a);
  return h;
};
export const hint = (text) => el('p', 'hint', text);
export const field = (label, input) => { const l = el('label'); l.append(label, input); return l; };
export const input = (placeholder = '', type = 'text') => Object.assign(el('input', 'in'), { type, placeholder, autocomplete: 'off' });
export const section = (text) => { const s = el('div', 'section'); s.append(el('h3', '', text)); return s; };
function item(title, lines, buttons = [], cls = '') {
  const row = card('', 'item ' + cls);
  const text = el('div');
  text.append(el('h4', '', title));
  lines.filter(Boolean).forEach((l) => text.append(typeof l === 'string' ? el('p', '', l) : l));
  const actions = el('div', 'actions');
  buttons.forEach((b) => actions.append(b));
  row.append(text, actions);
  return row;
}

// ---- automations ---------------------------------------------------------------
export const automations = {
  render(root) {
    const list = el('div', 'items');
    store.automations.forEach((a) => {
      const result = el('p', 'result' + (a.last_result?.includes('failed') ? ' bad' : ''), a.last_run ? `Last run ${when(a.last_run)}: ${a.last_result || ''}` : 'Has not run yet');
      list.append(item(a.name, [a.summary, result], [
        button('Run now', () => post(`/api/automations/${a.id}/run`).then(() => toast('Running')).catch(oops), 'small'),
        button(a.enabled ? 'Pause' : 'Resume', () => post(`/api/automations/${a.id}/${a.enabled ? 'disable' : 'enable'}`).catch(oops), 'small quiet'),
        button('Delete', async () => (await ask(`Delete the automation "${a.name}"?`, { yes: 'Delete', danger: true })) && api('DELETE', `/api/automations/${a.id}`).catch(oops), 'small quiet danger'),
      ], a.enabled ? '' : 'off'));
    });
    if (!store.automations.length) list.append(hint('Nothing runs on its own yet.'));
    list.append(hint('Tell Jarvis what should happen and when: "Every weekday at 7, turn on the kitchen light", "When the front door opens after dark, switch the hall light on", "Every morning at 8, give me a briefing".'));
    paint(root, head('Automations', 'What Jarvis does on its own: at a time, repeatedly, or when one of your apps reports something.', button('New automation', () => compose('Every '), 'primary')), list);
  },
};

// ---- the home network -------------------------------------------------------------
let devices = null;
let scanning = false;
async function scan(root, fresh) {
  scanning = true;
  network.render(root);
  try { devices = (await api('GET', `/api/discover${fresh ? '?fresh' : ''}`)).devices; } catch (e) { oops(e); devices ||= []; }
  scanning = false;
  network.render(root);
}
export const network = {
  render(root) {
    if (!pageIs('network')) return;
    const top = head('Your network', 'What Jarvis finds on your home network. Pick a device and Jarvis builds an app for it: it probes the device and reads its documentation by itself.',
      button(scanning ? 'Scanning…' : 'Scan again', () => scan(root, true), scanning ? 'quiet' : ''));
    if (devices === null && !scanning) { scan(root, false); return; }
    if (scanning && !devices) { const r = el('div', 'radar'); const p = hint('Listening for devices…'); p.style.cssText = 'text-align:center;margin:0 auto'; paint(root, top, r, p); return; }
    // One card per machine: a device often announces itself in several ways.
    const hosts = new Map();
    for (const d of devices) {
      const key = d.address || d.name;
      if (!key) continue;
      const h = hosts.get(key) || { names: [], maker: '', model: '', address: d.address, services: new Set() };
      if (d.name && !h.names.includes(d.name)) h.names.push(d.name);
      h.maker ||= d.maker; h.model ||= d.model;
      if (d.service) h.services.add(d.service.replace(/^_|\._(tcp|udp)$/g, '')); else if (d.found_by === 'upnp') h.services.add('upnp');
      hosts.set(key, h);
    }
    const grid = el('div', 'devices');
    const nameOf = (h) => h.names[0] || h.address;
    [...hosts.values()].sort((a, b) => (b.maker ? 1 : 0) - (a.maker ? 1 : 0) || nameOf(a).localeCompare(nameOf(b))).forEach((h) => {
      const c = card('', 'device');
      const what = [h.maker, h.model].filter(Boolean).join(' ');
      c.append(el('h4', '', nameOf(h)), el('p', '', what || h.names.slice(1, 3).join(', ') || 'Unknown kind of device'), el('code', '', `${h.address || 'no address'} · ${[...h.services].slice(0, 6).join(' ')}`),
        button('Build an app for it', () => compose(`Build an app for my ${nameOf(h)}${what ? ` (${what})` : ''}${h.address ? ` at ${h.address}` : ''}. `), 'small'));
      grid.append(c);
    });
    paint(root, top, devices.length ? grid : hint('No device answered. Devices that do not announce themselves can still be used: tell Jarvis their address.'));
  },
};

// ---- connectors ------------------------------------------------------------------
const toolsOf = {};          // connector name -> { text, bad }: what "Show tools" found
export const connectors = {
  render(root) {
    if (!pageIs('connectors')) return;
    const list = el('div', 'items');
    store.system.connectors.forEach((c) => {
      const found = toolsOf[c.name];
      const tools = el('p', 'result' + (found?.bad ? ' bad' : ''), found?.text || '');
      list.append(item(c.name, [`${c.kind} · ${c.target}`, tools], [
        button('Show tools', async () => {
          toolsOf[c.name] = { text: 'Asking…' };
          connectors.render(root);
          try { const t = (await api('GET', `/api/connectors/${c.name}/tools`)).tools; toolsOf[c.name] = { text: t.length ? t.map((x) => x.name).join(', ') : 'It offers no tools.' }; }
          catch (e) { toolsOf[c.name] = { text: e.message, bad: true }; }
          connectors.render(root);
        }, 'small'),
        button('Remove', async () => (await ask(`Remove the connector "${c.name}"?`, { yes: 'Remove', danger: true })) && api('DELETE', `/api/connectors/${c.name}`).catch(oops), 'small quiet danger'),
      ]));
    });
    if (!store.system.connectors.length) list.append(hint('No connector yet.'));

    const form = card('Add a connector', 'fields');
    const name = input('homeassistant');
    const kind = el('select', 'in');
    kind.append(new Option('Reachable over HTTP', 'http'), new Option('Started as a local program', 'program'));
    const url = input('https://host/mcp');
    const header = input('Authorization: Bearer … (optional)', 'password');
    const command = input('npx -y @some/mcp-server');
    const env = Object.assign(el('textarea', 'in'), { placeholder: 'API_KEY=… (one per line, optional)' });
    const status = el('span');
    const rows = { http: [field('Address', url), field('Header', header)], program: [field('Command', command), field('Environment', env)] };
    const show = () => { for (const [k, group] of Object.entries(rows)) group.forEach((r) => { r.hidden = k !== kind.value; }); };
    kind.onchange = show;
    const actions = el('div', 'row-actions');
    actions.append(status, button('Add', async () => {
      const c = { name: name.value.trim() };
      if (kind.value === 'http') {
        c.url = url.value.trim();
        const cut = header.value.indexOf(':');
        if (cut > 0) c.headers = { [header.value.slice(0, cut).trim()]: header.value.slice(cut + 1).trim() };
      } else {
        const parts = command.value.trim().split(/\s+/);
        Object.assign(c, { command: parts[0], args: parts.slice(1), env: Object.fromEntries(env.value.split('\n').map((l) => l.trim()).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) });
      }
      status.textContent = 'Connecting…';
      try {
        const out = await post('/api/connectors', c);
        document.activeElement?.blur();
        toast(out.tools?.error ? `Saved, but it does not answer: ${out.tools.error}` : `"${c.name}" is ready with ${out.tools.length} tools`, !!out.tools?.error);
        connectors.render(root);
      } catch (e) { status.textContent = e.message; }
    }, 'primary'));
    form.append(field('Name', name), field('Kind', kind), ...rows.http, ...rows.program, actions);
    show();
    list.append(form, hint('Connectors are MCP servers your apps can use. Their credentials stay here and never enter an app. To use one, mention it: "Build an app that uses the homeassistant connector to …".'));
    paint(root, head('Connectors', 'Bridges to systems that already speak MCP, shared by all your apps.'), list);
  },
};

// ---- gallery ------------------------------------------------------------------------
export const gallery = {
  async render(root) {
    const top = head('Gallery', 'Apps ready to install. Whatever you install arrives switched off: it runs only after you have reviewed and approved it.');
    if (!root.querySelector('.items')) paint(root, top, hint('Loading…'));
    const list = el('div', 'items');
    try {
      const all = (await api('GET', '/api/gallery')).modules;
      all.forEach((g) => list.append(item(g.name, [g.description, el('p', 'result', `v${g.version} · ${g.source}${g.published ? ' · published ' + g.published : ''}`)], [
        button('Install', async () => { try { location.hash = `#/app/${(await post(`/api/gallery/${g.id}/install`)).id}`; } catch (e) { oops(e); } }, 'small'),
      ])));
      if (!all.length) list.append(hint('The gallery is empty.'));
    } catch (e) { list.append(hint(e.message)); }
    list.append(hint('To share one of your apps, open it, go to Settings and press Publish: a clean copy (no data, settings or secrets) is written to the gallery folder beside the server, which you can share through git.'));
    if (pageIs('gallery')) paint(root, top, list);
  },
};

// ---- activity ---------------------------------------------------------------------------
const kinds = { op: 'call', notify: 'notice', build: 'build', system: 'system', auto: 'auto', event: 'event' };
let filter = '';
export const activity = {
  render(root) {
    const stick = root.scrollTop + root.clientHeight >= root.scrollHeight - 40;
    const filters = el('div', 'filters');
    [['', 'Everything'], ['op', 'Calls'], ['event', 'Events'], ['notify', 'Notices'], ['auto', 'Automations'], ['build', 'Builds'], ['bad', 'Failures']].forEach(([key, label]) => {
      filters.append(button(label, () => { filter = key; activity.render(root); }, 'small quiet' + (filter === key ? ' on' : '')));
    });
    const feed = el('div', 'card feed');
    const rows = store.feed.filter((f) => !filter || (filter === 'bad' ? !f.ok : f.kind === filter));
    rows.forEach((f) => {
      const row = el('div', `f-${f.kind}${f.ok ? '' : ' bad'}`);
      row.title = when(f.ts);
      row.append(el('time', '', clock(f.ts)), el('i', '', kinds[f.kind] || f.kind), el('b', '', appName(f.module)), el('span', '', f.text));
      feed.append(row);
    });
    if (!rows.length) feed.append(el('p', 'muted', 'Nothing yet.'));
    paint(root, head('Activity', 'Everything that happens in your home, as it happens. Ask Jarvis "what happened last night?" for a summary.'), filters, feed);
    if (stick) root.scrollTop = root.scrollHeight;
  },
};
