// Jarvis's own voice: speech generated on this machine by Piper, an offline
// neural speech engine, so every device hears the same voice. The engine and
// the voice live in data/voices/ (see the README); without them the dashboard
// falls back to the browser's voices.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { config } from './config.js';

const dir = path.join(config.dataDir, 'voices');
const engine = path.join(dir, 'piper', 'piper');

function model() {
  try {
    const all = fs.readdirSync(dir).filter((f) => f.endsWith('.onnx')).sort();
    const wanted = process.env.JARVIS_VOICE ? all.find((f) => f.startsWith(process.env.JARVIS_VOICE)) : all[0];
    return wanted && fs.existsSync(engine) ? path.join(dir, wanted) : null;
  } catch { return null; }
}

// The name of the voice when speech is available, otherwise ''.
export const speechVoice = () => { const m = model(); return m ? path.basename(m, '.onnx') : ''; };

// At most two sentences are generated at once, whatever the number of
// dashboards asking: each one loads the voice, which takes memory and CPU.
const LIMIT = 2;
let active = 0;
const queue = [];
async function turn() {
  if (active < LIMIT) { active++; return; }
  await new Promise((resolve) => queue.push(resolve));   // the slot is handed over as it is
}
const done = () => { if (queue.length) queue.shift()(); else active--; };

// Text to a WAV buffer. rate: 1 is the voice's natural pace. signal: the
// browser that asked went away, so the work stops.
export async function speak(text, rate = 1, signal) {
  const m = model();
  if (!m) throw new Error('no voice is installed on the server');
  await turn();
  try {
    signal?.throwIfAborted();
    return await new Promise((resolve, reject) => {
      const pace = Math.min(1.6, Math.max(0.6, 1 / (Number(rate) || 1)));
      const child = spawn(engine, ['--model', m, '--output_file', '-', '--length_scale', pace.toFixed(2), '--sentence_silence', '0.25'], { stdio: ['pipe', 'pipe', 'pipe'] });
      const chunks = [];
      let stderr = '';
      let stopped = '';
      const stop = (why) => { stopped = why; child.kill(); };
      const timer = setTimeout(() => stop('the speech engine took too long'), 30000);
      const gone = () => stop('nobody is listening any more');
      signal?.addEventListener('abort', gone, { once: true });
      child.stdout.on('data', (c) => chunks.push(c));
      child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-500); });
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', gone);
        const wav = Buffer.concat(chunks);
        // A sound cut off half way is not an answer.
        if (stopped) reject(new Error(stopped));
        else if (wav.length > 44) resolve(wav);
        else reject(new Error(stderr.trim().split('\n').pop() || 'the speech engine produced nothing'));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(String(text).replace(/\s+/g, ' ').slice(0, 1500) + '\n');
    });
  } finally {
    done();
  }
}
