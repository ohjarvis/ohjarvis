// Runs each app as its own Node process on the shared framework host. Every
// app gets the same box, whoever wrote it:
//  - files: it reads its own folder (and the framework), and writes only its
//    own data/ folder (Node's permission model);
//  - processes: it cannot start programs or threads;
//  - memory: a fixed share, so an app that leaks stops itself, not the machine;
//  - network: open, except OhJarvis's own address and local sockets (the
//    framework host refuses those: runtime/host.js).
// This keeps a faulty app in its lane. It is not a wall against an app written
// to do harm (Node's permission model does not claim to be one), which is why
// an app from outside is reviewed and approved before it runs.
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { config, localUrl } from './config.js';

const procs = new Map();   // id -> { child, out, exited }
const locks = new Map();   // id -> the start or stop under way
const host = path.join(config.runtimeDir, 'host.js');
const LOG_TAIL = 64000;    // characters of output kept per app
const MEMORY_MB = 256;     // JavaScript memory of one app

const sandbox = (dir, writable, { net }) => [
  '--disable-warning=ExperimentalWarning', `--max-old-space-size=${MEMORY_MB}`,
  '--permission', `--allow-fs-read=${dir}`, `--allow-fs-read=${config.runtimeDir}`, `--allow-fs-write=${writable}`,
  ...(net ? ['--allow-net'] : []),
  host,
];
// The time zone goes along when it is set that way (Docker), so that an app's times are the user's.
const baseEnv = (dir, data) => ({ PATH: process.env.PATH, ...(process.env.TZ ? { TZ: process.env.TZ } : {}), MODULE_DIR: dir, DATA_DIR: data });

// One start or stop of an app at a time.
function locked(id, fn) {
  const run = (locks.get(id) || Promise.resolve()).then(fn, fn);
  locks.set(id, run.catch(() => {}));
  return run;
}

function halt(id) {
  const rec = procs.get(id);
  if (!rec || rec.exited) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => rec.child.kill('SIGKILL'), 3000);
    rec.child.once('exit', () => { clearTimeout(force); resolve(); });
    rec.child.kill('SIGTERM');
  });
}

export const runner = {
  start({ id, dir, port, token }) {
    return locked(id, async () => {
      await halt(id);
      const data = path.join(dir, 'data');
      const child = spawn(process.execPath, sandbox(dir, data, { net: true }), {
        cwd: dir,
        env: { ...baseEnv(dir, data), PORT: String(port), MODULE_TOKEN: token, CORE_URL: localUrl(), CORE_PORTS: [config.port, config.tlsPort].filter(Boolean).join(',') },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const rec = { child, out: '', exited: false };
      const keep = (chunk) => { rec.out = (rec.out + chunk).slice(-LOG_TAIL); };
      child.stdout.setEncoding('utf8').on('data', keep);
      child.stderr.setEncoding('utf8').on('data', keep);
      child.on('error', (e) => { keep(`failed to start: ${e.message}\n`); rec.exited = true; });
      child.on('exit', () => { rec.exited = true; });
      procs.set(id, rec);
    });
  },
  stop(id) { return locked(id, () => halt(id)); },
  isRunning(id) { const rec = procs.get(id); return !!rec && !rec.exited; },
  logs(id) { return procs.get(id)?.out || ''; },
  async remove(id) { await this.stop(id); procs.delete(id); },
  // Run the app's tests.js, and the framework's check of the app rules, in the
  // same sandbox, without network, on an empty database.
  // Resolves the list of { name, ok, error, rules }.
  async test(dir) {
    const data = path.join(dir, 'data', '.test');
    await fs.rm(data, { recursive: true, force: true });
    await fs.mkdir(data, { recursive: true });
    try {
      const out = await new Promise((resolve) => {
        execFile(process.execPath, sandbox(dir, data, { net: false }), {
          cwd: dir, timeout: 60000, maxBuffer: 16e6, env: { ...baseEnv(dir, data), PORT: '0', JARVIS_TEST: '1' },
        }, (err, stdout, stderr) => resolve({ stdout, stderr, err }));
      });
      // The framework prints the results last; anything the app printed comes before.
      const line = out.stdout.split('\n').findLast((l) => l.startsWith('JARVIS_TEST_RESULT '));
      if (!line) {
        const why = out.err?.killed ? 'the tests did not finish within a minute'
          : out.err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'the tests printed too much'
          : (out.stderr || out.stdout).slice(-1500);
        return [{ name: 'tests run', ok: false, error: why }];
      }
      return JSON.parse(line.slice('JARVIS_TEST_RESULT '.length));
    } finally {
      await fs.rm(data, { recursive: true, force: true });
    }
  },
  stopAll() { for (const rec of procs.values()) if (!rec.exited) rec.child.kill('SIGTERM'); },
};
