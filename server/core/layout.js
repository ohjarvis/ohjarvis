// Puts data/, the one folder that holds everything that is yours, in order
// before anything else reads it (server.js imports this first):
//   - what earlier copies kept beside data/ moves into it;
//   - a new installation gets the simulated home and, where one ships with the
//     program, the gallery. Both are yours from then on: an upgrade never
//     overwrites them, and what you delete does not come back.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const { root, dataDir, appsDir, claudeHome, galleryDir, seedDir } = config;

function move(from, to) {
  if (!fs.existsSync(from) || fs.existsSync(to)) return;
  fs.renameSync(from, to);
  console.log(`Moved ${from} to ${to}`);
}

// Copied under another name first, so that a start cut short leaves nothing half done.
function seed(name, to) {
  const from = path.join(seedDir, name);
  if (!fs.existsSync(from) || fs.existsSync(to)) return;
  const part = `${to}.part`;
  fs.rmSync(part, { recursive: true, force: true });
  fs.cpSync(from, part, { recursive: true });
  fs.renameSync(part, to);
}

fs.mkdirSync(dataDir, { recursive: true });
// Only into this copy's own data/: a test that runs with another folder must not take the apps with it.
if (!process.env.JARVIS_DATA_DIR) {
  move(path.join(root, 'apps'), appsDir);
  move(path.join(root, 'temp'), claudeHome);
  move(path.join(root, 'home'), claudeHome);
}
seed('apps', appsDir);
seed('gallery', galleryDir);
