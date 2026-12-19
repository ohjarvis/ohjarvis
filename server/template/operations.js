// What the user can ask this module to do. See CLAUDE.md.
export default {
  ping: {
    description: 'Check that this module is alive. It has not been built yet and can do nothing else.',
    params: {},
    async run(jarvis) {
      return { pong: true };
    },
  },
};
