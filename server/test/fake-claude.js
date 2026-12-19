#!/usr/bin/env node
// Stands in for the Claude Code CLI during tests: it answers every prompt with
// "echo: <prompt>", streaming the answer in two parts when asked to. Asked
// "what do you remember?" it reads back the memory it was given, and as the
// memory's model it keeps whatever the user said after "remember that".
const args = process.argv.slice(2);
const system = args[args.indexOf('--system-prompt') + 1] || '';
function asMemory(prompt) {
  if (!system.includes('List what the USER said')) return '[]';
  const facts = [...prompt.matchAll(/\[(\d+)\] user: .*?remember that (.+)/gi)].map((m) => ({ text: m[2].trim(), topic: 'other', about: 'test', keywords: '', importance: 3, until: null, quote: m[2].trim(), m: Number(m[1]) }));
  return JSON.stringify({ facts, summary: facts.length ? 'The user asked to remember something.' : '' });
}
if (args.includes('--version')) { console.log('0.0.0 (fake Claude Code)'); process.exit(0); }
// Like the real one, it says at once who is signed in (without this, OhJarvis waits for its time limit at start-up).
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'someone@example.test', authMethod: 'test' })); process.exit(0); }
// Forgets what it kept about a deleted app's folder: nothing, here.
if (args[0] === 'purge') process.exit(0);
const out = (o) => process.stdout.write(JSON.stringify({ session_id: 'fake-session', ...o }) + '\n');
const answer = (message) => {
  // What the real one answers when nobody is signed in.
  if (message.startsWith('are you signed out?')) return out({ type: 'result', result: 'Not logged in · Please run /login', is_error: true });
  // Like the real one, it ends with a line to say when the message asks for it, and sometimes forgets.
  const [text, asked] = message.split('\n\n(Not from the user: end your answer');
  const line = asked && !text.includes('forget the line') ? '\n<say>In short.</say>' : '';
  const reply = /what do you remember\?/i.test(text) ? `I remember: ${system.split('What you remember')[1] || 'nothing'}` : `echo: ${text}`;
  const whole = reply + line;
  if (args.includes('--include-partial-messages')) {
    out({ type: 'stream_event', event: { type: 'message_start' } });
    const half = Math.ceil(reply.length / 2);
    for (const part of [whole.slice(0, half), whole.slice(half, -4), whole.slice(-4)]) out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: part } } });
  }
  out({ type: 'result', result: whole, is_error: false });
};
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  if (!args.includes('--input-format')) return;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    if (line.trim()) answer(JSON.parse(line).message.content);
  }
});
process.stdin.on('end', () => {
  if (args.includes('--input-format')) return;
  if (system.startsWith('You keep the long-term memory')) return out({ type: 'result', result: asMemory(buffer), is_error: false });
  answer(buffer.trim().replace(/^([\s\S]{60})[\s\S]*?(?=\n\n\(Not from the user|$)/, '$1'));
});
