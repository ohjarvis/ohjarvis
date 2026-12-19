// The builder: Claude Code writes or changes an app's files, then the core
// tests and deploys it. The builder works like an engineer would: it is told
// what is really on the home network and what the rest of OhJarvis offers,
// may probe devices and read documentation, asks the user only when something
// essential cannot be found out, and its result is tested, deployed and
// checked live. A failure goes back to Claude Code to fix; if it still fails,
// the previous version is restored. Every build records what changed.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { runClaude, prepareFolder } from './claude.js';
import { aiArgs } from './ai.js';
import { sh, publish, record, exists, stamp, readJson, writeJson } from './util.js';
import { moduleDir, moduleExists, liveOf, readMeta, announce, view, viewAll, slot, getState, saveState, versionOf, metaProblem } from './registry.js';
import * as lifecycle from './lifecycle.js';
import { runner } from './runner.js';
import { push } from './push.js';
import { discover } from './discovery.js';
import { connectorsView } from './connectors.js';
import { runCheck } from './health.js';
import { logBuild, copyCode, saveChanges } from './builds.js';
import { buildPrompt, answerPrompt, fixPrompt, checkPrompt } from './prompts.js';
import * as contract from './contract.js';

const TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Bash(node --check:*)', 'Bash(ls:*)', 'Bash(grep:*)', 'Bash(curl:*)'];
const FIX_ROUNDS = 2;
const TIME_LIMIT = 40 * 60000;   // for each Claude Code run of a build
const SCRIPTS = ['operations.js', 'dashboard.js', 'tasks.js', 'events.js', 'webhooks.js', 'health.js', 'tests.js'];
const tmpDir = path.join(config.dataDir, 'tmp');

// What the builder is told about this home before it writes anything.
async function surroundings(id) {
  const [devices, connectors, apps] = await Promise.all([
    discover().catch(() => []),
    connectorsView().catch(() => []),
    viewAll().catch(() => []),
  ]);
  const lines = ['## This home, right now', ''];
  lines.push(devices.length
    ? 'Devices found on the home network (you may probe them with curl to learn their API):'
    : 'No device answered a scan of the home network.');
  for (const d of devices.slice(0, 60)) lines.push(`- ${d.name}${d.maker || d.model ? ` (${[d.maker, d.model].filter(Boolean).join(' ')})` : ''} at ${d.address}${d.port ? ':' + d.port : ''}${d.service ? ' ' + d.service : ''}${d.url ? ' ' + d.url : ''}`);
  lines.push('', connectors.length ? 'MCP connectors set up in OhJarvis (usable through jarvis.connector):' : 'No MCP connector is set up.');
  for (const c of connectors) lines.push(`- ${c.name}`);
  const others = apps.filter((m) => m.id !== id);
  lines.push('', others.length ? 'Other modules of this OhJarvis (usable through jarvis.call, and their events through events.js):' : 'There is no other module yet.');
  for (const m of others) lines.push(`- ${m.id}: ${m.description}${m.operations.length ? ` Operations: ${m.operations.map((o) => o.name).join(', ')}.` : ''}`);
  return lines.join('\n');
}

// ---- test and deploy ---------------------------------------------------------------
// The files first (cheap, clear messages), then the app rules, then the app's
// own tests on an empty database, then a real start under the sandbox. Every
// app passes the same gate, so what reaches the user follows the same rules.
async function deploy(id, phase) {
  const dir = moduleDir(id);
  for (const file of SCRIPTS) {
    const full = path.join(dir, file);
    if (!(await exists(full))) continue;
    await sh(process.execPath, ['--check', full]).catch((e) => { throw new Error(`${file} has a syntax error:\n${e.stderr || e.message}`); });
  }
  const meta = await readJson(path.join(dir, 'module.json'), null);
  if (!meta) throw new Error('module.json is missing or is not valid JSON');
  const problem = metaProblem(meta);
  if (problem) throw new Error(`module.json: ${problem}`);

  await phase('Checking the app rules');
  contract.forget(dir);
  const broken = await contract.check(dir, id);
  if (broken.length) throw new Error(`The app does not follow the app rules (CLAUDE.md):\n` + broken.map((p) => `- ${p}`).join('\n'));

  await phase('Testing');
  const results = await runner.test(dir);
  const tests = results.filter((t) => !t.rules);
  const failed = tests.filter((t) => !t.ok);
  const rules = results.find((t) => t.rules && !t.ok);
  if (failed.length || rules) {
    throw new Error([
      failed.length ? `${failed.length} of ${tests.length} tests fail:\n` + failed.map((t) => `- ${t.name}: ${t.error}`).join('\n') : '',
      rules ? `The app does not follow the app rules (CLAUDE.md):\n${rules.error}` : '',
    ].filter(Boolean).join('\n\n'));
  }

  await phase('Deploying');
  await runner.stop(id);
  try {
    await lifecycle.start(id);
  } catch (e) {
    if (e instanceof lifecycle.NeedsApproval) return { tests: tests.length, waiting: true };
    throw e;
  }
  if (liveOf(id).error) throw new Error(liveOf(id).error);
  return { tests: tests.length, waiting: false };
}

const claudeArgs = () => ['--permission-mode', 'acceptEdits', '--allowedTools', ...TOOLS, ...aiArgs('builder')];

// One build, from the first prompt (or from the user's answer to the builder's
// questions) to a deployed app.
async function run(id, kind, request, answer = null) {
  const l = liveOf(id);
  const phase = async (text) => { l.building = text; await announce(); publish('build', { id, text }); };
  const args = claudeArgs();
  const onTool = ({ name, input }) => {
    const what = input?.file_path ? `${name} ${path.basename(input.file_path)}`
      : name === 'Bash' ? `Probing ${String(input?.command || '').slice(0, 60)}`
      : name === 'WebFetch' ? `Reading ${String(input?.url || '').replace(/^https?:\/\//, '').slice(0, 60)}`
      : name === 'WebSearch' ? `Searching: ${String(input?.query || '').slice(0, 60)}` : '';
    if (what) publish('build', { id, text: what, detail: true });
  };
  const claude = (prompt, session) => runClaude({ prompt, cwd: moduleDir(id), args: session ? [...args, '--resume', session] : args, onTool, timeout: TIME_LIMIT });
  const work = path.join(tmpDir, `build-${id}-${stamp()}`);
  const before = path.join(work, 'pre');
  const wasRunning = slot(id).desired === 'running';
  const name = (await readMeta(id).catch(() => ({}))).name || id;
  let backup = null;
  try {
    // Kept in the state so that a restart in the middle can put things back (see recoverBuilds).
    slot(id).build = { kind, request, work, wasRunning, backup: null };
    await saveState();
    // The contract always comes from this OhJarvis, so an older app is rebuilt against the current format.
    await prepareFolder(moduleDir(id));
    if (kind === 'modify') {
      await phase('Saving a snapshot');
      backup = slot(id).build.backup = await lifecycle.snapshot(id, 'before-change', { auto: true });
      await saveState();
    }
    await copyCode(id, before);
    let out;
    if (answer) {
      await phase('Building with your answer');
      out = await claude(answerPrompt(answer.text), answer.session);
    } else {
      await phase('Looking around your home');
      const around = await surroundings(id);
      await phase(kind === 'create' ? 'Designing and writing' : 'Changing the app');
      out = await claude(buildPrompt(kind, request, around));
    }
    if (out.isError) throw new Error(out.result || 'Claude Code reported an error');

    // The builder may stop once to ask. The build waits for the answer.
    const asked = !answer && out.result.match(/^\s*QUESTIONS:\s*([\s\S]+)/m);
    if (asked) {
      const questions = asked[1].trim();
      slot(id).asking = { kind, request, session: out.sessionId, questions };
      delete slot(id).build;
      await saveState();
      await fs.rm(work, { recursive: true, force: true });
      record('build', id, 'waiting for an answer');
      publish('chat', { role: 'system', text: `Before I ${kind === 'create' ? 'build' : 'change'} "${name}", I need to know:\n${questions}` });
      push("Oh'Jarvis", `The builder has a question about "${name}".`);
      return;
    }
    const summary = out.result;

    let result;
    let fixes = 0;
    let check = null;
    let checkTried = false;
    for (let round = 0; ; round++) {
      let problem;
      try {
        result = await deploy(id, phase);
        check = result.waiting ? null : await runCheck(id);
        if (!check || check.ok || checkTried) break;
        checkTried = true;
        await phase('Checking against the real thing');
        problem = checkPrompt(check.text);
      } catch (e) {
        if (round >= FIX_ROUNDS) throw e;
        record('build', id, `fixing: ${e.message.split('\n')[0]}`, false);
        problem = fixPrompt(e.message);
      }
      fixes++;
      await phase('Fixing a problem');
      out = await claude(problem, out.sessionId);
      if (out.isError) throw new Error(out.result || 'Claude Code reported an error');
    }

    // A new app is version 1; every change that works adds one.
    const version = (kind === 'create' ? 0 : versionOf(await readJson(path.join(before, 'module.json'), null))) + 1;
    const metaFile = path.join(moduleDir(id), 'module.json');
    await writeJson(metaFile, { ...(await readJson(metaFile)), version });

    const diff = `${stamp()}.diff`;
    const files = await saveChanges(id, before, diff);
    const snapshot = await lifecycle.snapshot(id, `v${version}`, { auto: true });
    await logBuild(id, { kind, request, ok: true, summary, version, files, diff, tests: result.tests, fixes, snapshot, check });

    const v = await view(id);
    const done = `"${v.name}" is ${kind === 'create' ? (result.waiting ? 'built' : 'online') : 'updated'}.`;
    let text = `${done} ${summary}`;
    let say = done;   // the summary is for reading
    if (v.setup.length) say += ' It still needs some settings.';
    if (check && !check.ok) say += ' Its live check does not pass yet.';
    if (result.waiting) say += ' It starts once you allow what it asks for.';
    if (v.setup.length) text += ` Before it works it needs: ${v.setup.map((s) => s.name).join(', ')}. Open the app and fill them in under Settings.`;
    if (check) text += check.ok ? ` Live check passed${check.text ? ': ' + check.text : ''}.` : ` Its live check does not pass yet: ${check.text}`;
    if (result.waiting) {
      text += ' It starts once you allow what it asks for.';
      if (!v.foreign) await lifecycle.askApproval(id, { offer: true });   // an app from outside is reviewed first
    }
    record('build', id, `app ${kind === 'create' ? 'built' : 'updated'}${result.tests ? `, ${result.tests} tests pass` : ''}${result.waiting ? ', waiting for permission' : ''}`);
    publish('chat', { role: 'system', text, say });
    push("Oh'Jarvis", `"${v.name}" is ${kind === 'create' ? 'built' : 'updated'}.`);
  } catch (e) {
    const reason = e.message.split('\n    at ')[0];
    const note = await rollBack(id, { backup, wasRunning });
    await logBuild(id, { kind, request, ok: false, error: reason }); // after the restore, so the history keeps it
    record('build', id, 'build failed', false);
    publish('chat', { role: 'system', text: `Building "${name}" failed: ${reason}.${note}`, error: true });
    push("Oh'Jarvis", `Building "${name}" failed.`, true);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
    if (slot(id).build) { delete slot(id).build; await saveState().catch(() => {}); }
    contract.forget(moduleDir(id));
    l.building = null;
    await announce().catch(() => {});
  }
}

// Puts the app back as it was before a failed build. Returns a note for the user.
async function rollBack(id, { backup, wasRunning }) {
  if (!backup || !(await moduleExists(id))) return '';
  try {
    await lifecycle.restore(id, backup);
    if (wasRunning) await lifecycle.start(id).catch(() => {});
    else await lifecycle.stop(id);
    return ' I put back the version from before the change.';
  } catch (e) {
    return ` Putting back the version from before the change failed too (${e.message}); it is in its snapshots as ${backup}.`;
  }
}

function begin(id, label) {
  const l = liveOf(id);
  if (l.building) throw new Error(`"${id}" is busy: ${l.building}`);
  l.building = label;
}

// Builds run in the background; progress goes to the dashboard.
export async function build(id, kind, request) {
  if (!(await moduleExists(id))) throw new Error(`there is no app "${id}"`);
  begin(id, 'Starting');
  if (slot(id).asking) { delete slot(id).asking; await saveState(); } // a new request replaces an unanswered question
  record('build', id, kind === 'create' ? 'build started' : 'change started');
  run(id, kind, request).catch((e) => console.error(`build of ${id}:`, e));
}

// The user's answer to the builder's questions: the build goes on.
export async function answer(id, text) {
  const asking = slot(id).asking;
  if (!asking) throw new Error('the builder is not waiting for an answer about this app');
  begin(id, 'Starting');
  delete slot(id).asking;
  await saveState();
  record('build', id, 'answer received, building');
  run(id, asking.kind, asking.request, { text: String(text), session: asking.session }).catch((e) => console.error(`build of ${id}:`, e));
}

// At start-up: a build that a restart cut short is undone, and its leftovers removed.
export async function recoverBuilds() {
  await fs.rm(tmpDir, { recursive: true, force: true });   // nothing runs yet, so nothing here is in use
  for (const [id, s] of Object.entries(getState().modules)) {
    if (!s.build) continue;
    const cut = s.build;
    delete s.build;
    await saveState();
    const note = await rollBack(id, cut);
    await logBuild(id, { kind: cut.kind, request: cut.request, ok: false, error: "Oh'Jarvis was restarted during the build" });
    record('build', id, 'build interrupted by a restart', false);
    publish('chat', { role: 'system', text: `Building "${id}" was interrupted because Oh'Jarvis restarted.${note} Ask again to retry.`, error: true });
  }
}
