// The dashboard's API: the state it shows, the live event stream, and
// everything the user can do from the dashboard.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { config } from './config.js';
import { bus, publish, stamp } from './util.js';
import { json, readJson } from './http.js';
import { runner } from './runner.js';
import { viewAll, view, refresh, refreshAll, callModule, moduleExists, moduleDir, liveOf, isUp, assertIdle } from './registry.js';
import { discover } from './discovery.js';
import * as lifecycle from './lifecycle.js';
import { callOperation, WAITING } from './tools.js';
import { chat, chatHistory, resetChat, stopAssistant } from './assistant.js';
import { claudeVersion, account, startSignIn, finishSignIn, signOut, INSTALL_HINT, LOGIN_HINT } from './claude.js';
import { connectorsView, addConnector, removeConnector, connectorTools } from './connectors.js';
import { recentFeed } from './store.js';
import { aiSettings, setAi, MODELS, EFFORTS } from './ai.js';
import { settingsView, saveSettings } from './settings.js';
import * as automations from './automations.js';
import { push, setChannel, removeChannel, channelsView, CHANNEL_FIELDS } from './push.js';
import * as confirm from './confirm.js';
import { speak, speechVoice } from './speech.js';
import { build, answer } from './builder.js';
import { review } from './review.js';
import { listBuilds, readDiff } from './builds.js';
import { repairRequest, conformRequest } from './prompts.js';
import { listGallery, installFromGallery, publishModule } from './gallery.js';
import * as memory from './memory.js';

// ---- the System page's state ----------------------------------------------------------
let claude = null;
let claudeAccount = { signedIn: null };
let securePort = 0;
export const setSecurePort = (port) => { securePort = port; };
export async function checkClaude() {
  claude = await claudeVersion();
  claudeAccount = await account();
  return claude;
}
const system = async () => ({
  claude,
  claudeHint: !claude ? INSTALL_HINT : claudeAccount.signedIn === false ? LOGIN_HINT : '',
  account: claudeAccount,
  ai: { ...aiSettings(), models: MODELS, efforts: EFFORTS },
  settings: settingsView(),
  securePort,
  connectors: await connectorsView(),
  channels: channelsView(),
  channelFields: CHANNEL_FIELDS,
  speech: speechVoice(),
});
let lastSystem = '';
// Tells the dashboards; `changedOnly` skips it when nothing changed (so forms being filled in are left alone).
export async function publishSystem({ changedOnly = false } = {}) {
  const now = await system();
  const text = JSON.stringify(now);
  if (changedOnly && text === lastSystem) return;
  lastSystem = text;
  publish('system', now);
}

function events(req, res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  const send = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
  const beat = setInterval(() => res.write(': beat\n\n'), 20000);
  bus.on('event', send);
  req.on('close', () => { clearInterval(beat); bus.off('event', send); });
}

// Everything the app page shows.
export async function moduleDetail(id) {
  const v = await view(id);
  const up = isUp(v.status);
  const [activity, logs, readme, snapshots, builds] = await Promise.all([
    up ? callModule(id, '/activity?limit=30').then((r) => r.activity, () => []) : [],
    up ? callModule(id, '/logs').then((r) => r.logs.slice(-80), () => []) : runner.logs(id).split('\n').slice(-80).map((text) => ({ text })),
    fsp.readFile(path.join(moduleDir(id), 'README.md'), 'utf8').catch(() => ''),
    lifecycle.listSnapshots(id),
    listBuilds(id),
  ]);
  return { ...v, activity, logs, readme, snapshots, builds: builds.slice(0, 20) };
}

const said = (out) => publish('chat', { role: 'system', text: out.cancelled ? `Cancelled: ${out.text}.` : `Confirmed: ${out.text}.` });

export async function api(req, res, url) {
  const p = url.pathname;
  const ok = (extra = {}) => json(res, 200, { ok: true, ...extra });
  const input = () => readJson(req);
  if (req.method === 'GET' && p === '/api/events') return events(req, res);
  if (req.method === 'GET' && p === '/api/state') {
    return json(res, 200, {
      modules: await viewAll(), system: await system(), chat: chatHistory(), feed: recentFeed(),
      automations: automations.automationsView(), confirmations: confirm.waiting(),
    });
  }

  // conversation
  if (req.method === 'POST' && p === '/api/chat') {
    const text = String((await input()).text || '').trim();
    if (!text) return json(res, 400, { error: 'empty message' });
    chat(text);
    return json(res, 202, { ok: true });
  }
  if (req.method === 'POST' && p === '/api/speech') {
    const { text, rate } = await input();
    const gone = new AbortController();
    res.on('close', () => { if (!res.writableEnded) gone.abort(); });
    const wav = await speak(String(text || ''), rate, gone.signal);
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length, 'cache-control': 'no-store' });
    return res.end(wav);
  }
  if (req.method === 'POST' && p === '/api/chat/reset') { resetChat(); return ok(); }
  const conf = p.match(/^\/api\/confirm\/([a-f0-9]+)$/);
  if (req.method === 'POST' && conf) {
    said(await confirm.answer(conf[1], !!(await input()).yes));
    return ok();
  }

  // what Jarvis remembers
  if (p === '/api/memory') {
    if (req.method === 'GET') return json(res, 200, memory.page(url.searchParams.get('find') || ''));
    if (req.method === 'POST') return ok({ fact: memory.addByUser(await input()) });
    if (req.method === 'DELETE') { memory.wipe(); stopAssistant(); return ok(); }   // Jarvis starts again without it
  }
  if (req.method === 'POST' && p === '/api/memory/on') { memory.setOn(!!(await input()).on); stopAssistant(); return ok(); }
  if (req.method === 'POST' && p === '/api/memory/tidy') return ok({ done: await memory.tidy() });
  const fact = p.match(/^\/api\/memory\/(\d+)(\/restore)?$/);
  if (fact && req.method === 'POST') {
    if (fact[2]) { memory.restore(fact[1]); return ok(); }
    return ok({ fact: memory.edit(fact[1], await input()) });
  }
  if (fact && req.method === 'DELETE' && !fact[2]) { memory.forget(fact[1]); return ok(); }

  // connectors
  if (req.method === 'POST' && p === '/api/connectors') {
    const c = await input();
    await addConnector(String(c.name || ''), c, { replace: true });
    await publishSystem();
    return ok({ tools: await connectorTools(c.name).catch((e) => ({ error: e.message })) });
  }
  const connector = p.match(/^\/api\/connectors\/([a-z0-9-]+)(\/tools)?$/);
  if (connector && req.method === 'DELETE') { await removeConnector(connector[1]); await publishSystem(); return ok(); }
  if (connector && req.method === 'GET' && connector[2]) return json(res, 200, { tools: await connectorTools(connector[1]) });

  // the Claude account Jarvis works with
  if (req.method === 'POST' && p === '/api/claude/signin') return json(res, 200, await startSignIn());
  if (req.method === 'POST' && p === '/api/claude/code') {
    await finishSignIn((await input()).code || '');
    claudeAccount = await account();
    await publishSystem();
    return ok({ account: claudeAccount });
  }
  if (req.method === 'POST' && p === '/api/claude/signout') { await signOut(); claudeAccount = await account(); await publishSystem(); return ok(); }

  // the time zone, the names OhJarvis answers to, who may open it, a second gallery
  if (req.method === 'POST' && p === '/api/settings') {
    if (saveSettings(await input(), req.socket.remoteAddress)) {
      stopAssistant();   // it comes back, with the same conversation, on the next message
      lifecycle.restartRunning();
    }
    await publishSystem();
    return ok();
  }

  // which model and effort Jarvis, the builder and the memory use
  const ai = p.match(/^\/api\/ai\/(assistant|builder|memory)$/);
  if (ai && req.method === 'POST') {
    setAi(ai[1], await input());
    if (ai[1] === 'assistant') stopAssistant();   // it comes back, with the same conversation, on the next message
    await publishSystem();
    return ok();
  }

  // notification channels
  if (req.method === 'POST' && p === '/api/channels/test') return json(res, 200, { result: await push("Oh'Jarvis", 'This is a test notification from Jarvis.') });
  const channel = p.match(/^\/api\/channels\/([a-z]+)$/);
  if (channel && req.method === 'POST') { setChannel(channel[1], await input()); await publishSystem(); return ok(); }
  if (channel && req.method === 'DELETE') { removeChannel(channel[1]); await publishSystem(); return ok(); }

  // automations
  const auto = p.match(/^\/api\/automations\/(\d+)(?:\/(run|enable|disable))?$/);
  if (auto && req.method === 'DELETE') { automations.remove(auto[1]); return ok(); }
  if (auto && req.method === 'POST' && auto[2] === 'run') { automations.run(auto[1], 'dashboard').catch(() => {}); return ok(); }
  if (auto && req.method === 'POST' && auto[2]) { automations.setEnabled(auto[1], auto[2] === 'enable'); return ok(); }

  // gallery
  if (req.method === 'GET' && p === '/api/gallery') return json(res, 200, { modules: await listGallery() });
  const gal = p.match(/^\/api\/gallery\/([a-z0-9-]+)\/install$/);
  if (gal && req.method === 'POST') return ok({ id: await installFromGallery(gal[1]) });

  // apps
  if (req.method === 'POST' && p === '/api/import') {
    const dir = path.join(config.dataDir, 'tmp');
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, `upload-${stamp()}-${process.hrtime.bigint()}.tgz`);
    try {
      await pipeline(req, fs.createWriteStream(file));
      return ok({ id: await lifecycle.importArchive(file) });
    } finally {
      await fsp.rm(file, { force: true });
    }
  }
  if (req.method === 'GET' && p === '/api/discover') return json(res, 200, { devices: await discover({ fresh: url.searchParams.has('fresh') }) });
  // The user runs an operation by hand: a control on a dashboard or on an app's own screen.
  const run = p.match(/^\/api\/modules\/([a-z0-9-]+)\/op\/([a-z][a-z0-9_]*)$/);
  if (run && req.method === 'POST') {
    const [, id, op] = run;
    try {
      const result = await callOperation(id, op, await input(), 'you');
      return json(res, 200, result === WAITING ? { ok: true, waiting: true } : { ok: true, result });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    } finally {
      // The answer goes out once the app's state is read again, so the dashboard shows the result, not the state before.
      if (await moduleExists(id)) await refresh(id);
      refreshAll().catch(() => {});
    }
  }
  const m = p.match(/^\/api\/modules\/([a-z0-9-]+)(?:\/([a-z]+)(?:\/([0-9-]+\.diff))?)?$/);
  if (m && (await moduleExists(m[1]))) {
    const [, id, action, diff] = m;
    if (req.method === 'GET' && !action) return json(res, 200, await moduleDetail(id));
    if (req.method === 'GET' && action === 'diff' && diff) return json(res, 200, { diff: await readDiff(id, diff).catch(() => 'This change is too old: only the latest changes are kept.') });
    if (req.method === 'GET' && action === 'export') {
      assertIdle(id);
      const file = await lifecycle.exportArchive(id);
      res.writeHead(200, { 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${path.basename(file)}"` });
      await pipeline(fs.createReadStream(file), res).finally(() => fsp.rm(file, { force: true }));
      return;
    }
    if (req.method === 'POST') {
      const body = ['settings', 'restore', 'answer', 'repair'].includes(action) ? await input() : {};
      if (action === 'answer') { await answer(id, String(body.text || '')); return ok(); }
      if (action === 'review') {
        review(id).catch((e) => publish('chat', { role: 'system', text: `The review failed: ${e.message}`, error: true }));
        return ok();
      }
      if (action === 'repair') {
        await build(id, 'modify', repairRequest(String(body.problem || liveOf(id).check?.text || liveOf(id).error || 'It does not work as described.')));
        return ok();
      }
      if (action === 'conform') { await build(id, 'modify', conformRequest((await view(id)).rules)); return ok(); }
      assertIdle(id);
      if (action === 'start') await lifecycle.start(id);
      else if (action === 'stop') await lifecycle.stop(id);
      else if (action === 'snapshot') await lifecycle.snapshot(id, 'manual');
      else if (action === 'delete') await lifecycle.remove(id);
      else if (action === 'restore') await lifecycle.restore(id, String(body.snapshot || ''));
      else if (action === 'settings') await lifecycle.setSetting(id, String(body.name || ''), body.value ?? '');
      else if (action === 'approve') await lifecycle.approveAndStart(id);
      else if (action === 'publish') return ok({ file: await publishModule(id) });
      else return json(res, 404, { error: 'unknown action' });
      return ok();
    }
  }
  json(res, 404, { error: 'not found' });
}
