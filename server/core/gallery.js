// The gallery: apps shared as files. Publishing an app writes a clean
// archive (no data, settings, secrets or history) into the gallery folder:
// data/gallery, or in a checkout of the project the one beside server/, which
// is shared through git. A remote
// gallery (the address of an index.json, set on the System page) is read as well.
// Whatever is installed from a gallery arrives untrusted, like any import.
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import { config } from './config.js';
import { galleryUrl } from './settings.js';
import { readJson, writeJson, stamp } from './util.js';
import { readMeta, versionOf } from './registry.js';
import * as lifecycle from './lifecycle.js';

const indexFile = path.join(config.galleryDir, 'index.json');
const MAX_ARCHIVE = 50 * 1024 * 1024;

export async function listGallery() {
  const local = (await readJson(indexFile, [])).map((e) => ({ ...e, source: 'local' }));
  let remote = [];
  const address = galleryUrl();
  if (address) {
    try {
      const res = await fetch(address, { signal: AbortSignal.timeout(10000) });
      remote = (await res.json()).map((e) => ({ ...e, source: 'remote', file: new URL(e.file, address).href }));
    } catch { /* the remote gallery is unreachable: show the local one */ }
  }
  // An entry merged in by hand or through git may lack a field: it is skipped, not fatal.
  return [...local, ...remote].filter((e) => e && typeof e.id === 'string' && typeof e.file === 'string').map((e) => ({ ...e, name: String(e.name || e.id), version: versionOf(e) }));
}

export async function publishModule(id) {
  const meta = await readMeta(id);
  await fs.mkdir(config.galleryDir, { recursive: true });
  const file = `${id}.ohjarvis.tgz`;
  await lifecycle.exportArchive(id, { clean: true, to: path.join(config.galleryDir, file) });
  const index = (await readJson(indexFile, [])).filter((e) => e.id !== id);
  index.push({ id, name: meta.name, description: meta.description, version: versionOf(meta), framework: meta.framework || 1, file, published: new Date().toISOString().slice(0, 10) });
  index.sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
  await writeJson(indexFile, index);
  return file;
}

export async function installFromGallery(id) {
  const entry = (await listGallery()).find((e) => e.id === id);
  if (!entry) throw new Error(`the gallery has no app "${id}"`);
  if (entry.source === 'local') return lifecycle.importArchive(path.join(config.galleryDir, path.basename(entry.file)));
  const tmp = path.join(config.dataDir, 'tmp');
  await fs.mkdir(tmp, { recursive: true });
  const file = path.join(tmp, `gallery-${stamp()}.tgz`);
  try {
    const res = await fetch(entry.file, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`the gallery answered ${res.status}`);
    let size = 0;
    await pipeline(res.body, async function* (chunks) {
      for await (const chunk of chunks) {
        if ((size += chunk.length) > MAX_ARCHIVE) throw new Error('this app is larger than 50 MB: not installed');
        yield chunk;
      }
    }, createWriteStream(file));
    return await lifecycle.importArchive(file);
  } finally {
    await fs.rm(file, { force: true });
  }
}
