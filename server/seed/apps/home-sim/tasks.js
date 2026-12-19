import { current, target } from './lib/home.js';

export default {
  // The simulated room drifts toward the target, one step every 15 seconds.
  simulate_temperature: {
    every: 15,
    immediate: true,
    async run(jarvis) {
      const now = current(jarvis);
      const next = Math.round((now + (target(jarvis) - now) * 0.15 + (Math.random() - 0.5) * 0.1) * 100) / 100;
      jarvis.state.set('current', next);
      jarvis.db.prepare('INSERT INTO temperature (ts, value) VALUES (?, ?)').run(new Date().toISOString(), next);
      jarvis.db.exec('DELETE FROM temperature WHERE rowid <= (SELECT MAX(rowid) FROM temperature) - 500');

      // Warn once when it gets cold, and once when it is fine again.
      const cold = next < jarvis.settings.cold_alert;
      if (cold !== jarvis.state.get('cold', false)) {
        jarvis.state.set('cold', cold);
        jarvis.emit(cold ? 'got_cold' : 'warm_again', { celsius: next });
        if (cold) jarvis.notify(`It is getting cold at home: ${next.toFixed(1)} °C.`, { level: 'alert' });
        else jarvis.notify(`The temperature is back to normal: ${next.toFixed(1)} °C.`);
      }
    },
  },
};
