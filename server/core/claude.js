// Everything that runs the Claude Code CLI goes through here: the account,
// one-off runs (builds, reviews, automations, apps' AI) and the long-lived
// process the assistant talks through.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { sh, onJsonLines } from './util.js';

export const INSTALL_HINT = "Claude Code is missing from this Oh'Jarvis. In the server folder run `npm install`.";
export const LOGIN_HINT = 'Jarvis is not signed in to Claude. Open System and sign in.';

// How a run ended. Without a valid sign-in Claude Code says "Please run /login",
// a command of its terminal: here that is done on the System page.
export function outcome(ev) {
  const isError = !!ev.is_error;
  const result = ev.result || '';
  return { result: isError && /\brun \/login\b/.test(result) ? LOGIN_HINT : result, isError };
}

// Every Claude Code process gets the project's own home, so nothing is read from or written to ~/.claude.
fs.mkdirSync(config.claudeHome, { recursive: true });
// The time zone is read each time: it can be changed on the System page.
export const claudeEnv = { ...process.env, CLAUDE_CONFIG_DIR: config.claudeHome, get TZ() { return process.env.TZ; } };

// Settings, hooks and MCP servers come only from OhJarvis's own home, never
// from the folder Claude Code works in: an app that came from outside could
// otherwise make Claude Code run commands on this machine.
const ISOLATED = ['--setting-sources', 'user', '--strict-mcp-config'];

// ---- the Claude account ---------------------------------------------------------
// Who Claude Code is signed in as. signedIn is null when it cannot be told.
export async function account() {
  try {
    const { stdout } = await sh(config.claudeBin, ['auth', 'status'], { timeout: 20000, env: claudeEnv }).catch((e) => e);
    const s = JSON.parse(stdout);
    return { signedIn: !!s.loggedIn, email: s.email || '', organisation: s.orgName || '', plan: s.subscriptionType || '', method: s.authMethod || '' };
  } catch { return { signedIn: null }; }
}

// Signing in from the dashboard: Claude Code prints an address to open and then
// waits for the code that page shows. One attempt at a time.
const WRONG_CODE = 'That is not the sign-in code. The short code from the email goes into the claude.ai page. Once you approve there, claude.ai shows a long code: paste that one here.';
let attempt = null;
export function startSignIn() {
  attempt?.child.kill();
  return new Promise((resolve, reject) => {
    // BROWSER: do not try to open a browser on the server itself.
    const child = spawn(config.claudeBin, ['auth', 'login'], { env: { ...claudeEnv, BROWSER: 'true' }, stdio: ['pipe', 'pipe', 'pipe'] });
    const mine = { child, text: '', done: new Promise((r) => child.on('close', (code) => r(code))) };
    attempt = mine;
    const read = (chunk) => {
      mine.text += chunk;
      const url = mine.text.match(/(https:\/\/\S+)\s/);   // only once the whole address has arrived
      if (url) resolve({ url: url[1] });
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', () => { if (attempt === mine) attempt = null; reject(new Error(mine.text.trim().split('\n').pop() || 'Claude Code did not offer a sign-in address')); });
    setTimeout(() => child.kill(), 15 * 60000).unref();   // an abandoned attempt does not linger
  });
}
export async function finishSignIn(code) {
  const mine = attempt;
  if (!mine) throw new Error('This sign-in is no longer open (it lasts 15 minutes, and ends when Jarvis restarts).');
  code = String(code).trim();
  // Claude Code gives up after one wrong code, so an obvious mix-up is caught here and the attempt stays open.
  if (code.length < 20) throw new Error(WRONG_CODE);
  const from = mine.text.length;
  mine.child.stdin.write(code + '\n');
  const exit = await Promise.race([mine.done, new Promise((r) => setTimeout(() => r('timeout'), 45000))]);
  if (exit === 'timeout') mine.child.kill();
  if (exit !== 0) {
    const why = mine.text.slice(from).trim().split('\n').filter(Boolean).pop() || 'That code was not accepted';
    console.log(`Claude sign-in failed (${exit}): ${why}`);
    throw new Error(why);
  }
  console.log('Claude sign-in succeeded');
}
export async function signOut() {
  attempt?.child.kill();
  await sh(config.claudeBin, ['auth', 'logout'], { timeout: 20000, env: claudeEnv });
}

export async function claudeVersion() {
  try {
    const { stdout } = await sh(config.claudeBin, ['--version'], { timeout: 15000, env: claudeEnv });
    return stdout.trim();
  } catch { return null; }
}

// ---- a folder Claude Code works in ---------------------------------------------------
// An app folder only ever holds OhJarvis's own contract for Claude Code: any
// other instructions or Claude settings it carries (from an import, say) are removed.
export async function prepareFolder(dir) {
  const walk = async (sub) => {
    for (const e of await fsp.readdir(sub, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(sub, e.name);
      if (['.claude', 'CLAUDE.md', 'CLAUDE.local.md', '.mcp.json'].includes(e.name)) await fsp.rm(full, { recursive: true, force: true });
      else if (e.isDirectory() && !['node_modules', 'data', 'snapshots'].includes(e.name)) await walk(full);
    }
  };
  await walk(dir);
  await fsp.copyFile(path.join(config.templateDir, 'CLAUDE.md'), path.join(dir, 'CLAUDE.md'));
}

// ---- processes ---------------------------------------------------------------------
const running = new Set();
// Stops every Claude Code process (when OhJarvis shuts down).
export function stopAll() { for (const child of running) child.kill(); }

// Starts Claude Code in headless mode and hands each JSON event it writes to onEvent.
// stdin stays open: the caller writes the prompt (or, with stream-json input, messages).
export function spawnClaude(args, { cwd, onEvent }) {
  const child = spawn(config.claudeBin, ['-p', '--output-format', 'stream-json', '--verbose', ...ISOLATED, ...args], {
    cwd, env: claudeEnv, stdio: ['pipe', 'pipe', 'pipe'],
  });
  running.add(child);
  child.on('close', () => running.delete(child));
  child.stderrTail = '';
  onJsonLines(child.stdout, onEvent);
  child.stderr.on('data', (chunk) => { child.stderrTail = (child.stderrTail + chunk).slice(-4000); });
  child.stdin.on('error', () => {});   // Claude Code may exit before reading everything
  return child;
}

// Runs one headless turn. Resolves { result, sessionId, isError }.
// onTool receives { name, input } for every tool Claude Code uses.
export function runClaude({ prompt, cwd, args = [], onTool = () => {}, timeout = 10 * 60000 }) {
  return new Promise((resolve, reject) => {
    let sessionId = null;
    let final = null;
    const child = spawnClaude(args, {
      cwd,
      onEvent(ev) {
        if (ev.session_id) sessionId = ev.session_id;
        if (ev.type === 'assistant') for (const part of ev.message?.content || []) if (part.type === 'tool_use') onTool({ name: part.name, input: part.input });
        if (ev.type === 'result') final = { ...outcome(ev), sessionId };
      },
    });
    let late = false;
    const timer = setTimeout(() => { late = true; child.kill(); }, timeout);
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(e.code === 'ENOENT' ? INSTALL_HINT : e.message)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (final) return resolve({ ...final, sessionId });
      if (late) return reject(new Error(`Claude Code did not finish within ${Math.round(timeout / 60000)} minutes`));
      reject(new Error(child.stderrTail.trim() || `Claude Code exited with code ${code}`));
    });
    child.stdin.end(prompt);
  });
}
