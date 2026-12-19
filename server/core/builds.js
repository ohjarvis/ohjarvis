// The build history of an app: one line per build in .jarvis/builds.jsonl, and
// the exact changes of each successful build in .jarvis/diffs/.
import fs from 'node:fs/promises';
import path from 'node:path';
import { sh, exists } from './util.js';
import { moduleDir } from './registry.js';

// What counts as an app's code (everything else is data, settings or history).
const CODE = ['module.json', 'package.json', 'README.md', 'operations.js', 'dashboard.js', 'tasks.js', 'events.js', 'webhooks.js', 'health.js', 'tests.js', 'storage', 'lib', 'screen'];
const KEEP_DIFFS = 50;

const jarvisDir = (id) => path.join(moduleDir(id), '.jarvis');
const historyFile = (id) => path.join(jarvisDir(id), 'builds.jsonl');

export async function logBuild(id, entry) {
  if (!(await exists(moduleDir(id)))) return;   // the app was deleted meanwhile: do not bring its folder back
  await fs.mkdir(jarvisDir(id), { recursive: true });
  await fs.appendFile(historyFile(id), JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
}

export async function listBuilds(id) {
  const text = await fs.readFile(historyFile(id), 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse();
}

export async function readDiff(id, name) {
  if (!/^[0-9-]+\.diff$/.test(name)) throw new Error('unknown build');
  return fs.readFile(path.join(jarvisDir(id), 'diffs', name), 'utf8');
}

// A copy of the app's code, to compare with after the build.
export async function copyCode(id, to) {
  await fs.rm(to, { recursive: true, force: true });
  await fs.mkdir(to, { recursive: true });
  for (const item of CODE) {
    const from = path.join(moduleDir(id), item);
    if (await exists(from)) await fs.cp(from, path.join(to, item), { recursive: true });
  }
}

// Compares the app's code with the copy in `before`, keeps the diff, and removes the copy.
export async function saveChanges(id, before, name) {
  const root = path.dirname(before);
  await copyCode(id, path.join(root, 'post'));
  try {
    const git = (args) => sh('git', ['diff', '--no-index', '--no-color', ...args, 'pre', 'post'], { cwd: root, maxBuffer: 8e6 })
      .then((r) => r.stdout, (e) => e.stdout || ''); // git exits 1 when there are differences
    const files = (await git(['--numstat'])).split('\n').filter(Boolean).map((line) => {
      const [added, removed, ...rest] = line.split('\t');
      const file = rest.join('\t').replace(/^\{pre => post\}\//, '').replace(/^.* => post\//, '').replace(/^(pre|post)\//, '');
      return { file, added: Number(added) || 0, removed: Number(removed) || 0 };
    });
    const diffs = path.join(jarvisDir(id), 'diffs');
    await fs.mkdir(diffs, { recursive: true });
    await fs.writeFile(path.join(diffs, name), (await git([])).replace(/([ab])\/(pre|post)\//g, '$1/'));
    // Only the latest diffs are kept; the history lines stay.
    for (const old of (await fs.readdir(diffs)).sort().reverse().slice(KEEP_DIFFS)) await fs.rm(path.join(diffs, old), { force: true });
    return files;
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
