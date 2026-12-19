// The review of an app that came from outside (imported or installed from a
// gallery): Claude Code reads the code, read-only, and says in plain words what
// the app does and whether anything in it looks harmful. The user then decides.
import { runClaude, prepareFolder } from './claude.js';
import { aiArgs } from './ai.js';
import { record } from './util.js';
import { moduleDir, moduleExists, liveOf, slot, saveState, announce } from './registry.js';
import { reviewPrompt } from './prompts.js';

export async function review(id) {
  if (!(await moduleExists(id))) throw new Error(`there is no app "${id}"`);
  const l = liveOf(id);
  if (l.building) throw new Error(`"${id}" is busy: ${l.building}`);
  l.building = 'Reviewing';
  await announce();
  try {
    await prepareFolder(moduleDir(id));   // its own CLAUDE.md or Claude settings would speak for the sender
    const out = await runClaude({
      cwd: moduleDir(id),
      args: ['--allowedTools', 'Read', 'Glob', 'Grep', 'Bash(ls:*)', 'Bash(grep:*)', '--no-session-persistence', ...aiArgs('builder')],
      prompt: reviewPrompt,
    });
    if (out.isError) throw new Error(out.result || 'the review failed');
    slot(id).review = { ts: Date.now(), text: out.result };
    await saveState();
    record('system', id, `reviewed: ${out.result.split('\n')[0]}`);
    return out.result;
  } finally {
    l.building = null;
    await announce();
  }
}
