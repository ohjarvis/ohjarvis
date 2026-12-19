#!/usr/bin/env node
// OhJarvis core: one HTTP(S) server for the dashboard and its API, the
// assistant's MCP endpoint, the gateway apps call back into, webhooks, and
// apps' own screens. This file routes and boots; the work is in the modules it imports.
import './layout.js';   // first: it puts the data folder in order
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import net from 'node:net';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { hostNames, turnedAway } from './settings.js';
import { bus, record, sh, exists } from './util.js';
import { json, readJson, bearer, serveFile, notFound } from './http.js';
import { runner } from './runner.js';
import { loadState, listIds, getState, moduleExists, moduleDir } from './registry.js';
import { startHealth } from './health.js';
import * as lifecycle from './lifecycle.js';
import { listTools, callTool, callOperation } from './tools.js';
import { remember, prepareAssistant, stopAssistant, mcpToken, ask, memoryModel } from './assistant.js';
import * as memory from './memory.js';
import { INSTALL_HINT, stopAll as stopClaude, prepareFolder } from './claude.js';
import { closeConnectors } from './connectors.js';
import { startUpkeep } from './upkeep.js';
import * as automations from './automations.js';
import { build, recoverBuilds } from './builder.js';
import { repairRequest } from './prompts.js';
import { api, publishSystem, checkClaude, setSecurePort } from './api.js';
import { gateway, webhook } from './gateway.js';

// ---- MCP endpoint for the assistant ------------------------------------------
async function mcp(req, res) {
  if (bearer(req) !== mcpToken) return json(res, 401, { error: 'unauthorized' });
  if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); return res.end(); }
  const msg = await readJson(req, 5e6);
  if (msg.id === undefined) { res.writeHead(202); return res.end(); } // notification
  const reply = (result) => json(res, 200, { jsonrpc: '2.0', id: msg.id, result });
  if (msg.method === 'initialize') {
    return reply({ protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ohjarvis', version: '1' } });
  }
  if (msg.method === 'ping') return reply({});
  if (msg.method === 'tools/list') return reply({ tools: await listTools() });
  if (msg.method === 'tools/call') {
    try {
      const result = await callTool(msg.params.name, msg.params.arguments);
      return reply({ content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] });
    } catch (e) {
      return reply({ content: [{ type: 'text', text: e.message }], isError: true });
    }
  }
  json(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } });
}

// ---- who may use the dashboard -------------------------------------------------------
// There is no login, by choice: whoever reaches OhJarvis on the home network
// may use it. What is refused is a web page from elsewhere using the browser
// of someone at home to reach it:
//  - a request that changes something must carry a header such a page cannot add;
//  - the dashboard only answers to the names of this machine, so a hostile
//    name pointed at a home address (DNS rebinding) gets nowhere.
const ownNames = new Set(['localhost', os.hostname().toLowerCase(), os.hostname().toLowerCase().split('.')[0]]);
const HOME_SUFFIXES = ['.local', '.lan', '.home', '.internal', '.home.arpa', '.localhost'];
// JARVIS_HOSTS=* turns the check off: OhJarvis then answers to any name.
const anyName = config.hosts.includes('*');
function knownHost(req) {
  if (anyName) return true;
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return net.isIP(host) !== 0 || ownNames.has(host) || hostNames().includes(host) || !host.includes('.') || HOME_SUFFIXES.some((s) => host.endsWith(s));
}
const fromDashboard = (req) => req.method === 'GET' || req.headers['x-ohjarvis'] === '1';

// ---- an app's own screen ----------------------------------------------------------------
// Served from the app's screen/ folder into a sandboxed frame: the page has
// no origin of its own, so it cannot call the OhJarvis API; it talks to its
// app through the bridge (runtime/screen/jarvis.js) only.
const SCREEN_HEADERS = {
  'content-security-policy': "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob:; img-src * data: blob:; media-src * data: blob:; connect-src 'none'; form-action 'none'; frame-ancestors 'self'",
};
async function screen(res, url) {
  const [, , id, ...rest] = url.pathname.split('/');
  const file = rest.join('/') || 'index.html';
  if (!(await moduleExists(id))) return notFound(res);
  if (file === 'jarvis.js') return serveFile(res, path.join(config.runtimeDir, 'screen'), 'jarvis.js', SCREEN_HEADERS);
  if (file === 'kit.css') return serveFile(res, config.uiDir, 'kit.css', SCREEN_HEADERS);
  if (/^fonts\/[\w.-]+\.woff2$/.test(file)) return serveFile(res, config.uiDir, file, SCREEN_HEADERS);   // what kit.css asks for
  return serveFile(res, path.join(moduleDir(id), 'screen'), file, SCREEN_HEADERS);
}

// The dashboard's own files: never shown inside another site's frame.
const UI_HEADERS = { 'content-security-policy': "frame-ancestors 'none'", 'x-frame-options': 'DENY' };

const handle = async (req, res) => {
  const url = new URL(req.url, 'http://ohjarvis');
  try {
    if (turnedAway(req.socket.remoteAddress)) return json(res, 403, { error: "This Oh'Jarvis is only reached through its web server." });
    if (url.pathname === '/mcp') return await mcp(req, res);
    if (url.pathname.startsWith('/gateway/')) return await gateway(req, res, url);
    if (url.pathname.startsWith('/hook/')) return await webhook(req, res, url);
    if (!knownHost(req)) return json(res, 403, { error: `Oh'Jarvis does not answer to the name "${req.headers.host}". To use this name, open Oh'Jarvis by the address of its machine once and add the name on the System page.` });
    if (url.pathname.startsWith('/api/')) {
      if (!fromDashboard(req)) return json(res, 403, { error: 'requests that change something must come from the dashboard' });
      return await api(req, res, url);
    }
    if (url.pathname.startsWith('/m/')) return await screen(res, url);
    return await serveFile(res, config.uiDir, url.pathname === '/' ? 'index.html' : url.pathname.slice(1), UI_HEADERS);
  } catch (e) {
    if (!res.headersSent) json(res, e.status || 400, { error: e.message });
    else res.end();
  }
};

// Browsers only allow the microphone on HTTPS (or localhost), so the dashboard
// is also served over HTTPS with a certificate made on first start.
async function startTls() {
  if (!config.tlsPort) return '';
  const dir = path.join(config.dataDir, 'tls');
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  try {
    if (!(await exists(cert))) {
      await fsp.mkdir(dir, { recursive: true });
      const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal).map((i) => `IP:${i.address}`);
      const names = [...new Set([os.hostname(), os.hostname().split('.')[0], 'localhost'])].map((n) => `DNS:${n}`);
      await sh('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-keyout', key, '-out', cert,
        '-subj', '/CN=OhJarvis', '-addext', `subjectAltName=${[...names, ...ips, 'IP:127.0.0.1'].join(',')}`]);
    }
    const tls = https.createServer({ key: await fsp.readFile(key), cert: await fsp.readFile(cert) }, handle);
    await new Promise((resolve, reject) => { tls.once('error', reject); tls.listen(config.tlsPort, config.host, resolve); });
    setSecurePort(config.tlsPort);
    return `https://${os.hostname()}:${config.tlsPort}`;
  } catch (e) {
    console.log(`  HTTPS is off (${e.message.split('\n')[0]}); voice input will only work on localhost.`);
    return '';
  }
}

// Runs fn every `ms`, never two at once.
function every(ms, fn) {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await fn(); } catch { /* the next round tries again */ } finally { busy = false; }
  }, ms);
}

// ---- boot ------------------------------------------------------------------------------------
// Apps run under Node's permission model: a Node without these flags could not start any of them.
const missing = ['--permission', '--allow-fs-read', '--allow-fs-write', '--allow-net'].filter((f) => !process.allowedNodeEnvironmentFlags.has(f));
if (missing.length) {
  console.error(`This Node.js (${process.version}) lacks ${missing.join(', ')}, which the app sandbox needs. Use a newer Node.js (OhJarvis is tested with Node.js 26).`);
  process.exit(1);
}
await fsp.mkdir(config.dataDir, { recursive: true });
await fsp.mkdir(config.appsDir, { recursive: true });
await loadState();
// One contract for every app: each folder carries this OhJarvis's copy, never an older one.
for (const id of await listIds()) await prepareFolder(moduleDir(id)).catch(() => {});
await prepareAssistant();
const claude = await checkClaude();
bus.on('event', (ev) => { if (ev.type === 'chat') remember(ev.data); });
// Automations run operations as already confirmed: creating one that contains
// a risky operation had to be confirmed by the user.
automations.wire({ callOperation: (m, o, params, by) => callOperation(m, o, params, by, true), ask });
memory.wire({ model: memoryModel });
await recoverBuilds();

http.createServer(handle).listen(config.port, config.host, async () => {
  const secure = await startTls();
  console.log(`OhJarvis is up: http://${os.hostname()}:${config.port}${secure ? `  and  ${secure} (for voice)` : ''}`);
  if (anyName) console.log('  JARVIS_HOSTS=*: OhJarvis answers to any name. It has no login: whoever can reach it can use it.');
  console.log(`  Claude Code: ${claude || 'NOT FOUND. ' + INSTALL_HINT}`);
  automations.startScheduler();   // before the apps: their start can take a while, and a time must not be missed
  // Bring back the apps that were running before the core stopped.
  for (const id of await listIds()) {
    if (getState().modules[id]?.desired !== 'running') continue;
    await lifecycle.start(id).catch((e) => console.error(`  app ${id} did not start: ${e.message.split('\n')[0]}`));
  }
  await lifecycle.supervise().catch((e) => console.error('  could not read the apps:', e.message));
  every(3000, lifecycle.supervise);
  every(60000, async () => { await checkClaude(); await publishSystem({ changedOnly: true }); });
  startHealth((id, problem) => build(id, 'modify', repairRequest(problem)));
  startUpkeep();
  memory.start();
  record('system', 'jarvis', "Oh'Jarvis started");
});

// A mistake in one request or one background job is logged, not fatal.
process.on('unhandledRejection', (e) => console.error('unhandled:', e));
const quit = () => { runner.stopAll(); stopAssistant(); stopClaude(); closeConnectors(); process.exit(0); };
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
