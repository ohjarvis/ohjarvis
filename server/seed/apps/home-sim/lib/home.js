// The simulated home: lights live in the database, the thermostat in state.
export function lights(jarvis) {
  const insert = jarvis.db.prepare('INSERT OR IGNORE INTO lights (room) VALUES (?)');
  for (const room of jarvis.settings.rooms) insert.run(room);
  const marks = jarvis.settings.rooms.map(() => '?').join(',');
  return jarvis.db.prepare(`SELECT room, is_on, brightness FROM lights WHERE room IN (${marks}) ORDER BY room`).all(...jarvis.settings.rooms);
}
export const current = (jarvis) => jarvis.state.get('current', 19.5);
export const target = (jarvis) => jarvis.state.get('target', 21);

export function house(jarvis) {
  return {
    lights: lights(jarvis).map((l) => ({ room: l.room, on: !!l.is_on, brightness: l.brightness })),
    temperature: current(jarvis),
    target_temperature: target(jarvis),
  };
}
