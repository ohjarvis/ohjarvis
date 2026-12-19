import { lights, current, target } from './lib/home.js';

export default async function dashboard(jarvis) {
  const all = lights(jarvis);
  const on = all.filter((l) => l.is_on).length;
  const now = current(jarvis);
  const heating = target(jarvis) - now > 0.3;
  const history = jarvis.db.prepare('SELECT ts, value FROM temperature ORDER BY rowid DESC LIMIT 120').all().reverse();
  return [
    { type: 'stat', label: 'Lights on', value: `${on}/${all.length}`, status: on ? 'ok' : 'off' },
    { type: 'stat', label: 'Temperature', value: now.toFixed(1), unit: '°C', status: now < jarvis.settings.cold_alert ? 'error' : undefined },
    { type: 'stat', label: 'Target', value: target(jarvis), unit: '°C' },
    { type: 'stat', label: 'Heating', value: heating ? 'on' : 'idle', status: heating ? 'warn' : 'off' },
    { type: 'gauge', label: 'Room temperature', value: Number(now.toFixed(1)), min: 10, max: 30, unit: '°C', status: now < jarvis.settings.cold_alert ? 'error' : 'ok' },
    { type: 'controls', title: 'Thermostat', items: [
      { type: 'slider', label: 'Target', value: target(jarvis), min: 10, max: 30, step: 0.5, unit: '°C', action: { operation: 'set_temperature', field: 'celsius' } },
    ] },
    { type: 'controls', title: 'Lights', items: [
      ...all.flatMap((l) => [
        { type: 'toggle', label: l.room, on: !!l.is_on, action: { operation: 'set_light', params: { room: l.room }, field: 'on' } },
        ...(l.is_on ? [{ type: 'slider', label: `${l.room} brightness`, value: l.brightness, min: 1, max: 100, unit: '%', action: { operation: 'set_light', params: { room: l.room, on: true }, field: 'brightness' } }] : []),
      ]),
      { type: 'button', label: 'All on', action: { operation: 'set_light', params: { room: 'all', on: true } } },
      { type: 'button', label: 'All off', action: { operation: 'set_light', params: { room: 'all', on: false } } },
    ] },
    { type: 'chart', title: 'Temperature', unit: '°C', points: history.map((h) => ({ t: new Date(h.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }), v: h.value })) },
  ];
}
