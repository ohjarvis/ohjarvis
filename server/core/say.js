// What Jarvis says aloud. An answer is written for the screen; read out whole
// it is long. So the model ends each answer with one sentence for the ear,
// <say>like this</say>. The tag is cut out of what is shown, and the sentence
// travels beside the text, in a field of its own ("say").

// For the assistant's instructions.
export const SAY_RULE = `The user may be listening instead of reading. End every final answer (not a turn that calls tools) with one line <say>one short sentence</say>: the heart of the answer as you would say it aloud to someone who is not looking at the screen. Only that line is spoken and it is never shown, so the written answer must be complete without it. Use the language of the answer and plain words, under 20 words, with no list, link, markdown or technical name. If your answer asks the user something, the line asks it.`;
// The same again beside each message: with the rule alone, a line is forgotten now and then.
export const SAY_REMINDER = '\n\n(Not from the user: end your answer with its <say> line.)';

const LIMIT = 300;   // longer than this is the answer read out after all

// An answer as { text, say }. live: it is still being written, so the first
// letters of a tag are held back as well.
export function splitSay(answer, live = false) {
  let say = '';
  let text = String(answer || '').replace(/[ \t]*<say>([\s\S]*?)(?:<\/say>|$)/gi, (_, line) => { say = line.replace(/\s+/g, ' ').trim() || say; return ''; });
  if (live) text = text.replace(/<(s(ay?)?)?$/i, '');
  text = text.trim();
  if (live) return { text };
  if (!text) text = say;
  if (!say || say.length > LIMIT) say = firstSentence(text);
  return { text, say };
}

// For an answer that came without its line: silence would look like a fault.
function firstSentence(text) {
  const plain = text.replace(/[*_`#]+/g, '').trim();
  return (plain.match(/^.*?[.!?…](?=\s|$)/) || plain.match(/^.*/))[0].slice(0, LIMIT);
}
