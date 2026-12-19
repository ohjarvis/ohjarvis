export const settings = { rooms: ['kitchen', 'office'], cold_alert: 16 };

export default {
  'starts with every light off': async (t) => {
    const status = await t.call('get_status');
    t.equal(status.lights.map((l) => l.on), [false, false]);
  },
  'switches one light on and dims it': async (t) => {
    const lights = await t.call('set_light', { room: 'kitchen', on: true, brightness: 30 });
    t.equal(lights.find((l) => l.room === 'kitchen'), { room: 'kitchen', on: true, brightness: 30 });
    t.assert(!lights.find((l) => l.room === 'office').on, 'the office stays off');
  },
  'switches all lights': async (t) => {
    const lights = await t.call('set_light', { room: 'all', on: true });
    t.assert(lights.every((l) => l.on), 'all lights are on');
  },
  'refuses an unknown room and a bad brightness': async (t) => {
    await t.fails(() => t.call('set_light', { room: 'garage', on: true }));
    await t.fails(() => t.call('set_light', { room: 'kitchen', on: true, brightness: 150 }));
  },
  'announces light changes and offers controls': async (t) => {
    await t.call('set_light', { room: 'kitchen', on: true, brightness: 60 });
    t.equal(t.sent.filter((s) => s.kind === 'event').map((s) => s.event), ['light_changed']);
    const controls = (await t.dashboard()).filter((w) => w.type === 'controls').flatMap((w) => w.items);
    t.assert(controls.some((c) => c.type === 'toggle' && c.label === 'kitchen' && c.on), 'a toggle per light');
    t.assert(controls.some((c) => c.type === 'slider' && c.action.operation === 'set_temperature'), 'a thermostat slider');
  },
  'keeps the thermostat within limits': async (t) => {
    await t.call('set_temperature', { celsius: 22 });
    t.equal((await t.call('get_status')).target_temperature, 22);
    await t.fails(() => t.call('set_temperature', { celsius: 45 }));
  },
  'warns once when it gets cold': async (t) => {
    t.jarvis.state.set('target', 10);
    t.jarvis.state.set('current', 12);
    await t.task('simulate_temperature');
    await t.task('simulate_temperature');
    t.equal(t.sent.filter((s) => s.kind === 'notify').length, 1, 'one cold warning');
  },
};
