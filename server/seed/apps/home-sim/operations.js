import { house, lights, current } from './lib/home.js';

export default {
  get_status: {
    description: 'Report the current state of the home: every light (on/off, brightness) and the current and target temperature.',
    params: {},
    async run(jarvis) {
      return house(jarvis);
    },
  },

  set_light: {
    description: 'Switch a light on or off, optionally setting its brightness. Use room "all" for every light in the house.',
    params: {
      room: { type: 'string', description: 'Room name, or "all"', required: true },
      on: { type: 'boolean', description: 'true to switch on, false to switch off', required: true },
      brightness: { type: 'integer', description: 'Brightness in percent, 1 to 100' },
    },
    async run(jarvis, { room, on, brightness }) {
      const rooms = lights(jarvis).map((l) => l.room);
      const wanted = room.toLowerCase().trim();
      const targets = wanted === 'all' ? rooms : rooms.filter((r) => r === wanted);
      if (!targets.length) throw new Error(`There is no room "${room}". Rooms: ${rooms.join(', ')}.`);
      if (brightness !== undefined && (brightness < 1 || brightness > 100)) throw new Error('Brightness must be between 1 and 100.');
      const update = jarvis.db.prepare('UPDATE lights SET is_on = ?, brightness = COALESCE(?, brightness) WHERE room = ?');
      for (const r of targets) {
        update.run(on ? 1 : 0, brightness ?? null, r);
        jarvis.emit('light_changed', { room: r, on, brightness: lights(jarvis).find((l) => l.room === r).brightness });
      }
      jarvis.log(`lights ${on ? 'on' : 'off'}: ${targets.join(', ')}`);
      return house(jarvis).lights;
    },
  },

  set_temperature: {
    description: 'Set the thermostat target temperature in degrees Celsius.',
    params: { celsius: { type: 'number', description: 'Target temperature, 10 to 30', required: true } },
    async run(jarvis, { celsius }) {
      if (celsius < 10 || celsius > 30) throw new Error('The target must be between 10 and 30 °C.');
      jarvis.state.set('target', celsius);
      jarvis.log(`thermostat target set to ${celsius} °C`);
      return { target_temperature: celsius, temperature: current(jarvis) };
    },
  },
};
