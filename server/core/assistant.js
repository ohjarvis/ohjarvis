// The assistant: the single voice the user talks to. It is Claude Code in
// headless mode with exactly one tool source, the OhJarvis MCP endpoint, so
// every request is routed to an app operation or a management tool.
//
// One Claude Code process stays alive between messages (so a reply does not
// pay the start-up time each turn) and streams its answer as it is written.
// It is restarted when the set of tools changes, and the conversation starts
// afresh after a long silence. What should outlive a conversation is kept by
// the memory (memory.js): it adds what Jarvis remembers to its instructions,
// and to each message the memories that look related to it.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, localUrl } from './config.js';
import { runClaude, spawnClaude, outcome, INSTALL_HINT } from './claude.js';
import { aiArgs } from './ai.js';
import { publish } from './util.js';
import { getState, listIds } from './registry.js';
import { listTools } from './tools.js';
import { saveChat, recentChat, clearChat } from './store.js';
import { SAY_RULE, SAY_REMINDER, splitSay } from './say.js';
import * as confirm from './confirm.js';
import * as memory from './memory.js';

export const mcpToken = crypto.randomBytes(24).toString('hex');
const workDir = config.assistantDir;
const mcpFile = path.join(workDir, 'mcp.json');
const IDLE = 30 * 60000;          // after this long without a message, the next one starts a new conversation
const TURN_LIMIT = 3 * 60000;

const SYSTEM = `You are Jarvis, the voice of Oh'Jarvis, a personal assistant that runs in the user's home.
Oh'Jarvis is made of apps (called modules in your tools): small services built for the user. Your tools are the operations of the running apps (named <module>__<operation>) and the jarvis__ tools that manage apps, automations, connectors and notifications. When talking to the user, call them apps.

How to work:
- Do what is asked by calling the right operation. Never claim something was done unless a tool call did it, and report real results.
- A request may need several operations or several apps; chain them.
- If no running app can do it, call jarvis__note_missing_capability, say so in one sentence and offer to build an app for it. Once the user agrees, or if they asked for it outright, call jarvis__create_module with what they said. Do not interview them: the builder inspects the home network, reads the real documentation, designs the whole app, and asks only if it must.
- When the builder is waiting for answers about an app (you are told so with the user's message, or list_modules shows "builder_asks") and the user answers, pass the answer with jarvis__answer_builder.
- If the user wants an existing app to behave differently, use jarvis__modify_module. If an app stopped working, use jarvis__repair_module.
- For anything that should happen later, repeatedly, or in reaction to something ("every morning", "when the door opens"), create an automation. Apps announce events (listed under "emits" in module_status); prefer an event trigger for reactions.
- For "what happened", "what did I miss" or a briefing, use jarvis__history and jarvis__briefing. For "what is on my network", use jarvis__discover_devices.
- Some things need the user's own confirmation: risky operations, deleting, restoring, and allowing an app's permissions. When a tool answers that it is waiting for confirmation, tell the user to confirm on the dashboard or by saying "yes". You cannot confirm for them; do not retry the call.
- Never ask for passwords or tokens in the conversation. Secret settings and notification channels are typed by the user in the dashboard (the app's Settings, or the System page).
- If an app reports an error, look at jarvis__module_status before answering.

Style: your replies are shown in a small chat panel. Answer in the user's language, in one to three short sentences, no markdown, no lists unless asked, no technical identifiers unless useful.

${SAY_RULE}`;

export async function prepareAssistant() {
  await fs.mkdir(workDir, { recursive: true });
  await fs.writeFile(mcpFile, JSON.stringify({
    mcpServers: { ohjarvis: { type: 'http', url: `${localUrl()}/mcp`, headers: { Authorization: `Bearer ${mcpToken}` } } },
  }, null, 2), { mode: 0o600 });
}

const baseArgs = () => [
  '--mcp-config', mcpFile,
  '--allowedTools', 'mcp__ohjarvis', '--tools', '',
  '--system-prompt', SYSTEM + memory.promptPart(),   // what Jarvis remembers, as it is when the process starts
  ...aiArgs('assistant'),
];

// ---- conversation history (kept in the store) --------------------------------
export const chatHistory = recentChat;
function post(message) {
  const entry = { ts: Date.now(), ...message };
  saveChat(entry);
  publish('chat', entry);
}
// Messages published elsewhere (builds, notifications, automations).
export function remember(entry) {
  if (entry.ts) return;
  entry.ts = Date.now();
  saveChat(entry);
}

const shortTool = (name) => name.replace(/^mcp__ohjarvis__/, '').replace(/^jarvis__/, '').replace('__', ' › ');

// ---- the long-lived Claude Code process ------------------------------------------
let proc = null;
let session = null;   // the conversation the next process resumes
let lastTurn = 0;
let idleTimer = null;
let recalled = new Set();   // the memories this conversation was given already

function handle(p, ev) {
  p.heard = true;
  if (ev.session_id) p.sessionId = ev.session_id;
  const t = p.turn;
  if (!t) return;
  if (ev.type === 'stream_event') {
    const e = ev.event || {};
    if (e.type === 'message_start') t.text = t.shown = '';
    if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') {
      t.text += e.delta.text;
      const { text } = splitSay(t.text, true);
      if (text && text !== t.shown) publish('chat-delta', { text: t.shown = text });
    }
  } else if (ev.type === 'assistant') {
    for (const part of ev.message?.content || []) if (part.type === 'tool_use') publish('tool', { name: shortTool(part.name) });
  } else if (ev.type === 'result') {
    p.turn = null;
    t.resolve(outcome(ev));
  }
}

function fail(p, message) {
  if (proc === p) proc = null;
  p.turn?.reject(new Error(message));
  p.turn = null;
}

function start(signature) {
  const p = { signature, sessionId: session, resumed: !!session, heard: false, turn: null };
  p.child = spawnClaude(['--input-format', 'stream-json', '--include-partial-messages', ...baseArgs(), ...(session ? ['--resume', session] : [])], {
    cwd: workDir, onEvent: (ev) => handle(p, ev),
  });
  p.child.on('error', (e) => fail(p, e.code === 'ENOENT' ? INSTALL_HINT : e.message));
  p.child.on('close', (code) => fail(p, p.child.stderrTail.trim() || `Claude Code stopped (code ${code})`));
  return p;
}

// Stops the process; the conversation goes on with the next message.
export function stopAssistant() {
  const p = proc;
  proc = null;
  p?.child.kill();
}

function send(p, text) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { p.child.kill(); reject(new Error('Jarvis did not answer within three minutes.')); }, TURN_LIMIT);
    p.turn = {
      text: '',    // what the model wrote so far
      shown: '',   // what the user sees of it
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    };
    p.child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n');
  });
}

// What Jarvis should know with this message but the user did not say: the
// memories that look related to it, and questions the builder waits on.
async function context(text) {
  const asking = [];
  for (const id of await listIds()) {
    const q = getState().modules[id]?.asking?.questions;
    if (q) asking.push(`- app "${id}": ${q}`);
  }
  return memory.contextFor(text, recalled)
    + (asking.length ? `\n\n(Not from the user: the builder is waiting for answers before it goes on.\n${asking.join('\n')}\nIf this message answers them, pass it on with jarvis__answer_builder.)` : '');
}

async function turn(text) {
  // A conversation left alone for half an hour starts fresh, so the context
  // (and the cost of each turn) does not grow without end.
  if (Date.now() - lastTurn > IDLE) { session = null; recalled = new Set(); stopAssistant(); }
  lastTurn = Date.now();
  clearTimeout(idleTimer);
  idleTimer = setTimeout(stopAssistant, IDLE).unref();   // nobody talks: the process does not wait for ever
  const signature = crypto.createHash('sha1').update(JSON.stringify(await listTools())).digest('hex');
  if (proc && proc.signature !== signature) stopAssistant(); // the tools changed: reconnect to see them
  const message = text + await context(text) + SAY_REMINDER;

  for (let attempt = 0; ; attempt++) {
    if (!proc) proc = start(signature);
    const p = proc;
    try {
      const out = await send(p, message);
      session = p.sessionId || null;
      return out;
    } catch (e) {
      if (proc === p) stopAssistant();
      // Only a saved conversation that could not be resumed at all is retried, in a
      // new one: anything else may have run tools already, which must not run twice.
      if (attempt > 0 || !p.resumed || p.heard) throw e;
      session = null;
      recalled = new Set();
    }
  }
}

let queue = Promise.resolve();
export function chat(text) {
  post({ role: 'user', text });
  // A bare yes/no while one confirmation waits is the user's answer to it.
  const reply = confirm.asAnswer(text);
  if (reply) {
    queue = queue.then(async () => {
      try {
        const out = await confirm.answer(reply.id, reply.yes);
        post({ role: 'system', text: out.cancelled ? `Cancelled: ${out.text}.` : `Confirmed: ${out.text}.` });
      } catch (e) {
        post({ role: 'system', text: e.message, error: true });
      }
    });
    return queue;
  }
  queue = queue.then(async () => {
    publish('busy', true);
    try {
      const out = await turn(text);
      const { text: answer, say } = splitSay(out.result);
      post({ role: 'jarvis', text: answer || '(no answer)', say, error: out.isError });
    } catch (e) {
      post({ role: 'jarvis', text: e.message, error: true });
    } finally {
      publish('busy', false);
    }
  });
  return queue;
}

export function resetChat() {
  session = null;
  recalled = new Set();
  stopAssistant();
  clearChat();                                    // hidden at once; the lines go when the memory has read them
  memory.digest({ force: true }).catch(() => {});  // the conversation is over: keep what matters of it
  publish('chat-reset', null);
}

// One answer with the full tool set but outside the conversation: used by
// automations ("every morning, give me a briefing"). Returns { text, say }.
export async function ask(prompt) {
  const out = await runClaude({ prompt: prompt + SAY_REMINDER, cwd: workDir, args: [...baseArgs(), '--no-session-persistence'], timeout: 5 * 60000 });
  if (out.isError) throw new Error(out.result || 'Jarvis could not answer');
  return splitSay(out.result);
}

// What the memory thinks with: a small model, no tools, and nothing of the
// conversation or of Jarvis's own instructions.
export async function memoryModel(system, prompt) {
  const out = await runClaude({ prompt, cwd: workDir, args: ['--tools', '', '--no-session-persistence', '--system-prompt', system, ...aiArgs('memory')], timeout: 3 * 60000 });
  if (out.isError) throw new Error(out.result || 'the model did not answer');
  return out.result;
}

// Runtime AI for apps that declare "ai": true. No tools, one answer. Apps never see the memory.
export async function oneShot(prompt) {
  const out = await runClaude({ prompt, cwd: workDir, args: ['--tools', '', '--no-session-persistence', ...aiArgs('assistant')], timeout: 3 * 60000 });
  if (out.isError) throw new Error(out.result || 'AI request failed');
  return out.result;
}
