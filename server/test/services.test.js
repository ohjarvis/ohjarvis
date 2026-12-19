// Unit tests of the core's services, run in this process against a scratch
// data folder: MCP connectors, the automation scheduler and its brakes, and
// the notification channels.
//   npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

let tmp, connectors, automations, push, store, util;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ohjarvis-units-'));
  process.env.JARVIS_DATA_DIR = path.join(tmp, 'data');
  await fs.mkdir(process.env.JARVIS_DATA_DIR, { recursive: true });
  connectors = await import('../core/connectors.js');
  automations = await import('../core/automations.js');
  push = await import('../core/push.js');
  store = await import('../core/store.js');
  util = await import('../core/util.js');
});
after(async () => {
  connectors.closeConnectors();
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
});

// A local MCP program. Every tools/call is counted in a file, so a repeated call shows.
async function program(name, extra = '') {
  const file = path.join(tmp, `${name}.js`);
  await fs.writeFile(file, `
    const fs = require('node:fs');
    const calls = ${JSON.stringify(path.join(tmp, name + '.calls'))};
    fs.appendFileSync(${JSON.stringify(path.join(tmp, name + '.starts'))}, 'x');
    let buf = '';
    const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
    process.stdin.on('data', (c) => { buf += c; let nl; while ((nl = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
      if (m.id === undefined || m.method === undefined) continue;
      if (m.method === 'initialize') {
        send({ id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } } });
        // A request of its own, with an id that could be mistaken for an answer.
        send({ id: m.id + 1, method: 'ping' });
      } else if (m.method === 'tools/list') send({ id: m.id, result: m.params?.cursor ? { tools: [{ name: 'second' }] } : { tools: [{ name: 'first' }], nextCursor: 'more' } });
      else if (m.method === 'tools/call') {
        fs.appendFileSync(calls, 'x');
        const a = m.params.arguments;
        if (a.fail) send({ id: m.id, result: { isError: true, content: [{ type: 'text', text: 'it went wrong' }] } });
        else if (a.die) process.exit(3);
        else setTimeout(() => send({ id: m.id, result: { content: [{ type: 'text', text: 'héllo ' + String(a.text).toUpperCase() + ' ✓' }] } }), 50);
      }
      ${extra}
    } });`);
  await connectors.addConnector(name, { command: process.execPath, args: [file] });
}
const count = async (name, what) => (await fs.readFile(path.join(tmp, `${name}.${what}`), 'utf8').catch(() => '')).length;

test('connectors: a tool answers, every page of tools is listed, and the program\'s own requests are not taken for answers', async () => {
  await program('echo');
  assert.deepEqual((await connectors.connectorTools('echo')).map((t) => t.name), ['first', 'second']);
  assert.equal(await connectors.callConnector('echo', 'shout', { text: 'hi' }), 'héllo HI ✓');
});

test('connectors: two calls at once share one program, and a tool error is not tried again', async () => {
  await program('shared');
  const [a, b] = await Promise.all([connectors.callConnector('shared', 'x', { text: 'a' }), connectors.callConnector('shared', 'x', { text: 'b' })]);
  assert.deepEqual([a, b], ['héllo A ✓', 'héllo B ✓']);
  assert.equal(await count('shared', 'starts'), 1);
  await assert.rejects(connectors.callConnector('shared', 'x', { fail: true }), /it went wrong/);
  assert.equal(await count('shared', 'calls'), 3);
  // The session survives a tool's error.
  assert.equal(await connectors.callConnector('shared', 'x', { text: 'c' }), 'héllo C ✓');
  assert.equal(await count('shared', 'starts'), 1);
});

test('connectors: a program that dies during a call is not called again with it, and the next call starts a new one', async () => {
  await program('fragile');
  await assert.rejects(connectors.callConnector('fragile', 'x', { die: true }), /stopped/);
  assert.equal(await count('fragile', 'calls'), 1);
  assert.equal(await connectors.callConnector('fragile', 'x', { text: 'again' }), 'héllo AGAIN ✓');
  assert.equal(await count('fragile', 'starts'), 2);
});

test('connectors: the view shows no secret, and the assistant cannot overwrite one', async () => {
  await connectors.addConnector('remote', { url: 'https://example.com/mcp/sk-secret-key?token=abc', headers: { authorization: 'Bearer abc' } });
  const view = await connectors.connectorsView();
  assert.ok(!JSON.stringify(view).includes('secret') && !JSON.stringify(view).includes('abc'));
  assert.equal(view.find((c) => c.name === 'remote').target, 'example.com');
  await assert.rejects(connectors.addConnector('remote', { url: 'https://example.com/other' }), /already/);
  await connectors.addConnector('remote', { url: 'https://example.com/other' }, { replace: true });
  assert.equal((await fs.stat(path.join(tmp, 'data', 'connectors.json'))).mode & 0o777, 0o600);
});

test('automations: a list where one event name belongs is refused, and the list still works', async () => {
  assert.throws(() => automations.create({ name: 'Doors', trigger: { type: 'event', module: 'home', event: ['door_opened', 'door_closed'] }, actions: [{ notify: 'x' }] }), /one event name/);
  assert.throws(() => automations.create({ name: 'Bad', trigger: { type: 'time', at: '7:30' }, actions: [{ notify: 'x' }] }), /HH:MM/);
  assert.throws(() => automations.create({ name: 'Empty', trigger: { type: 'interval', minutes: 5 }, actions: [{ notify: '' }] }), /each action/);
  assert.ok(Array.isArray(automations.automationsView()));
});

test('automations: a time runs once, is caught up when a little late, and is not run for a time before it existed', async () => {
  let ran = 0;
  automations.wire({ callOperation: async () => { ran++; }, ask: async () => '' });
  const at = new Date();
  at.setHours(7, 30, 0, 0);
  const due = at.getTime();
  const a = automations.create({ name: 'Morning', trigger: { type: 'time', at: '07:30' }, actions: [{ module: 'home', operation: 'lights_on' }] });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(tmp, 'data', 'core.db'));
  const made = (ts) => db.prepare('UPDATE automations SET created = ?, last_run = NULL WHERE id = ?').run(ts, a.id);
  const tick = async (ts) => { automations.tick(ts); await wait(50); };
  try {
    made(due - 86400000);                 // made yesterday
    await tick(due - 60000);              // 07:29: not yet
    assert.equal(ran, 0);
    await tick(due + 5 * 60000);          // 07:35, the server was busy: caught up
    await tick(due + 6 * 60000);          // and only once
    assert.equal(ran, 1);
    made(due + 2 * 60000);                // made at 07:32: nothing to catch up for 07:30
    await tick(due + 5 * 60000);
    assert.equal(ran, 1);
    made(due - 86400000);
    await tick(due + 3 * 3600000);        // the server was off for hours: skipped, not run at a strange time
    assert.equal(ran, 1);
  } finally {
    db.close();
    automations.remove(a.id);
  }
});

test('automations: one that keeps triggering itself is paused, and the user is told', async () => {
  const told = [];
  const off = (ev) => { if (ev.type === 'chat') told.push(ev.data.text); };
  util.bus.on('event', off);
  automations.wire({ callOperation: async () => {}, ask: async () => '' });
  const a = automations.create({ name: 'Echo', trigger: { type: 'event', module: 'home', event: 'changed' }, actions: [{ module: 'home', operation: 'touch' }] });
  for (let i = 0; i < 14; i++) { automations.onEvent('home', 'changed'); await wait(5); }
  await wait(50);
  util.bus.off('event', off);
  assert.equal(store.getAutomation(a.id).enabled, false);
  assert.ok(told.some((t) => /paused/.test(t)));
  automations.remove(a.id);
});

test('automations: those that name a deleted app are paused', async () => {
  const a = automations.create({ name: 'Old', trigger: { type: 'interval', minutes: 60 }, actions: [{ module: 'gone', operation: 'x' }] });
  const b = automations.create({ name: 'Other', trigger: { type: 'interval', minutes: 60 }, actions: [{ notify: 'hi' }] });
  automations.pauseFor('gone');
  assert.equal(store.getAutomation(a.id).enabled, false);
  assert.equal(store.getAutomation(b.id).enabled, true);
  automations.remove(a.id);
  automations.remove(b.id);
});

test('push: a title in any script reaches ntfy, a login in the address becomes a header, a failure is reported', async () => {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { got.push({ headers: req.headers, body }); res.end('ok'); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    push.setChannel('ntfy', { url: `http://me:pw@127.0.0.1:${port}/topic` });
    const out = await push.push('Café ☕ 家', 'Hello');
    assert.equal(out.ntfy, 'sent');
    const title = got[0].headers.title;
    assert.match(title, /^=\?UTF-8\?B\?/);
    assert.equal(Buffer.from(title.slice(10, -2), 'base64').toString(), 'Café ☕ 家');
    assert.equal(got[0].headers.authorization, `Basic ${Buffer.from('me:pw').toString('base64')}`);
    assert.equal(got[0].body, 'Hello');
    assert.equal(push.channelsView().ntfy, `127.0.0.1:${port}`);
    push.setChannel('webhook', { url: 'http://127.0.0.1:1/nothing' });
    const failed = await push.push('OhJarvis', 'test');
    assert.notEqual(failed.webhook, 'sent');
  } finally {
    push.removeChannel('ntfy');
    push.removeChannel('webhook');
    server.close();
  }
});
