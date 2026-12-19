// Keeps Claude Code's home folder (data/claude) healthy. Claude Code stores one
// "project" per folder it worked in: every app gets one, and so does the
// assistant. Without care they pile up for ever. So:
//   - deleting an app deletes its Claude project;
//   - once a day, projects of folders that are no longer ours are removed, and
//     so are session files nobody has touched for two weeks (no conversation
//     and no build is ever resumed after that long).
// The login, settings and plugins are never touched.
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { claudeEnv } from './claude.js';
import { listIds, moduleDir } from './registry.js';
import { sh, record } from './util.js';

const KEEP_DAYS = 14;
const projectsDir = path.join(config.claudeHome, 'projects');
// Claude Code names a project folder after the real path it worked in (long ones are shortened, so compare a prefix).
const realPath = (dir) => { try { return fsSync.realpathSync.native(dir); } catch { return path.resolve(dir); } };
const projectName = (dir) => realPath(dir).replace(/[^A-Za-z0-9]/g, '-');
const belongs = (entry, wanted) => [...wanted].some((w) => entry === w || (w.length > 200 && entry.startsWith(w.slice(0, 200))));
// Working files Claude Code leaves behind, safe to drop once old.
const SCRATCH = ['debug', 'shell-snapshots', 'file-history', 'paste-cache', 'session-env', 'todos', 'sessions', 'backups'];

// Forget everything Claude Code kept about one folder.
export async function forgetProject(dir) {
  await sh(config.claudeBin, ['purge', dir, '--yes'], { timeout: 30000, env: claudeEnv }).catch(() => {});
  await fs.rm(path.join(projectsDir, projectName(dir)), { recursive: true, force: true });
}

// Removes files under dir not touched since `before`, then folders left empty.
async function dropOld(dir, before) {
  let dropped = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      dropped += await dropOld(file, before);
      await fs.rmdir(file).catch(() => {});   // only succeeds when empty
    } else if ((await fs.stat(file).catch(() => null))?.mtimeMs < before) {
      await fs.rm(file, { force: true });
      dropped++;
    }
  }
  return dropped;
}

async function tidy() {
  const ids = await listIds();
  // No app at all while Claude Code has projects is more likely a read error than an empty home: keep everything.
  if (!ids.length) return { projects: 0, files: 0 };
  const wanted = new Set([config.assistantDir, ...ids.map(moduleDir)].map(projectName));
  let projects = 0;
  for (const entry of await fs.readdir(projectsDir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || belongs(entry.name, wanted)) continue;
    await fs.rm(path.join(projectsDir, entry.name), { recursive: true, force: true });
    projects++;
  }
  const before = Date.now() - KEEP_DAYS * 86400000;
  let files = await dropOld(projectsDir, before);
  for (const name of SCRATCH) files += await dropOld(path.join(config.claudeHome, name), before);
  if (projects || files) record('system', null, `tidied Claude Code's folder: ${projects} leftover project${projects === 1 ? '' : 's'}, ${files} old file${files === 1 ? '' : 's'} removed`);
  return { projects, files };
}

export function startUpkeep() {
  tidy().catch(() => {});
  setInterval(() => tidy().catch(() => {}), 24 * 3600000).unref();
}
