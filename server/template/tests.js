// Checks that run before every deploy. See CLAUDE.md.
export default {
  'answers a ping': async (t) => {
    t.equal(await t.call('ping'), { pong: true });
  },
};
