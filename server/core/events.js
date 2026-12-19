// Events: an app announces that something happened ("door opened", "price
// dropped"). Automations can be triggered by it, and other apps that list
// the source under "modules" and name the event in their events.js receive it.
import { listIds, liveOf, readMeta, callModule, mayReach } from './registry.js';
import { record, rateLimit } from './util.js';
import { onEvent } from './automations.js';

const allowedNow = rateLimit(120, 60000);   // per app

export async function emit(source, event, data = {}) {
  if (!/^[a-z][a-z0-9_]{0,60}$/.test(String(event))) throw new Error('event names are snake_case, like "door_opened"');
  if (!allowedNow(source)) throw new Error('too many events in one minute');
  const shown = JSON.stringify(data);
  record('event', source, `${event}${shown && shown !== '{}' ? ' ' + shown.slice(0, 200) : ''}`);
  onEvent(source, event, data);
  for (const id of await listIds()) {
    const l = liveOf(id);
    if (id === source || l.status !== 'running') continue;
    if (!(l.manifest?.events || []).some((k) => k === `${source}/${event}` || k === `${source}/*` || k === '*')) continue;
    const meta = await readMeta(id).catch(() => null);
    if (!meta || !mayReach(id, meta, source)) continue;
    callModule(id, '/event', { method: 'POST', body: { module: source, event, data }, timeout: 30000 }).catch(() => {});
  }
}
