// The app rules: what is checked by reading an app's folder (core/contract.js),
// what the framework checks while running its tests (runtime/design.js), and
// what an app's process is kept from doing (runtime/host.js).
//   npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check } from '../core/contract.js';
import { lintDashboard, lintOperations, normalise, LIMITS } from '../runtime/design.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let tmp;
before(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ohjarvis-rules-')); });
after(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

// A copy of the simulated home, as it ships.
async function copyOfHome(id) {
  const dir = path.join(tmp, id);
  await fs.cp(path.join(root, 'seed', 'apps', 'home-sim'), dir, { recursive: true });
  const file = path.join(dir, 'module.json');
  const meta = JSON.parse(await fs.readFile(file, 'utf8'));
  const save = (change) => fs.writeFile(file, JSON.stringify({ ...meta, id, ...change }, null, 2));
  await save({});
  return { dir, meta, save };
}

// Runs an app's tests the way OhJarvis does: the framework, in the sandbox, in test mode.
async function runTests(dir, env = {}) {
  const data = path.join(tmp, `data-${path.basename(dir)}-${Date.now()}`);
  await fs.mkdir(data, { recursive: true });
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ['--disable-warning=ExperimentalWarning', '--permission', `--allow-fs-read=${dir}`, `--allow-fs-read=${path.join(root, 'runtime')}`, `--allow-fs-read=${data}`, `--allow-fs-write=${data}`, '--allow-net', path.join(root, 'runtime', 'host.js')],
      { cwd: dir, timeout: 60000, env: { PATH: process.env.PATH, MODULE_DIR: dir, DATA_DIR: data, PORT: '0', JARVIS_TEST: '1', MODULE_TOKEN: 'test', CORE_URL: 'http://127.0.0.1:9', ...env } },
      (err, stdout, stderr) => {
        const line = stdout.split('\n').findLast((l) => l.startsWith('JARVIS_TEST_RESULT '));
        if (!line) return reject(new Error(`no test result\n${stdout}\n${stderr}`));
        resolve(JSON.parse(line.slice('JARVIS_TEST_RESULT '.length)));
      });
  });
}
const verdict = (results) => results.find((r) => r.rules);

test('the included app follows the rules', async () => {
  const { dir } = await copyOfHome('home-ok');
  assert.deepEqual(await check(dir, 'home-ok'), []);
  const results = await runTests(dir);
  assert.ok(results.length > 1);
  assert.deepEqual(results.filter((r) => !r.ok), []);
  assert.equal(verdict(results).ok, true);
});

test('the layout, the settings and the box are checked by reading the app', async () => {
  const { dir, meta, save } = await copyOfHome('home-bad');
  await save({
    framework: 2,
    settings: {
      ...meta.settings,
      api_token: { description: 'The token of the home hub, from its admin page.', required: true },
      Refresh: { description: 'short' },
      region: { description: 'Which region the home is in, for the forecast.', type: 'string', required: true, default: 'eu' },
    },
    events: { ...meta.events, never_sent: 'Declared here, but nothing in the code announces it.' },
  });
  await fs.writeFile(path.join(dir, 'notes.txt'), 'a stray file');
  await fs.rm(path.join(dir, 'tests.js'));
  await fs.appendFile(path.join(dir, 'operations.js'), `
// fetch('http://in-a-comment') is not code
export const extra = async (jarvis) => { await fetch('http://example.invalid'); jarvis.emit('undeclared_event', {}); return process.env.HOME; };
`);
  const problems = (await check(dir, 'home-bad')).join('\n');
  for (const expected of [/"notes\.txt" is not part of the app layout/, /tests\.js is missing/, /"framework" is 2/, /"api_token" looks like a credential/, /"Refresh" must be named in snake_case/,
    /"Refresh" needs a description/, /"region" is both required and has a default/, /operations\.js calls fetch directly/, /operations\.js uses process\.env/,
    /"undeclared_event" is announced in the code but not declared/, /"never_sent" is declared in module\.json but the code never announces it/]) assert.match(problems, expected);
  assert.equal((problems.match(/calls fetch directly/g) || []).length, 1, 'a comment is not code');
});

test('a dashboard is held to the design rules, and its actions to the operations', () => {
  const operations = new Map([
    ['set_light', { params: { room: { type: 'string', required: true }, on: { type: 'boolean', required: true } } }],
    ['add_room', { params: { name: { type: 'string', required: true } } }],
  ]);
  const good = [
    { type: 'stat', label: 'Lights on', value: '1 of 2', status: 'ok' },
    { type: 'controls', title: 'Lights', items: [{ type: 'toggle', label: 'Kitchen', on: true, action: { operation: 'set_light', params: { room: 'kitchen' } } }] },
    { type: 'form', title: 'Add a room', submit: 'Add', action: { operation: 'add_room' }, fields: [{ name: 'name', label: 'Name' }] },
    { type: 'chart', title: 'Temperature', unit: '°C', points: [] },
  ];
  assert.deepEqual(lintDashboard(good, operations), []);

  const bad = lintDashboard([
    { type: 'stat', label: 'The temperature measured in the living room', value: 21 },
    { type: 'sparkle', title: 'Unknown' },
    { type: 'table', title: 'Wide', columns: ['a', 'b', 'c', 'd', 'e'], rows: [] },
    { type: 'list', items: [] },
    { type: 'controls', title: 'Lights', items: [
      { type: 'toggle', label: 'Hall', on: false, action: { operation: 'switch_light', params: { room: 'hall' } } },
      { type: 'toggle', label: 'Attic', on: false, action: { operation: 'set_light' } },
      { type: 'button', label: 'Go', action: { operation: 'set_light', params: { room: 'attic', on: true, colour: 'red' } } },
    ] },
  ], operations).join('\n');
  for (const expected of [/at most 18/, /sparkle/, /5 columns; at most 4/, /title/, /switch_light/, /room/, /colour/]) assert.match(bad, expected);
  assert.match(lintDashboard([{ type: 'text', title: 'Only words', text: 'No figures.' }], operations).join('\n'), /stat/);
  assert.match(lintDashboard(Array.from({ length: LIMITS.stats + 1 }, (_, i) => ({ type: 'stat', label: `Figure ${i}`, value: i })), operations).join('\n'), new RegExp(`at most ${LIMITS.stats}`));

  const ops = lintOperations(new Map([['go', { description: 'Go.', params: { Where: { type: 'place' }, speed: { type: 'number', description: 'How fast', required: true, default: 3 } } }]])).join('\n');
  for (const expected of [/description/, /Where/, /place/, /speed/]) assert.match(ops, expected);
});

test('whatever a dashboard returns, the page gets something it can show', () => {
  const none = new Map();
  const junk = [null, 7, 'x', {}, { type: 'stat' }, { type: 'chart', points: 'no' }, { type: 'table', columns: 3, rows: [[1], 'x', null] }, { type: 'bars', items: [null, { value: 'x' }] },
    { type: 'controls', items: [null, { type: 'slider' }, { type: 'select', options: 9 }, { type: 'button', action: { operation: 'gone' } }] }, { type: 'form', fields: [null, { name: 3 }] },
    { type: 'list', items: [null, 4, { title: {} }] }, { type: 'gauge', value: 'high', min: 'a' }, { type: 'log', lines: 'none' }, { type: 'image' }];
  const out = normalise(junk, none);
  assert.ok(Array.isArray(out));
  assert.doesNotThrow(() => JSON.stringify(out));
  assert.ok(out.filter((w) => w.type === 'controls').flatMap((w) => w.items).every((c) => !c.action), 'an action that names no operation is dropped');
  assert.throws(() => normalise('text', none), /array of widgets/);
  const many = normalise(Array.from({ length: 60 }, (_, i) => ({ type: 'stat', label: `Figure number ${i} with a very long label`, value: 'x'.repeat(80) })), none);
  // What runs is cut to what a page can carry (more room than the build allows, so a small overrun still shows).
  assert.ok(many.length <= 40);
  assert.ok(many.every((w) => String(w.label).length <= 28 && String(w.value).length <= 24));
});

test('a dashboard that breaks the rules, or an app without tests, does not pass', async () => {
  const { dir } = await copyOfHome('home-loud');
  await fs.writeFile(path.join(dir, 'dashboard.js'), `export default async function dashboard(jarvis) {
  return [
    { type: 'stat', label: 'A label that is much too long to fit a tile', value: 1 },
    { type: 'controls', title: 'Lights', items: [{ type: 'toggle', label: 'Kitchen', on: true, action: { operation: 'no_such_operation' } }] },
  ];
}
`);
  const loud = verdict(await runTests(dir));
  assert.equal(loud.ok, false);
  assert.match(loud.error, /at most 18/);
  assert.match(loud.error, /no_such_operation/);

  const bare = await copyOfHome('home-bare');
  await fs.writeFile(path.join(bare.dir, 'tests.js'), 'export default {};\n');
  const results = await runTests(bare.dir);
  assert.ok(results.some((r) => !r.ok && /test/.test(`${r.name} ${r.error}`)));
});

test('an app reaches the outside world through jarvis.fetch, which its tests can stand in for', async () => {
  const { dir, meta, save } = await copyOfHome('home-net');
  await save({ settings: meta.settings });
  await fs.appendFile(path.join(dir, 'tests.js'), '');
  await fs.writeFile(path.join(dir, 'lib', 'probe.js'), `export async function ask(jarvis, url) {
  const res = await jarvis.fetch(url, { timeout: 2000 });
  return { ok: res.ok, status: res.status, body: res.ok ? res.json() : res.text() };
}
`);
  const ops = await fs.readFile(path.join(dir, 'operations.js'), 'utf8');
  await fs.writeFile(path.join(dir, 'operations.js'), `import { ask } from './lib/probe.js';\n${ops.replace('export default {', `export default {
  ask_hub: {
    description: 'Ask the home hub at an address and report what it answers.',
    params: { url: { type: 'string', description: 'The address to ask', required: true } },
    async run(jarvis, { url }) { return ask(jarvis, url); },
  },
`)}`);
  const tests = await fs.readFile(path.join(dir, 'tests.js'), 'utf8');
  await fs.writeFile(path.join(dir, 'tests.js'), tests.replace('export default {', `export default {
  'the network is closed to tests until it is stood in for': async (t) => {
    await t.fails(() => t.call('ask_hub', { url: 'http://hub.test/state' }));
  },
  'an answer, and an answer that is an error': async (t) => {
    t.stubFetch((url) => (url.endsWith('/state') ? { on: true } : t.response(503, 'busy')));
    t.equal(await t.call('ask_hub', { url: 'http://hub.test/state' }), { ok: true, status: 200, body: { on: true } });
    t.equal(await t.call('ask_hub', { url: 'http://hub.test/other' }), { ok: false, status: 503, body: 'busy' });
  },
`));
  assert.deepEqual(await check(dir, 'home-net'), []);
  const results = await runTests(dir);
  assert.deepEqual(results.filter((r) => !r.ok), []);
  assert.ok(results.some((r) => r.name === 'an answer, and an answer that is an error'));
});

test('an app cannot reach OhJarvis by its address, nor a local socket; the outside stays open', async () => {
  // A stand-in for the core's own port, an outside service, and a local socket.
  const hits = [];
  const serve = (name) => new Promise((resolve) => { const s = http.createServer((req, res) => { hits.push(name); res.end(JSON.stringify({ from: name })); }); s.listen(0, '127.0.0.1', () => resolve(s)); });
  const core = await serve('core');
  const outside = await serve('outside');
  const sock = path.join(tmp, 'local.sock');
  const local = net.createServer((c) => { hits.push('socket'); c.end(); });
  await new Promise((r) => local.listen(sock, r));
  try {
    const { dir } = await copyOfHome('home-escape');
    const corePort = core.address().port;
    const tests = await fs.readFile(path.join(dir, 'tests.js'), 'utf8');
    await fs.writeFile(path.join(dir, 'tests.js'), `import http from 'node:http';
import net from 'node:net';
const get = (url) => new Promise((resolve) => { http.get(url, (res) => { res.resume(); res.on('end', () => resolve('answered')); }).on('error', (e) => resolve(e.code + ': ' + e.message)); });
const open = (target) => new Promise((resolve) => { const s = net.connect(target, () => { s.destroy(); resolve('connected'); }); s.on('error', (e) => resolve(e.code + ': ' + e.message)); });
${tests.replace('export default {', `export default {
  'the box': async (t) => {
    t.equal((await get('http://127.0.0.1:${corePort}/api/state')).split(':')[0], 'ERR_ACCESS_DENIED');
    t.equal((await get('http://localhost:${corePort}/api/state')).split(':')[0], 'ERR_ACCESS_DENIED');
    t.equal((await open({ host: '::1', port: ${corePort} })).split(':')[0], 'ERR_ACCESS_DENIED');
    t.equal((await open(${JSON.stringify(sock)})).split(':')[0], 'ERR_ACCESS_DENIED');
    t.equal((await open({ path: ${JSON.stringify(sock)} })).split(':')[0], 'ERR_ACCESS_DENIED');
    t.equal(await get('http://127.0.0.1:${outside.address().port}/'), 'answered');
    let stopped = '';
    try { await import('node:child_process').then((m) => m.execFileSync('true')); } catch (e) { stopped = e.code; }
    t.equal(stopped, 'ERR_ACCESS_DENIED');
    t.equal(process.env.MODULE_TOKEN, undefined);
  },
`)}`);
    const results = await runTests(dir, { CORE_URL: `http://127.0.0.1:${corePort}`, CORE_PORTS: String(corePort) });
    const box = results.find((r) => r.name === 'the box');
    assert.ok(box, 'the test ran');
    assert.equal(box.ok, true, box.error);
    assert.deepEqual(hits, ['outside']);
  } finally {
    core.close(); outside.close(); local.close();
  }
});
