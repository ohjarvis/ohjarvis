// The app rules that can be checked by reading an app's folder, without
// running it: its layout, its module.json, its settings, and what its code may
// not do. (The rules that need the app to run, its dashboard and operations,
// are checked by the framework in test mode: runtime/design.js.)
//
// One check, the same for every app, whoever wrote it and whenever:
//  - a build is deployed only when it passes (the builder is given the list);
//  - every app's page says whether it follows the rules, and offers to bring
//    it in line.
// The rules themselves are written for the builder in template/CLAUDE.md.
import fs from 'node:fs/promises';
import path from 'node:path';
import { FRAMEWORK } from '../runtime/settings.js';

// The fixed layout: what an app is made of, and what OhJarvis keeps beside it.
const FILES = ['module.json', 'operations.js', 'dashboard.js', 'tasks.js', 'events.js', 'webhooks.js', 'health.js', 'tests.js', 'package.json', 'README.md'];
const FOLDERS = ['storage', 'lib', 'screen'];
const MANAGED = ['config', 'data', 'snapshots', 'node_modules', '.jarvis', 'CLAUDE.md', '.gitignore', 'package-lock.json'];
const REQUIRED = ['module.json', 'operations.js', 'dashboard.js', 'tests.js', 'README.md'];

export const MAX_SETTINGS = 8;
const SETTING_KEYS = ['description', 'type', 'default', 'required', 'secret'];
const SETTING_TYPES = ['string', 'number', 'boolean', 'list'];
const CREDENTIAL = /(token|password|passwd|secret|api_?key|credential|private_key)/i;
const PERMISSIONS = ['discovery', 'webhooks', 'packages'];

// What app code may not contain, and what to do instead.
const FORBIDDEN = [
  [/\bchild_process\b/, 'starts other programs (child_process); an app cannot'],
  [/['"](node:)?(sqlite|worker_threads|cluster|inspector)['"]/, 'loads a Node module apps may not use; the database is jarvis.db'],
  [/\bcreateServer\s*\(/, 'opens a server; an app receives calls through webhooks.js only'],
  [/(^|[^.\w$])fetch\s*\(/, 'calls fetch directly; use jarvis.fetch or jarvis.fetchJson, which have a timeout, clear errors, and can be tested'],
  [/\bprocess\s*\.\s*(env|exit|chdir)\b/, 'uses process.env, process.exit or process.chdir; values come from jarvis.settings, and the framework owns the process'],
];

// Comments say what code does not do: they are left out of the scan.
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');

async function codeFiles(dir) {
  const out = [];
  for (const name of FILES) if (name.endsWith('.js') && (await exists(path.join(dir, name)))) out.push(name);
  const walk = async (sub) => {
    for (const e of await fs.readdir(path.join(dir, sub), { withFileTypes: true }).catch(() => [])) {
      const rel = path.join(sub, e.name);
      if (e.isDirectory()) await walk(rel);
      else if (/\.m?js$/.test(e.name)) out.push(rel);
    }
  };
  await walk('lib');
  return out;
}
const exists = (p) => fs.access(p).then(() => true, () => false);

function settingProblems(settings) {
  const out = [];
  const names = Object.keys(settings);
  if (names.length > MAX_SETTINGS) out.push(`it declares ${names.length} settings; at most ${MAX_SETTINGS}. Settings are only the user's own choices and the credentials: make the rest constants in the code`);
  for (const [name, spec] of Object.entries(settings)) {
    const where = `the setting "${name}"`;
    if (!/^[a-z][a-z0-9_]*$/.test(name)) out.push(`${where} must be named in snake_case`);
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) { out.push(`${where} must be an object`); continue; }
    for (const key of Object.keys(spec)) if (!SETTING_KEYS.includes(key)) out.push(`${where} has the unknown field "${key}" (the fields are ${SETTING_KEYS.join(', ')})`);
    const type = spec.type ?? 'string';
    if (!SETTING_TYPES.includes(type)) out.push(`${where} has the type "${type}"; the types are ${SETTING_TYPES.join(', ')}`);
    const text = String(spec.description || '').trim();
    if (text.length < 10) out.push(`${where} needs a description: one plain sentence telling the user what to put in it`);
    else if (text.length > 160) out.push(`${where}: its description is ${text.length} characters; at most 160`);
    const hasDefault = spec.default !== undefined && spec.default !== null && spec.default !== '';
    if (spec.secret) {
      if (type !== 'string') out.push(`${where} is secret, so its type is string`);
      if (hasDefault) out.push(`${where} is secret and has a default: a credential is never written in the app`);
    } else {
      if (CREDENTIAL.test(name)) out.push(`${where} looks like a credential: mark it "secret": true`);
      if (spec.required && hasDefault) out.push(`${where} is both required and has a default: it is one or the other`);
      if (!spec.required && !hasDefault) out.push(`${where} has no default and is not required: give it a default, or mark it required if the app cannot work without it`);
      if (hasDefault) {
        const d = spec.default;
        const fits = type === 'number' ? typeof d === 'number' : type === 'boolean' ? typeof d === 'boolean' : type === 'list' ? Array.isArray(d) && d.every((x) => typeof x === 'string') : typeof d === 'string';
        if (!fits) out.push(`${where}: its default does not have the type ${type}`);
      }
    }
  }
  return out;
}

// Everything in which the app in `dir` departs from the rules; empty when it follows them.
export async function check(dir, id = path.basename(dir)) {
  const out = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const known = e.isDirectory() ? [...FOLDERS, ...MANAGED] : [...FILES, ...MANAGED];
    if (!known.includes(e.name)) out.push(`"${e.name}${e.isDirectory() ? '/' : ''}" is not part of the app layout (helpers go in lib/, pages in screen/)`);
  }
  for (const name of REQUIRED) if (!entries.some((e) => e.name === name && e.isFile())) out.push(`${name} is missing`);

  let meta = null;
  try { meta = JSON.parse(await fs.readFile(path.join(dir, 'module.json'), 'utf8')); } catch { /* reported below */ }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return [...out, 'module.json is not a JSON object'];
  if (meta.id !== id) out.push(`module.json: "id" must stay "${id}"`);
  if (typeof meta.name !== 'string' || !meta.name.trim()) out.push('module.json: "name" is missing');
  if (typeof meta.description !== 'string' || meta.description.trim().length < 10) out.push('module.json: "description" must say in a sentence what the app does');
  if (!Number.isInteger(meta.version) || meta.version < 1) out.push('module.json: "version" is a whole number that Oh\'Jarvis sets itself');
  if (meta.framework !== FRAMEWORK) out.push(`module.json: "framework" is ${JSON.stringify(meta.framework ?? null)}; this Oh'Jarvis speaks app format ${FRAMEWORK}`);
  for (const key of ['permissions', 'connectors', 'modules']) {
    if (meta[key] !== undefined && !(Array.isArray(meta[key]) && meta[key].every((x) => typeof x === 'string'))) out.push(`module.json: "${key}" must be a list of names`);
  }
  for (const p of Array.isArray(meta.permissions) ? meta.permissions : []) if (!PERMISSIONS.includes(p)) out.push(`module.json: "${p}" is not a permission (they are ${PERMISSIONS.join(', ')}; AI is "ai": true)`);
  const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (meta.settings !== undefined && !plain(meta.settings)) out.push('module.json: "settings" must be an object');
  else out.push(...settingProblems(meta.settings || {}));
  const events = plain(meta.events) ? meta.events : {};
  if (meta.events !== undefined && !plain(meta.events)) out.push('module.json: "events" must be an object');
  for (const [name, text] of Object.entries(events)) {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) out.push(`the event "${name}" must be named in snake_case`);
    if (typeof text !== 'string' || text.trim().length < 10) out.push(`the event "${name}" needs one line on what it means and what data comes with it`);
  }

  const emitted = new Set();
  let all = '';
  for (const file of await codeFiles(dir)) {
    const code = withoutComments(await fs.readFile(path.join(dir, file), 'utf8').catch(() => ''));
    for (const [pattern, why] of FORBIDDEN) if (pattern.test(code)) out.push(`${file} ${why}`);
    for (const m of code.matchAll(/\.emit\(\s*['"]([A-Za-z0-9_]+)['"]/g)) emitted.add(m[1]);
    if (file !== 'tests.js') all += code;
  }
  for (const name of emitted) if (!Object.hasOwn(events, name)) out.push(`the event "${name}" is announced in the code but not declared under "events" in module.json`);
  // A declared event is a promise to automations: its name must at least occur in the code.
  for (const name of Object.keys(events)) if (!new RegExp(`['"\`]${name}['"\`]`).test(all)) out.push(`the event "${name}" is declared in module.json but the code never announces it`);

  const pkg = await fs.readFile(path.join(dir, 'package.json'), 'utf8').then(JSON.parse, () => null);
  if (pkg && Object.keys(pkg.dependencies || {}).length && !(meta.permissions || []).includes('packages')) out.push('package.json lists dependencies, but module.json does not ask for the "packages" permission');
  if ((await exists(path.join(dir, 'webhooks.js'))) && !(meta.permissions || []).includes('webhooks')) out.push('webhooks.js exists, but module.json does not ask for the "webhooks" permission');

  const readme = await fs.readFile(path.join(dir, 'README.md'), 'utf8').catch(() => '');
  if (readme && (/\{\{\w+\}\}/.test(readme) || /has not been built/i.test(readme))) out.push('README.md is still the empty template: say what the app does, what to ask, and its settings');
  return out;
}

// The same list, remembered for a few seconds: the dashboard asks often. A
// module.json that changed meanwhile (a copy being named, a build) is read again.
const cache = new Map();   // dir -> { at, stamp, problems }
export async function problemsOf(dir, id) {
  const stamp = await fs.stat(path.join(dir, 'module.json')).then((s) => `${s.mtimeMs}:${s.size}`, () => '');
  const hit = cache.get(dir);
  if (hit && hit.stamp === stamp && Date.now() - hit.at < 20000) return hit.problems;
  const problems = await check(dir, id).catch((e) => [`the app cannot be read: ${e.message}`]);
  cache.set(dir, { at: Date.now(), stamp, problems });
  return problems;
}
export const forget = (dir) => cache.delete(dir);
