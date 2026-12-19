// What is shown of an answer, and what is said aloud.
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitSay } from '../core/say.js';

test('the line to say is cut out of the answer', () => {
  assert.deepEqual(splitSay('It is 21.5 degrees in the living room, 19 upstairs.\n<say>About 21 degrees\n downstairs.</say>'),
    { text: 'It is 21.5 degrees in the living room, 19 upstairs.', say: 'About 21 degrees downstairs.' });
  assert.deepEqual(splitSay('One.<say>First.</say>\nTwo.<say>Last.</say>'), { text: 'One.\nTwo.', say: 'Last.' });
  assert.deepEqual(splitSay('Done.\n<say>All done.'), { text: 'Done.', say: 'All done.' });
  assert.deepEqual(splitSay('<say>Hello.</say>'), { text: 'Hello.', say: 'Hello.' });
});

test('without a usable line, the first sentence is said', () => {
  assert.equal(splitSay('It is **21.5** degrees. The rest is for reading.').say, 'It is 21.5 degrees.');
  assert.equal(splitSay('No full stop\nand a second line').say, 'No full stop');
  assert.equal(splitSay(`Short. Long.<say>${'word '.repeat(100)}</say>`).say, 'Short.');
  assert.deepEqual(splitSay(''), { text: '', say: '' });
});

test('while an answer is being written, nothing of the line shows', () => {
  const whole = 'It is 5 < 6.\n<say>Five is less.</say>';
  for (let n = 1; n <= whole.length; n++) {
    const { text } = splitSay(whole.slice(0, n), true);
    assert.ok('It is 5 < 6.'.startsWith(text), `after ${n} characters: ${text}`);
  }
});
