// The simulated home has no outside system; its check is that the simulation runs.
export default async function check(jarvis) {
  const last = jarvis.db.prepare('SELECT ts FROM temperature ORDER BY rowid DESC LIMIT 1').get();
  if (!last || Date.now() - new Date(last.ts).getTime() > 120000) throw new Error('The simulation has not produced a temperature for two minutes.');
  return 'simulation running';
}
