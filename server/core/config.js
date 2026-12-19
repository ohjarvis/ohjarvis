import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;

// Everything that is yours is in one folder, data/: the apps, what OhJarvis
// itself keeps, Claude Code's folder and the gallery. Only the program is
// outside it. (The tests and the installer put it elsewhere with
// JARVIS_DATA_DIR.) Its real path, because the apps' sandbox goes by those:
// so data/ may be a link, as it is in the Docker image.
const real = (dir) => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } };
const dataDir = real(env.JARVIS_DATA_DIR || path.join(root, 'data'));
// In a checkout of the project the gallery is the one beside server/, which is shared through git.
const projectGallery = path.join(root, '..', 'gallery');

export const config = {
  root,
  host: env.JARVIS_HOST || '0.0.0.0',
  port: Number(env.JARVIS_PORT || 7700),
  tlsPort: Number(env.JARVIS_TLS_PORT || 7743),   // HTTPS, needed for the microphone away from localhost; 0 disables
  // The Claude Code CLI ships with the project (npm dependency).
  claudeBin: env.JARVIS_CLAUDE_BIN || path.join(root, 'node_modules', '.bin', 'claude'),
  // Claude Code keeps everything of its own here (login, sessions, settings), not in the user's home folder.
  claudeHome: path.join(dataDir, 'claude'),
  assistantModel: env.JARVIS_ASSISTANT_MODEL || 'sonnet',   // fast, for talking
  builderModel: env.JARVIS_BUILDER_MODEL || '',             // CLI default, for writing modules
  memoryModel: env.JARVIS_MEMORY_MODEL || 'haiku',          // small and cheap, for keeping the memory
  modulePortBase: Number(env.JARVIS_MODULE_PORT_BASE || 7710),
  appsDir: path.join(dataDir, 'apps'),
  templateDir: path.join(root, 'template'),
  runtimeDir: path.join(root, 'runtime'),
  seedDir: path.join(root, 'seed'),                         // what a new installation starts with
  dataDir,
  galleryDir: !env.JARVIS_DATA_DIR && fs.existsSync(projectGallery) ? projectGallery : path.join(dataDir, 'gallery'),
  galleryUrl: env.JARVIS_GALLERY_URL || '',                                // optional remote index.json
  uiDir: path.join(root, 'core', 'ui'),
  // Extra host names the dashboard may be reached by, beyond this machine's own names and addresses.
  hosts: (env.JARVIS_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
};
config.assistantDir = path.join(config.dataDir, 'assistant');   // where the assistant's Claude Code runs

// The address processes on this machine (the assistant, the apps) use to reach the core.
export const localUrl = () => `http://${['0.0.0.0', '::', ''].includes(config.host) ? '127.0.0.1' : config.host.includes(':') ? `[${config.host}]` : config.host}:${config.port}`;
