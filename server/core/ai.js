// Which Claude model, and how much thinking effort, each of the three AI roles
// uses: "assistant" is Jarvis, the voice you talk to; "builder" is the agent
// that writes and repairs apps; "memory" keeps what Jarvis remembers. Chosen on
// the System page, kept in the store.
import { config } from './config.js';
import { getValue, setValue } from './store.js';

export const MODELS = ['', 'haiku', 'sonnet', 'opus', 'fable'];        // '' = Claude Code's own default
export const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];
const defaults = () => ({
  assistant: { model: config.assistantModel, effort: '' },   // fast, for talking
  builder: { model: config.builderModel, effort: '' },
  memory: { model: config.memoryModel, effort: '' },         // small and cheap
});

export function aiSettings() {
  const saved = getValue('ai', {});
  const base = defaults();
  return { assistant: { ...base.assistant, ...saved.assistant }, builder: { ...base.builder, ...saved.builder }, memory: { ...base.memory, ...saved.memory } };
}

export function setAi(role, { model = '', effort = '' }) {
  if (!Object.hasOwn(defaults(), role)) throw new Error('role is "assistant", "builder" or "memory"');
  model = String(model).trim();
  effort = String(effort).trim();
  // An alias from the list, or a model's full name.
  if (!/^[A-Za-z0-9._\-\[\]]{0,80}$/.test(model)) throw new Error('That is not a model name');
  if (!EFFORTS.includes(effort)) throw new Error(`effort is one of: ${EFFORTS.filter(Boolean).join(', ')}`);
  setValue('ai', { ...getValue('ai', {}), [role]: { model, effort } });
}

// The Claude Code arguments for a role.
export function aiArgs(role) {
  const { model, effort } = aiSettings()[role];
  return [...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
}
