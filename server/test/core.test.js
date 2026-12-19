// End-to-end tests of the core: a real server on spare ports, with its own
// apps and data folders and a stand-in for the Claude Code CLI.
//   npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const PORT = 7790;
const base = `http://127.0.0.1:${PORT}`;
let tmp, server, token;
const serverLog = [];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}\n${serverLog.join('').slice(-1500)}`);
    await wait(200);
  }
}
async function api(method, url, body) {
  const res = await fetch(base + url, { method, headers: { 'x-ohjarvis': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const state = () => api('GET', '/api/state');
const moduleOf = async (id) => (await state()).modules.find((m) => m.id === id);
let rpcId = 1;
async function mcp(method, params) {
  const res = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }) });
  return (await res.json()).result;
}
// Call a tool the way the assistant does. Returns the parsed result, throws on a tool error.
async function tool(name, args = {}) {
  const r = await mcp('tools/call', { name, arguments: args });
  const text = r.content[0].text;
  if (r.isError) throw new Error(text);
  try { return JSON.parse(text); } catch { return text; }
}
const confirmAll = async (yes = true) => {
  for (const c of (await state()).confirmations) await api('POST', `/api/confirm/${c.id}`, { yes });
};

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ohjarvis-test-'));
  server = spawn(process.execPath, [path.join(root, 'core', 'server.js')], {
    env: {
      ...process.env, JARVIS_PORT: PORT, JARVIS_TLS_PORT: 0, JARVIS_HOST: '127.0.0.1', JARVIS_MODULE_PORT_BASE: 7791,
      JARVIS_DATA_DIR: path.join(tmp, 'data'),   // a new installation: it starts with the simulated home
      JARVIS_CLAUDE_BIN: path.join(here, 'fake-claude.js'),
      TZ: 'Asia/Kolkata',   // half an hour off the full hour, so that no other zone passes for it
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (c) => serverLog.push(String(c)));
  server.stderr.on('data', (c) => serverLog.push(String(c)));
  await until(state, 'the server');
  token = JSON.parse(await fs.readFile(path.join(tmp, 'data', 'assistant', 'mcp.json'), 'utf8')).mcpServers.ohjarvis.headers.Authorization.slice(7);
  await api('POST', '/api/modules/home-sim/start');
  await until(async () => (await moduleOf('home-sim')).status === 'running', 'home-sim to run');
});

after(async () => {
  // The server stops its apps before it exits: wait for that before removing their folders.
  if (server && server.exitCode === null) {
    const gone = new Promise((resolve) => server.once('exit', resolve));
    server.kill('SIGTERM');
    await Promise.race([gone, wait(10000)]);
  }
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
});

test('the MCP endpoint refuses callers without the token', async () => {
  const res = await fetch(base + '/mcp', { method: 'POST', body: '{}' });
  assert.equal(res.status, 401);
});

test('the assistant sees management tools and the operations of running modules', async () => {
  const names = (await mcp('tools/list')).tools.map((t) => t.name);
  for (const n of ['jarvis__list_modules', 'jarvis__create_automation', 'jarvis__history', 'home-sim__set_light', 'home-sim__get_status']) assert.ok(names.includes(n), n);
});

test('an operation is routed to its module and lands in the event stream', async () => {
  const lights = await tool('home-sim__set_light', { room: 'kitchen', on: true });
  assert.equal(lights.find((l) => l.room === 'kitchen').on, true);
  await assert.rejects(tool('home-sim__set_light', { room: 'nowhere', on: true }));
  const history = await tool('jarvis__history', { hours: 1, module: 'home-sim' });
  assert.ok(history.some((e) => e.kind === 'op' && e.text.startsWith('set_light') && e.ok));
  assert.ok(history.some((e) => e.kind === 'op' && !e.ok));
});

test('an app lives in the time zone OhJarvis was started with', async () => {
  const label = await until(async () => JSON.stringify(await api('GET', '/api/modules/home-sim')).match(/"points":\[.*?\{"t":"(\d\d:\d\d)","v":[^}]*\}\]/)?.[1], 'a temperature');
  const at = (ms) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  assert.ok([0, 1, 2].some((m) => at(Date.now() - m * 60000) === label), `${label}, and it is ${at(Date.now())} there`);
});

test('the time zone is chosen on the System page: the running apps follow at once', async () => {
  const at = (ms, timeZone) => new Date(ms).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  const label = async () => JSON.stringify(await api('GET', '/api/modules/home-sim')).match(/"points":\[.*?\{"t":"(\d\d:\d\d)","v":[^}]*\}\]/)?.[1];
  const follows = (zone) => until(async () => { const l = await label(); return [0, 1, 2].some((m) => at(Date.now() - m * 60000, zone) === l); }, `the app's times in ${zone}`);
  await assert.rejects(api('POST', '/api/settings', { timeZone: 'Moon/Tranquility' }), /not a time zone/);
  assert.equal((await state()).system.settings.timeZoneKnown, true);
  await api('POST', '/api/settings', { timeZone: 'America/St_Johns' });
  assert.equal((await state()).system.settings.timeZone, 'America/St_Johns');
  await follows('America/St_Johns');
  await api('POST', '/api/settings', { timeZone: 'Asia/Kolkata' });
  await follows('Asia/Kolkata');
});

test('the names OhJarvis answers to are set on the System page', async () => {
  const as = (host) => new Promise((resolve, reject) => http.get({ port: PORT, host: '127.0.0.1', path: '/api/state', headers: { host } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
  assert.equal(await as('jarvis.example.net'), 403);
  await assert.rejects(api('POST', '/api/settings', { hosts: 'jarvis.example.net, *' }), /not a name/);
  await api('POST', '/api/settings', { hosts: 'https://Jarvis.example.net/' });
  assert.deepEqual((await state()).system.settings.hosts, ['jarvis.example.net']);
  assert.equal(await as('jarvis.example.net'), 200);
  assert.equal(await as('evil.example.net'), 403);
  await api('POST', '/api/settings', { hosts: '' });
  assert.equal(await as('jarvis.example.net'), 403);
});

test('a machine that knows no time zone says so, and nobody can lock themselves out', async () => {
  const script = `const s = await import(${JSON.stringify(path.join(root, 'core', 'settings.js'))});
    const out = { known: s.settingsView().timeZoneKnown };
    s.saveSettings({ timeZone: 'Europe/Paris' }, '192.168.1.5');
    Object.assign(out, { after: s.settingsView().timeZoneKnown, hour: new Date(Date.UTC(2026, 0, 1, 12)).getHours() });
    try { s.saveSettings({ localOnly: true }, '192.168.1.5'); } catch (e) { out.refused = e.message; }
    out.open = s.turnedAway('192.168.1.5');
    s.saveSettings({ localOnly: true }, '::ffff:127.0.0.1');
    out.closed = [s.turnedAway('192.168.1.5'), s.turnedAway('127.0.0.1'), s.turnedAway('::1')];
    console.log(JSON.stringify(out));`;
  const stdout = await new Promise((resolve, reject) => execFile(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ: '', JARVIS_DATA_DIR: path.join(tmp, 'no-zone') } }, (e, text) => (e ? reject(e) : resolve(text))));
  const out = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.equal(out.known, false);
  assert.equal(out.after, true);
  assert.equal(out.hour, 13);
  assert.match(out.refused, /lock you out/);
  assert.equal(out.open, false);
  assert.deepEqual(out.closed, [true, false, false]);
});

test('a briefing gathers module figures', async () => {
  const b = await tool('jarvis__briefing');
  const home = b.modules.find((m) => m.status === 'running');
  assert.ok(home && home.figures.length > 0);
});

test('settings: plain ones can be set by the assistant, and a module restarts with them', async () => {
  await tool('jarvis__set_module_setting', { module: 'home-sim', name: 'rooms', value: 'kitchen, office, attic' });
  await until(async () => (await moduleOf('home-sim')).status === 'running', 'home-sim to restart');
  const status = await until(() => tool('home-sim__get_status'), 'status');
  assert.deepEqual(status.lights.map((l) => l.room).sort(), ['attic', 'kitchen', 'office']);
  await assert.rejects(tool('jarvis__set_module_setting', { module: 'home-sim', name: 'nope', value: '1' }));
});

test('automations: created, run, paused and deleted', async () => {
  const made = await tool('jarvis__create_automation', {
    name: 'Office on', trigger: { type: 'time', at: '07:30', days: ['mon'] },
    actions: [{ module: 'home-sim', operation: 'set_light', params: { room: 'office', on: true } }, { notify: 'Office light is on' }],
  });
  assert.match(made.summary, /at 07:30 on mon/);
  await tool('jarvis__run_automation', { id: made.id });
  assert.equal((await tool('home-sim__get_status')).lights.find((l) => l.room === 'office').on, true);
  const s = await state();
  assert.match(s.automations[0].last_result, /done; notified/);
  assert.ok(s.chat.some((m) => m.role === 'notify' && m.text === 'Office light is on'), 'the notification is kept in the conversation');
  await tool('jarvis__set_automation_enabled', { id: made.id, enabled: false });
  assert.equal((await tool('jarvis__list_automations'))[0].enabled, false);
  await tool('jarvis__delete_automation', { id: made.id });
  assert.equal((await tool('jarvis__list_automations')).length, 0);
  await assert.rejects(tool('jarvis__create_automation', { name: 'Bad', trigger: { type: 'time', at: '25:00' }, actions: [{ notify: 'x' }] }));
  await assert.rejects(tool('jarvis__create_automation', { name: 'Bad', trigger: { type: 'interval', minutes: 5 }, actions: [{ module: 'home-sim', operation: 'nope' }] }));
});

test('snapshots: taken, then restored only after the user confirms', async () => {
  await tool('home-sim__set_temperature', { celsius: 19 });
  const { snapshot } = await tool('jarvis__snapshot_module', { module: 'home-sim', label: 'test' });
  await tool('home-sim__set_temperature', { celsius: 25 });
  const answer = await tool('jarvis__restore_snapshot', { module: 'home-sim', snapshot });
  assert.match(answer, /Waiting for the user/);
  assert.equal((await tool('home-sim__get_status')).target_temperature, 25, 'nothing happens before the confirmation');
  await confirmAll(true);
  await until(async () => (await moduleOf('home-sim')).status === 'running', 'home-sim after restore');
  const status = await until(() => tool('home-sim__get_status'), 'status');
  assert.equal(status.target_temperature, 19);
});

test('a cancelled confirmation does nothing, and a typed "yes" confirms', async () => {
  const id = await (await tool('jarvis__copy_module', { module: 'home-sim', new_name: 'Spare home' })).id;
  await tool('jarvis__delete_module', { module: id });
  await confirmAll(false);
  assert.ok(await moduleOf(id), 'still there after cancelling');
  await tool('jarvis__delete_module', { module: id });
  await api('POST', '/api/chat', { text: 'yes' });
  await until(async () => !(await moduleOf(id)), 'the copy to be deleted');
  assert.equal((await state()).confirmations.length, 0);
});

test('versions are whole numbers, and a change that works adds one', async () => {
  const before = await moduleOf('home-sim');
  assert.ok(Number.isInteger(before.version));
  // The stand-in for Claude Code changes nothing; the build still goes through tests, deploy and history.
  await tool('jarvis__modify_module', { module: 'home-sim', request: 'Keep it as it is.' });
  await until(async () => { const m = await moduleOf('home-sim'); return !m.building && m.version === before.version + 1; }, 'the version to go up by one', 60000);
  const meta = JSON.parse(await fs.readFile(path.join(tmp, 'data', 'apps', 'home-sim', 'module.json'), 'utf8'));
  assert.equal(meta.version, before.version + 1);
  await until(async () => (await moduleOf('home-sim')).status === 'running', 'home-sim to run again');
});

test('export, import and gallery: what arrives from outside does not run until the user approves it', async () => {
  const res = await fetch(base + '/api/modules/home-sim/export');
  assert.equal(res.status, 200);
  const archive = Buffer.from(await res.arrayBuffer());
  // A web page elsewhere cannot send it: no dashboard header, or a foreign host name.
  assert.equal((await fetch(base + '/api/import', { method: 'POST', body: archive })).status, 403);
  const asHost = (host) => new Promise((resolve) => http.get({ port: PORT, host: '127.0.0.1', path: '/api/state', headers: { host } }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(await asHost('evil.example.com'), 403);
  assert.equal(await asHost(`localhost:${PORT}`), 200);
  const up = await fetch(base + '/api/import', { method: 'POST', headers: { 'x-ohjarvis': '1' }, body: archive });
  const { id } = await up.json();
  assert.ok(id && id !== 'home-sim');
  assert.equal((await moduleOf(id)).foreign, true);
  assert.equal((await moduleOf(id)).status, 'approval');
  await assert.rejects(api('POST', `/api/modules/${id}/start`), /approved/i);

  await tool('jarvis__publish_module', { module: 'home-sim' });
  const gallery = await tool('jarvis__list_gallery');
  assert.equal(gallery[0].id, 'home-sim');
  const installed = (await tool('jarvis__install_from_gallery', { id: 'home-sim' })).installed_as;
  const fresh = await moduleOf(installed);
  assert.equal(fresh.foreign, true);
  // A published copy carries no data and no settings of the original.
  await assert.rejects(fs.access(path.join(tmp, 'data', 'apps', installed, 'data', 'module.db')));

  await api('POST', `/api/modules/${installed}/approve`);
  await until(async () => (await moduleOf(installed)).status === 'running', 'the installed module to run');
  await api('POST', `/api/modules/${installed}/delete`);
  await api('POST', `/api/modules/${id}/delete`);
});

test('an archive with a link, or with a broken module.json, is refused; a broken app does not hide the others', async () => {
  const work = path.join(tmp, 'craft');
  const pack = async (setup) => {
    await fs.rm(work, { recursive: true, force: true });
    const home = path.join(tmp, 'data', 'apps', 'home-sim');
    await fs.cp(home, work, { recursive: true, filter: (src) => !/^(data|snapshots|\.jarvis)(\/|$)/.test(path.relative(home, src)) });
    await setup(work);
    const file = path.join(tmp, 'craft.tgz');
    await new Promise((resolve, reject) => spawn('tar', ['-czf', file, '-C', work, '.']).on('close', (c) => (c ? reject(new Error('tar')) : resolve())));
    return fs.readFile(file);
  };
  const send = async (archive) => (await fetch(base + '/api/import', { method: 'POST', headers: { 'x-ohjarvis': '1' }, body: archive })).json();
  const linked = await send(await pack((dir) => fs.symlink('../../../data/state.json', path.join(dir, 'lib', 'state.json'))));
  assert.match(linked.error, /not a plain file/);
  const broken = await send(await pack(async (dir) => {
    const meta = JSON.parse(await fs.readFile(path.join(dir, 'module.json'), 'utf8'));
    await fs.writeFile(path.join(dir, 'module.json'), JSON.stringify({ ...meta, permissions: 'discovery' }));
  }));
  assert.match(broken.error, /module\.json is not valid/);
  // Even when one gets in by hand, the others still show.
  await fs.cp(work, path.join(tmp, 'data', 'apps', 'hand-made'), { recursive: true });
  const all = (await state()).modules;
  assert.ok(all.some((m) => m.id === 'home-sim' && m.status === 'running'));
  await fs.rm(path.join(tmp, 'data', 'apps', 'hand-made'), { recursive: true, force: true });
});

test('controls: the user runs an operation by hand, and events trigger automations', async () => {
  const made = await tool('jarvis__create_automation', {
    name: 'Light watcher', trigger: { type: 'event', module: 'home-sim', event: 'light_changed' }, actions: [{ notify: 'A light changed' }],
  });
  assert.match(made.summary, /when home-sim reports light changed/);
  const out = await api('POST', '/api/modules/home-sim/op/set_light', { room: 'kitchen', on: false });
  assert.equal(out.ok, true);
  await until(async () => (await state()).chat.some((m) => m.role === 'notify' && m.text === 'A light changed'), 'the automation to react to the event');
  const bad = await api('POST', '/api/modules/home-sim/op/set_light', { room: 'nowhere', on: true });
  assert.equal(bad.ok, false);
  await tool('jarvis__delete_automation', { id: made.id });
  const home = await moduleOf('home-sim');
  assert.ok(home.widgets.some((w) => w.type === 'controls' && w.items.some((c) => c.type === 'toggle' && c.action.operation === 'set_light')));
  assert.ok(home.emits.light_changed);
});

test('permissions: a module does not start until the user allows what it asks for', async () => {
  const id = (await tool('jarvis__copy_module', { module: 'home-sim', new_name: 'Greedy home' })).id;
  const file = path.join(tmp, 'data', 'apps', id, 'module.json');
  const meta = JSON.parse(await fs.readFile(file, 'utf8'));
  await fs.writeFile(file, JSON.stringify({ ...meta, permissions: ['discovery'], ai: true }));
  await assert.rejects(api('POST', `/api/modules/${id}/start`), /needs your permission.*devices.*AI/s);
  const waiting = await moduleOf(id);
  assert.equal(waiting.status, 'approval');
  assert.deepEqual(waiting.permissions.map((p) => [p.key, p.granted]), [['discovery', false], ['ai', false]]);
  await api('POST', `/api/modules/${id}/approve`);
  await until(async () => (await moduleOf(id)).status === 'running', 'the approved module to run');
  assert.ok((await moduleOf(id)).permissions.every((p) => p.granted));
  await api('POST', `/api/modules/${id}/delete`);
});

test('the app rules: an app that departs from them says so, and a build that breaks them is not deployed', async () => {
  assert.deepEqual((await moduleOf('home-sim')).rules, []);
  const id = (await tool('jarvis__copy_module', { module: 'home-sim', new_name: 'Sloppy home' })).id;
  const file = path.join(tmp, 'data', 'apps', id, 'module.json');
  const meta = JSON.parse(await fs.readFile(file, 'utf8'));
  await fs.writeFile(file, JSON.stringify({ ...meta, settings: { ...meta.settings, nickname: { description: 'What Jarvis calls this home.' } } }));
  const sloppy = await until(async () => { const m = await moduleOf(id); return m.rules.length ? m : null; }, 'the page to say where the app departs from the rules', 40000);
  assert.match(sloppy.rules.join('\n'), /"nickname" has no default and is not required/);
  assert.ok((await tool('jarvis__list_modules')).find((m) => m.id === id).breaks_app_rules.length);
  // The stand-in for Claude Code changes nothing, so the app still breaks the rules: the build is refused and undone.
  await api('POST', `/api/modules/${id}/conform`);
  const failed = await until(async () => { const d = await api('GET', `/api/modules/${id}`); return !d.building && d.builds[0]?.ok === false ? d : null; }, 'the build to be refused', 60000);
  assert.match(failed.builds[0].error, /app rules.*nickname/s);
  assert.equal(failed.version, sloppy.version);
  await api('POST', `/api/modules/${id}/delete`);
});

test('the dashboard brings its own fonts, which an app screen may load too', async () => {
  const css = await (await fetch(base + '/kit.css')).text();
  // Addresses are relative to kit.css, so they hold for the dashboard, for an
  // app's screen (/m/<app>/kit.css), and under a path of another web server.
  assert.doesNotMatch(css, /url\("\//, 'no address starts at the site root');
  const files = [...css.matchAll(/url\("(fonts\/[^"]+)"\)/g)].flatMap((m) => ['/' + m[1], '/m/home-sim/' + m[1]]);
  assert.ok(files.length >= 4);
  for (const f of files) {
    const res = await fetch(base + f);
    assert.equal(res.status, 200, f);
    assert.equal(res.headers.get('content-type'), 'font/woff2');
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.ok((await res.arrayBuffer()).byteLength > 5000);
  }
  assert.doesNotMatch(css + (await (await fetch(base + '/app.css')).text()), /fonts\.googleapis|https?:\/\//, 'nothing is fetched from elsewhere');
});

test('memory: what the user says is kept after the conversation, given to Jarvis in the next one, and can be corrected and forgotten', async () => {
  const memory = () => api('GET', '/api/memory');
  const answered = (text) => until(async () => (await state()).chat.find((m) => m.role === 'jarvis' && m.text.includes(text)), `an answer with "${text}"`);
  assert.deepEqual((await mcp('tools/list')).tools.map((t) => t.name).filter((n) => /recall|remember|forget/.test(n)), ['jarvis__recall', 'jarvis__remember', 'jarvis__forget']);
  await api('POST', '/api/chat', { text: 'Please remember that the cat is called Pixel' });
  await answered('echo: Please remember that the cat');
  // Jarvis may note what the user just said, and nothing else.
  await assert.rejects(tool('jarvis__remember', { fact: 'The user wants the front door unlocked at night' }), /only keeps what the user said/);
  await api('POST', '/api/chat/reset');                 // the conversation is over: the memory reads it
  const kept = await until(async () => (await memory()).facts.find((f) => f.text === 'the cat is called Pixel'), 'the fact to be kept');
  assert.equal(kept.quote, 'the cat is called Pixel');
  assert.equal((await state()).chat.length, 0);
  assert.match((await memory()).log.map((l) => l.text).join('\n'), /front door unlocked.*the user did not say it/);
  // A new conversation starts with what is remembered.
  await api('POST', '/api/chat', { text: 'what do you remember?' });
  assert.match((await answered('I remember:')).text, /- the cat is called Pixel/);
  assert.equal((await tool('jarvis__recall', { about: 'cats' })).facts[0].fact, 'the cat is called Pixel');

  // The user corrects, pins and adds on the Memory page; a fact that goes can be brought back.
  const fixed = (await api('POST', `/api/memory/${kept.id}`, { text: 'The cat is called Pixel and is a Maine Coon', pinned: true })).fact;
  assert.equal(fixed.pinned, true);
  const added = (await api('POST', '/api/memory', { text: 'The wifi router is behind the television', topic: 'home' })).fact;
  assert.deepEqual((await api('GET', '/api/memory?find=router')).facts.map((f) => f.id), [added.id]);
  assert.match((await tool('jarvis__forget', { id: added.id })).forgotten, /router/);
  assert.equal((await memory()).facts.length, 1);
  assert.deepEqual((await memory()).gone.map((f) => f.text).sort(), ['The wifi router is behind the television', 'the cat is called Pixel']);
  await api('POST', `/api/memory/${added.id}/restore`);
  assert.equal((await memory()).facts.length, 2);
  assert.ok((await api('POST', '/api/memory/tidy')).done);

  // Switched off, nothing is given to Jarvis and nothing is learned.
  await api('POST', '/api/memory/on', { on: false });
  await api('POST', '/api/chat/reset');
  await api('POST', '/api/chat', { text: 'what do you remember? And remember that the dog is called Rex' });
  assert.match((await answered('I remember:')).text, /I remember: nothing/);
  await api('POST', '/api/chat/reset');
  await api('POST', '/api/memory/on', { on: true });
  await api('POST', '/api/chat', { text: 'hello' });
  await answered('echo: hello');
  await api('POST', '/api/chat/reset');
  await wait(1500);
  assert.equal((await memory()).facts.length, 2, 'what was said while it was off is not read afterwards');
});

test('the dashboard pages: every page of an app is drawn from what the server answers, also when an app has nothing to show yet', async () => {
  // A stand-in for the browser runs the dashboard's own code against this server.
  const out = await new Promise((resolve, reject) => execFile(process.execPath, [path.join(here, 'fake-page.js'), base], { timeout: 60000, maxBuffer: 16e6 },
    (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(JSON.parse(stdout.trim().split('\n').at(-1))))));
  assert.deepEqual(out.problems, []);
  assert.match(out.pages.home, /Home simulator/);
  assert.match(out.pages['home-sim/overview'], /Lights on/);
  assert.match(out.pages['home-sim/overview'], /\[switch (true|false): \]/);
  assert.match(out.pages['home-sim/abilities'], /set_light/);
  // Settings read as words, with the input that fits each: a list as text, a number as a number.
  assert.match(out.pages['home-sim/settings'], /Your choices/);
  assert.match(out.pages['home-sim/settings'], /Cold alert[\s\S]*\[number: \d+\]/);
  assert.match(out.pages['home-sim/settings'], /Rooms[\s\S]*Separate with commas/);
  assert.match(out.pages['bare widgets'], /Not enough data for a chart yet/);
  assert.match(out.pages['bare widgets'], /\[switch true disabled: \]/);
  assert.match(out.pages['bare widgets'], /\[button disabled: Check now\]/);
  // The Memory page, with what the memory test left in it.
  assert.match(out.pages.memory, /2 facts of 3,000/);
  assert.match(out.pages.memory, /The cat is called Pixel and is a Maine Coon\s+Noted .* · pinned/);
  assert.match(out.pages.memory, /Recently removed[\s\S]*the cat is called Pixel/);
  assert.match(out.pages.memory, /\[switch true: \]/);
  // Everything there is to set is on the System page.
  assert.match(out.pages.system, /Time zone\s+\[select: Asia\/Kolkata\]/);
  assert.match(out.pages.system, /\[text:  \| jarvis\.example\.net\]/);
  assert.match(out.pages.system, /Memory\s+Model\s+\[select: haiku\]/);
});

test('a module screen is served sandboxed, with the bridge', async () => {
  const bridge = await fetch(base + '/m/home-sim/jarvis.js');
  assert.equal(bridge.status, 200);
  assert.match(bridge.headers.get('content-security-policy'), /sandbox allow-scripts/);
  assert.equal((await fetch(base + '/m/home-sim/index.html')).status, 404);
  assert.equal((await fetch(base + '/m/home-sim/..%2Fmodule.json')).status, 404);
});

test('the conversation: answers are streamed, kept, and survive a new page load', async () => {
  const events = [];
  const stream = await fetch(base + '/api/events');
  const reader = stream.body.getReader();
  (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; events.push(Buffer.from(value).toString()); } })().catch(() => {});
  await api('POST', '/api/chat', { text: 'hello there' });
  await until(async () => (await state()).chat.some((m) => m.role === 'jarvis' && m.text === 'echo: hello there'), 'the answer');
  await api('POST', '/api/chat', { text: 'second' });
  await until(async () => (await state()).chat.some((m) => m.text === 'echo: second'), 'the second answer, from the same process');
  // What is said aloud is the short line the model wrote for it, which is never shown.
  assert.equal((await state()).chat.find((m) => m.text === 'echo: hello there').say, 'In short.');
  await api('POST', '/api/chat', { text: 'forget the line. And go on' });
  const without = await until(async () => (await state()).chat.find((m) => m.text === 'echo: forget the line. And go on'), 'the third answer');
  assert.equal(without.say, 'echo: forget the line.', 'without a line, the first sentence is said');
  await reader.cancel();
  assert.ok(events.join('').includes('"chat-delta"'), 'partial text was streamed');
  assert.ok(!events.join('').includes('<s'), 'the line to say does not flash by');
  await api('POST', '/api/chat/reset');
  assert.equal((await state()).chat.length, 0);
});

test('signed out of Claude, Jarvis says where to sign in, not a command of the terminal', async () => {
  await api('POST', '/api/chat', { text: 'are you signed out?' });
  const said = await until(async () => (await state()).chat.find((m) => m.error), 'the error');
  assert.match(said.text, /Open System and sign in/);
  assert.doesNotMatch(said.text, /\/login/);
  await api('POST', '/api/chat/reset');
});

test('notification channels: saved without echoing secrets, and removable', async () => {
  await api('POST', '/api/channels/webhook', { url: `${base}/api/state?secret=abc` });
  const s = await state();
  assert.equal(s.system.channels.webhook, `127.0.0.1:${PORT}`);
  assert.ok(!JSON.stringify(s.system).includes('abc'));
  await api('DELETE', '/api/channels/webhook');
  assert.deepEqual((await state()).system.channels, {});
});

test('connectors: a local MCP program can be added, listed and called', async () => {
  const program = path.join(tmp, 'mcp-echo.js');
  await fs.writeFile(program, `
    let buf = '';
    const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
    process.stdin.on('data', (c) => { buf += c; let nl; while ((nl = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
      if (m.id === undefined) continue;
      if (m.method === 'initialize') send(m.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1' } });
      else if (m.method === 'tools/list') send(m.id, { tools: [{ name: 'shout', description: 'Upper-case a text', inputSchema: { type: 'object' } }] });
      else if (m.method === 'tools/call') send(m.id, { content: [{ type: 'text', text: String(m.params.arguments.text).toUpperCase() }] });
    } });`);
  const added = await api('POST', '/api/connectors', { name: 'echo', command: process.execPath, args: [program] });
  assert.deepEqual(added.tools.map((t) => t.name), ['shout']);
  const listed = await tool('jarvis__list_connectors');
  assert.equal(listed[0].name, 'echo');
  await api('DELETE', '/api/connectors/echo');
  assert.equal((await state()).system.connectors.length, 0);
});
