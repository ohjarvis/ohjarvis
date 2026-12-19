// The ways in from apps and from outside services:
//  - the gateway: what a running app may ask of the core, checked against what
//    the user allowed it (each app identifies itself with its own token);
//  - webhooks: calls from outside services, passed to the app that owns them.
import { rateLimit, record } from './util.js';
import { json, readJson, readText, bearer } from './http.js';
import { moduleByToken, readMeta, moduleExists, liveOf, isUp, allowed, callModule, mayReach } from './registry.js';
import { emit } from './events.js';
import { discover } from './discovery.js';
import { callOperation } from './tools.js';
import { oneShot } from './assistant.js';
import { callConnector } from './connectors.js';
import { notifyUser } from './push.js';
import * as automations from './automations.js';

const mayNotify = rateLimit(10, 60000);   // per app

export async function gateway(req, res, url) {
  const id = moduleByToken(bearer(req));
  if (!id || req.method !== 'POST') return json(res, 401, { ok: false, error: 'unauthorized' });
  const meta = await readMeta(id);
  const input = await readJson(req);
  const done = (result = null) => json(res, 200, { ok: true, result });
  try {
    const conn = url.pathname.match(/^\/gateway\/connectors\/([^/]+)\/call$/);
    if (conn) {
      const name = decodeURIComponent(conn[1]);
      if (!meta.connectors.includes(name) || !allowed(id, `connector:${name}`)) throw new Error(`this app may not use the connector "${name}" (list it under "connectors" in module.json; the user allows it)`);
      return done(await callConnector(name, input.tool, input.args));
    }
    switch (url.pathname) {
      case '/gateway/ai':
        if (!meta.ai || !allowed(id, 'ai')) throw new Error('this app may not use AI (set "ai": true in module.json; the user allows it)');
        return done(await oneShot(String(input.prompt || '')));
      case '/gateway/notify': {
        if (!mayNotify(id)) throw new Error('too many notifications in one minute');
        const text = String(input.text || '').slice(0, 500);
        notifyUser({ from: id, title: meta.name, text, alert: input.level === 'alert' });
        automations.onNotification(id, text);
        return done();
      }
      case '/gateway/event':
        await emit(id, String(input.event || ''), input.data && typeof input.data === 'object' ? input.data : {});
        return done();
      case '/gateway/discover':
        if (!allowed(id, 'discovery')) throw new Error('this app may not look for devices (add "discovery" to its permissions; the user allows it)');
        return done(await discover());
      case '/gateway/call': {
        const target = String(input.module || '');
        if (!mayReach(id, meta, target)) throw new Error(`this app may not call the app "${target}" (list it under "modules" in module.json; the user allows it)`);
        return done(await callOperation(target, String(input.operation || ''), input.params || {}, id));
      }
      default:
        return json(res, 404, { ok: false, error: 'not found' });
    }
  } catch (e) {
    json(res, 200, { ok: false, error: e.message });
  }
}

// Only these headers of an app's answer reach the caller, and the answer can
// never act as a page of the dashboard's own address.
const PASSED = ['content-type', 'cache-control'];

export async function webhook(req, res, url) {
  const [, , id, name] = url.pathname.split('/');
  if (!id || !name || !(await moduleExists(id)) || !isUp(liveOf(id).status) || !allowed(id, 'webhooks')) return json(res, 404, { error: 'not found' });
  const raw = await readText(req);
  let parsed = raw;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { /* not JSON: the handler gets the text */ }
  const out = await callModule(id, `/webhook/${encodeURIComponent(name)}`, {
    method: 'POST', timeout: 30000,
    body: { method: req.method, query: Object.fromEntries(url.searchParams), headers: req.headers, body: parsed },
  });
  record('event', id, `webhook ${name} received`, out.status < 400);
  const text = typeof out.body === 'string' ? out.body : JSON.stringify(out.body);
  const headers = Object.fromEntries(Object.entries(out.headers || {}).filter(([k]) => PASSED.includes(k.toLowerCase())).map(([k, v]) => [k, String(v)]));
  const status = Number(out.status);
  res.writeHead(status >= 200 && status <= 599 ? status : 200, {
    'content-type': typeof out.body === 'string' ? 'text/plain; charset=utf-8' : 'application/json',
    ...headers,
    'content-security-policy': 'sandbox', 'x-content-type-options': 'nosniff',
  });
  res.end(text);
}
