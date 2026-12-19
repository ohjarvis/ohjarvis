// Everything that can happen to an app as a whole: create, start, stop,
// delete, snapshot, restore, copy, export, import, settings, approval, and
// restarting an app that died.
import fs from 'node:fs/promises';
import path from 'node:path';
import { forgetProject } from './upkeep.js';
import { prepareFolder } from './claude.js';
import { config } from './config.js';
import { runner } from './runner.js';
import { settingsFile, secretsFile, coerce, parseEnv, FRAMEWORK } from '../runtime/settings.js';
import { sh, sleep, slug, stamp, exists, readJson, writeJson, record } from './util.js';
import {
  moduleDir, moduleExists, readMeta, slot, liveOf, forget, saveState, portFor, metaProblem, listIds,
  callModule, refresh, refreshAll, announce, isUp, pendingOf, assertIdle, getState,
} from './registry.js';
import { required, describe } from './permissions.js';
import * as confirm from './confirm.js';
import { pauseFor } from './automations.js';
import { forget as forgetRules } from './contract.js';

// Never part of a copy, an export or a snapshot: rebuilt or managed per installation.
const TRANSIENT = ['snapshots', 'node_modules', 'data/.test'];
const RESERVED = new Set(['jarvis', 'you', 'module', 'app']);

async function need(id) {
  if (!(await moduleExists(id))) throw new Error(`there is no app "${id}"`);
}

async function freeId(wanted) {
  let base = slug(wanted) || 'app';
  if (RESERVED.has(base)) base += '-app';
  let id = base;
  for (let n = 2; await exists(moduleDir(id)); n++) id = `${base}-${n}`;
  return id;
}

// The folders every app has, whatever it does.
async function scaffold(dir) {
  for (const sub of ['config', 'storage', 'data', 'snapshots', '.jarvis']) await fs.mkdir(path.join(dir, sub), { recursive: true });
}

// The last steps of every way an app arrives (new, copied, imported).
async function adopt(id, metaPatch, slotPatch, note) {
  const dir = moduleDir(id);
  await scaffold(dir);
  const meta = await readJson(path.join(dir, 'module.json'));
  await writeJson(path.join(dir, 'module.json'), { ...meta, ...metaPatch, id });
  Object.assign(slot(id), slotPatch);
  await saveState();
  await announce();
  record('system', id, note);
  return id;
}

export async function create({ name, description }) {
  const id = await freeId(name);
  const dir = moduleDir(id);
  await fs.cp(config.templateDir, dir, { recursive: true });
  const readme = await fs.readFile(path.join(dir, 'README.md'), 'utf8');
  await fs.writeFile(path.join(dir, 'README.md'), readme.replaceAll('{{name}}', name).replaceAll('{{description}}', description));
  return adopt(id, { name, description }, {}, 'app created');
}

// Thrown when an app may not start until the user allows something.
export class NeedsApproval extends Error {}

export async function start(id) {
  await need(id);
  const s = slot(id);
  const l = liveOf(id);
  const failed = async (message) => {
    l.status = 'error';
    l.error = message;
    await announce();
    return new Error(message);
  };
  if (!(await exists(path.join(moduleDir(id), 'operations.js')))) throw await failed("This folder is not in the Oh'Jarvis app format (operations.js is missing).");
  const meta = await readMeta(id);
  const problem = metaProblem(await readJson(path.join(moduleDir(id), 'module.json'), null));
  if (problem) throw await failed(`module.json: ${problem}`);
  const made = meta.framework || 1;
  if (made > FRAMEWORK) throw await failed(`This app was made for a newer Oh'Jarvis (app format ${made}, this one speaks ${FRAMEWORK}). Update Oh'Jarvis.`);
  if (s.foreign) throw new NeedsApproval('This app came from outside and has not been approved yet. Review it first, then approve it.');
  const pending = pendingOf(id, meta);
  if (pending.length) throw new NeedsApproval(`This app needs your permission first: ${pending.map(describe).join('; ')}.`);
  s.desired = 'running';
  await saveState();
  l.status = 'starting';
  l.error = null;
  l.startedAt = null;
  await announce();
  try {
    await installPackages(id, meta);
    await scaffold(moduleDir(id));
    const port = await portFor(id);
    await saveState();
    await runner.start({ id, dir: moduleDir(id), port, token: s.token });
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      if (!runner.isRunning(id)) break;
      try { await callModule(id, '/health', { timeout: 1000 }); break; } catch { /* not up yet */ }
    }
  } catch (e) {
    throw await failed(`Could not start: ${e.message}`);
  }
  l.status = 'checking';
  await refresh(id);
  await announce();
  if (!isUp(l.status)) throw new Error(l.error || 'the app did not come up');
}

// Allows what the app asks for (the keys the user was shown, or everything it
// asks for today) and, for an app from outside, lets it run at all.
export async function approve(id, keys = null) {
  await need(id);
  const s = slot(id);
  const asked = required(await readMeta(id));
  s.granted = [...new Set([...(s.granted || []), ...(keys ? asked.filter((k) => keys.includes(k)) : asked)])];
  s.foreign = false;
  await saveState();
  await announce();
  record('system', id, `approved${s.granted.length ? ': ' + s.granted.join(', ') : ''}`);
}
export async function approveAndStart(id, keys) {
  await approve(id, keys);
  await start(id);
}
// Asks the user (a confirmation card) to allow what the app wants and start it.
// `offer`: OhJarvis asks on its own, so the card waits longer and a bare "yes" is not taken for it.
export async function askApproval(id, { offer = false } = {}) {
  const meta = await readMeta(id);
  const keys = pendingOf(id, meta);
  const text = keys.length ? `Allow "${meta.name}" to: ${keys.map(describe).join('; ')}` : `Let the app "${meta.name}" run`;
  return confirm.ask(text, async () => { assertIdle(id); await approveAndStart(id, keys); }, offer ? { offer, ttl: 24 * 3600000 } : {});
}

// Third-party packages live inside the app folder (node_modules), are
// installed without running their install scripts, and only when allowed.
async function installPackages(id, meta) {
  const dir = moduleDir(id);
  const pkg = await readJson(path.join(dir, 'package.json'), null);
  if (!pkg || !Object.keys(pkg.dependencies || {}).length) return;
  if (!meta.permissions.includes('packages')) throw new Error('package.json lists dependencies, but module.json does not ask for the "packages" permission.');
  const wanted = JSON.stringify(pkg.dependencies);
  const mark = path.join(dir, 'node_modules', '.ohjarvis');
  if ((await fs.readFile(mark, 'utf8').catch(() => '')) === wanted) return;
  record('system', id, `installing packages: ${Object.keys(pkg.dependencies).join(', ')}`);
  await sh('npm', ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: dir, timeout: 240000, maxBuffer: 8e6 })
    .catch((e) => { throw new Error(`Could not install packages:\n${(e.stderr || e.message).slice(-1200)}`); });
  await fs.writeFile(mark, wanted);
}

export async function stop(id) {
  await need(id);
  slot(id).desired = 'stopped';
  await saveState();
  await runner.stop(id);
  liveOf(id).status = 'stopped';
  await refresh(id);
  await announce();
}

// The app is not touched by anything else meanwhile (restarts, refreshes):
// SQLite is only safe to copy when nothing writes to it.
async function paused(id, fn) {
  const l = liveOf(id);
  const wasRunning = runner.isRunning(id);
  const mine = !l.pausing;
  l.pausing = true;
  try {
    if (wasRunning) await runner.stop(id);
    return await fn();
  } finally {
    if (mine) l.pausing = false;
    if (wasRunning && mine && (await moduleExists(id))) await start(id).catch(() => {});
  }
}

// Restarts the running apps, for what they only take when they start (the time zone).
export async function restartRunning() {
  for (const id of await listIds()) if (runner.isRunning(id)) await paused(id, async () => {}).catch(() => {});
}

// Deleting moves the app to data/trash, so a mistake can be undone by hand.
export async function remove(id) {
  await need(id);
  slot(id).desired = 'stopped';
  liveOf(id).pausing = true;   // no restart while it goes
  await runner.remove(id);
  const trash = path.join(config.dataDir, 'trash');
  await fs.mkdir(trash, { recursive: true });
  await forgetProject(moduleDir(id));   // what Claude Code kept about building it
  const to = path.join(trash, `${id}-${stamp()}`);
  await fs.rename(moduleDir(id), to).catch(async (e) => {
    if (e.code !== 'EXDEV') throw e;   // apps and data on different disks
    await fs.cp(moduleDir(id), to, { recursive: true, verbatimSymlinks: true });
    await fs.rm(moduleDir(id), { recursive: true, force: true });
  });
  forget(id);
  await saveState();
  await announce();
  pauseFor(id);
  record('system', id, 'app deleted (kept in data/trash)');
}

const snapshotsDir = (id) => path.join(moduleDir(id), 'snapshots');
const AUTO = /-auto-[a-z0-9-]+\.tgz$/;
const KEEP_AUTO = 12;

// `auto`: taken by OhJarvis around a build; only the last twelve of those are kept.
export async function snapshot(id, label = '', { auto = false } = {}) {
  await need(id);
  await fs.mkdir(snapshotsDir(id), { recursive: true });
  const name = slug(label).replace(/^auto-/, '');
  const file = `${stamp()}${auto ? '-auto' : ''}${name ? '-' + name : ''}.tgz`;
  await paused(id, () => sh('tar', ['-czf', path.join(snapshotsDir(id), file), ...TRANSIENT.map((t) => `--exclude=./${t}`), '-C', moduleDir(id), '.']));
  record('system', id, `snapshot ${file}`);
  const autos = (await listSnapshots(id)).filter((f) => AUTO.test(f));
  for (const old of autos.slice(KEEP_AUTO)) await fs.rm(path.join(snapshotsDir(id), old), { force: true });
  return file;
}

export async function listSnapshots(id) {
  const files = await fs.readdir(snapshotsDir(id)).catch(() => []);
  return files.filter((f) => f.endsWith('.tgz')).sort().reverse();
}

export async function restore(id, file) {
  await need(id);
  if (!(await listSnapshots(id)).includes(file)) throw new Error(`"${id}" has no snapshot "${file}"`);
  await paused(id, async () => {
    for (const entry of await fs.readdir(moduleDir(id))) {
      if (entry !== 'snapshots') await fs.rm(path.join(moduleDir(id), entry), { recursive: true, force: true });
    }
    await sh('tar', ['-xzf', path.join(snapshotsDir(id), file), '--no-same-owner', '-C', moduleDir(id)]);
  });
  forgetRules(moduleDir(id));
  await announce();
  record('system', id, `restored ${file}`);
}

export async function copy(id, newName) {
  await need(id);
  const newId = await freeId(newName);
  await paused(id, () => fs.cp(moduleDir(id), moduleDir(newId), {
    recursive: true,
    filter: (src) => !TRANSIENT.some((t) => (path.relative(moduleDir(id), src) + '/').startsWith(t + '/')),
  }));
  // A copy of an app that is not approved yet is not approved either.
  const { foreign, granted, review } = slot(id);
  return adopt(newId, { name: newName }, { foreign, granted: [...(granted || [])], review }, `copied from ${id}`);
}

// A portable archive of the app. Secrets and snapshots always stay behind.
// The default keeps settings, data and build history (moving your own app);
// `clean` leaves those out too (sharing the app with someone else).
export async function exportArchive(id, { clean = false, to } = {}) {
  await need(id);
  const tmp = path.join(config.dataDir, 'tmp');
  await fs.mkdir(tmp, { recursive: true });
  const file = to || path.join(tmp, `${id}-${stamp()}.ohjarvis.tgz`);
  const skip = [...TRANSIENT, 'config/secrets.env', ...(clean ? ['data', 'config/settings.json', '.jarvis'] : [])];
  const pack = () => sh('tar', ['-czf', file, ...skip.map((s) => `--exclude=./${s}`), '-C', moduleDir(id), '.']);
  // A full export holds the data, so the app pauses to leave it whole; a clean one holds code only.
  await (clean ? pack() : paused(id, pack));
  return file;
}

// Only plain files and folders: a link or a device in an archive could reach outside the app's folder.
async function plainOnly(dir) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await plainOnly(full);
    else if (!e.isFile()) throw new Error(`this archive contains "${e.name}", which is not a plain file`);
  }
}

export async function importArchive(file) {
  const tmp = path.join(config.dataDir, 'tmp', `import-${stamp()}-${process.hrtime.bigint()}`);
  await fs.mkdir(tmp, { recursive: true });
  try {
    await sh('tar', ['-xzf', file, '--no-same-owner', '--no-same-permissions', '-C', tmp]);
    await plainOnly(tmp);
    const meta = await readJson(path.join(tmp, 'module.json'), null);
    if (!meta || !(await exists(path.join(tmp, 'operations.js')))) throw new Error("this archive is not an Oh'Jarvis app");
    const problem = metaProblem(meta);
    if (problem) throw new Error(`this archive's module.json is not valid: ${problem}`);
    // What OhJarvis manages itself never comes from outside: packages, snapshots, history, Claude settings.
    for (const t of [...TRANSIENT, '.jarvis', 'config/secrets.env']) await fs.rm(path.join(tmp, t), { recursive: true, force: true });
    await prepareFolder(tmp);
    const id = await freeId(meta.id || meta.name || 'app');
    await fs.mkdir(config.appsDir, { recursive: true });
    await fs.cp(tmp, moduleDir(id), { recursive: true });
    // Code from outside runs only after the user has approved it.
    return await adopt(id, {}, { foreign: true, granted: [] }, 'app imported, waiting to be reviewed and approved');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

// Store the value of a setting the app declares, then restart the app.
export async function setSetting(id, name, value) {
  await need(id);
  const dir = moduleDir(id);
  const settings = (await readMeta(id)).settings;
  const spec = Object.hasOwn(settings, name) ? settings[name] : null;
  if (!spec) {
    const known = Object.keys(settings);
    throw new Error(`"${id}" has no setting "${name}". ${known.length ? 'Its settings: ' + known.join(', ') : 'It declares no settings.'}`);
  }
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  if (spec.secret) {
    if (/[\r\n]/.test(String(value))) throw new Error('a secret must be a single line');
    const all = parseEnv(await fs.readFile(secretsFile(dir), 'utf8').catch(() => ''));
    all[name] = String(value);
    await fs.writeFile(secretsFile(dir), Object.entries(all).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
  } else {
    let typed;
    try { typed = coerce(spec, value); } catch (e) { throw new Error(`setting "${name}" ${e.message}`); }
    const all = await readJson(settingsFile(dir), {});
    all[name] = typed;
    await writeJson(settingsFile(dir), all);
  }
  record('system', id, `setting ${name} changed`);
  if (runner.isRunning(id)) await paused(id, async () => {});   // restarts it with the new value
  else await announce();
}

// Every few seconds: refresh every app, and restart one that died on its own
// (at most three times in ten minutes).
export async function supervise() {
  await refreshAll();
  for (const id of await listIds()) {
    const l = liveOf(id);
    if (l.status !== 'error' || l.building || l.pausing || getState().modules[id]?.desired !== 'running' || runner.isRunning(id)) continue;
    l.crashes = (l.crashes || []).filter((t) => Date.now() - t < 600000);
    if (l.crashes.length >= 3) continue;
    l.crashes.push(Date.now());
    record('system', id, 'stopped unexpectedly, restarting', false);
    await start(id).catch(() => {});
  }
}
