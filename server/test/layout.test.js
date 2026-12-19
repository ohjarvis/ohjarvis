// The data folder: what a new installation starts with, and how the folders of
// an earlier copy move into it. Runs core/layout.js in a made-up installation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const core = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core');
let tmp;
before(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ohjarvis-layout-'))); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

// An installation with these files in it ({ 'path': 'content' }).
function installation(name, files) {
  const root = path.join(tmp, name, 'server');
  const put = (file, text) => { const to = path.join(root, file); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, text); };
  for (const f of ['config.js', 'layout.js']) put(`core/${f}`, fs.readFileSync(path.join(core, f), 'utf8'));
  put('package.json', '{"type":"module"}');
  for (const [file, text] of Object.entries({ 'seed/apps/home-sim/module.json': 'shipped', ...files })) put(file, text);
  const start = (env = {}) => {
    const { JARVIS_DATA_DIR, ...rest } = process.env;
    const code = "import './core/layout.js'; import { config } from './core/config.js'; console.log('CONFIG ' + JSON.stringify(config));";
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: root, env: { ...rest, ...env }, encoding: 'utf8' });
    return JSON.parse(out.split('CONFIG ')[1]);
  };
  return { root, put, start, read: (file) => fs.readFileSync(path.join(root, file), 'utf8'), has: (file) => fs.existsSync(path.join(root, file)) };
}

test('a new installation gets the simulated home and the gallery, once, all inside data/', () => {
  const i = installation('new', { 'seed/gallery/index.json': '[]' });
  const config = i.start();
  for (const dir of [config.appsDir, config.claudeHome, config.galleryDir]) assert.equal(path.dirname(dir), path.join(i.root, 'data'));
  assert.equal(i.read('data/apps/home-sim/module.json'), 'shipped');
  assert.equal(i.read('data/gallery/index.json'), '[]');
  // What is yours stays as you left it.
  fs.rmSync(path.join(i.root, 'data/apps/home-sim'), { recursive: true });
  i.put('data/gallery/index.json', '[1]');
  i.start();
  assert.equal(i.has('data/apps/home-sim'), false);
  assert.equal(i.read('data/gallery/index.json'), '[1]');
});

test('the apps and the sign-in of an earlier copy move into data/', () => {
  const i = installation('earlier', { 'data/core.db': 'db', 'apps/mine/data/module.db': 'mine', 'apps/home-sim/module.json': 'changed', 'temp/.credentials.json': 'signed in', 'home/.credentials.json': 'older' });
  i.start();
  i.start();
  assert.equal(i.read('data/apps/mine/data/module.db'), 'mine');
  assert.equal(i.read('data/apps/home-sim/module.json'), 'changed');
  assert.equal(i.read('data/claude/.credentials.json'), 'signed in');
  assert.equal(i.read('data/core.db'), 'db');
  assert.equal(i.has('apps') || i.has('temp'), false);
  assert.equal(i.read('home/.credentials.json'), 'older', 'never over the newer one, and never thrown away');
});

test('with a data folder elsewhere, this copy keeps its own apps', () => {
  const i = installation('elsewhere', { 'apps/mine/module.json': 'mine', 'temp/.credentials.json': 'signed in' });
  const other = path.join(tmp, 'other');
  const config = i.start({ JARVIS_DATA_DIR: other });
  assert.equal(config.appsDir, path.join(other, 'apps'));
  assert.deepEqual(fs.readdirSync(config.appsDir), ['home-sim']);
  assert.ok(i.has('apps/mine/module.json') && i.has('temp/.credentials.json') && !i.has('data'));
});

test('data/ may be a link, and a checkout uses the gallery beside server/', () => {
  const i = installation('linked', {});
  const volume = path.join(tmp, 'volume');
  fs.mkdirSync(volume);
  fs.symlinkSync(volume, path.join(i.root, 'data'));
  assert.equal(i.start().appsDir, path.join(volume, 'apps'));
  fs.mkdirSync(path.join(i.root, '..', 'gallery'));
  assert.equal(i.start().galleryDir, path.join(i.root, '..', 'gallery'));
});
