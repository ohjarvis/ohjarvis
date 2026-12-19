// The choices of the System page that concern the whole installation: its time
// zone, the names it answers to, who may open it directly, and a second
// gallery. Kept in the store and applied at once: nothing to edit, no restart.
import { config } from './config.js';
import { getValue, setValue } from './store.js';

const saved = () => getValue('settings', {});
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

// ---- time zone -----------------------------------------------------------------
// A container knows no time zone of its own and says UTC. `known` is false
// then, and the first dashboard that opens hands over the browser's.
const given = !!process.env.TZ || !['UTC', 'Etc/UTC', 'Etc/Unknown', 'GMT'].includes(zone());
if (saved().timeZone) process.env.TZ = saved().timeZone;

function checkZone(value) {
  const name = String(value).trim();
  try { new Intl.DateTimeFormat('en', { timeZone: name }); } catch { throw new Error('That is not a time zone'); }
  if (!/^[A-Za-z][\w+\-/]*$/.test(name)) throw new Error('That is not a time zone');
  return name;
}

// ---- names -----------------------------------------------------------------------
// "https://Jarvis.example.net:443/x, other.example.net" → ["jarvis.example.net", "other.example.net"]
function checkNames(value) {
  const names = String(value).split(/[\s,]+/).filter(Boolean)
    .map((n) => n.toLowerCase().replace(/^https?:\/\//, '').replace(/[/:].*$/, ''));
  const bad = names.find((n) => n.length > 253 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(n));
  if (bad !== undefined) throw new Error(`"${bad}" is not a name such as jarvis.example.net`);
  return [...new Set(names)].slice(0, 20);
}

function checkGallery(value) {
  const text = String(value).trim();
  if (!text) return '';
  let url;
  try { url = new URL(text); } catch { throw new Error('The gallery needs a full address, such as https://example.net/gallery/index.json'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('The gallery address begins with https:// or http://');
  return url.href;
}

const isLocal = (address) => /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(String(address || ''));

// ---- what the rest of the core asks --------------------------------------------------
export const hostNames = () => [...config.hosts, ...(saved().hosts || [])];
export const galleryUrl = () => saved().galleryUrl ?? config.galleryUrl;
// "Only through the web server on this machine": anyone else is turned away.
export const turnedAway = (address) => !!saved().localOnly && !isLocal(address);

export const settingsView = () => ({
  timeZone: saved().timeZone || zone(),   // by the name it was chosen by: some have two
  timeZoneKnown: given || !!saved().timeZone,
  hosts: saved().hosts || [],
  localOnly: !!saved().localOnly,
  galleryUrl: galleryUrl(),
});

// Saves what is given and leaves the rest. `from`: the address the request came
// from. Returns whether the time zone changed (apps take it when they start).
export function saveSettings(input, from) {
  const next = { ...saved() };
  if (input.timeZone !== undefined) next.timeZone = checkZone(input.timeZone);
  if (input.hosts !== undefined) next.hosts = checkNames(input.hosts);
  if (input.galleryUrl !== undefined) next.galleryUrl = checkGallery(input.galleryUrl);
  if (input.localOnly !== undefined) {
    // Asked from elsewhere, it would lock out whoever asks.
    if (input.localOnly && !isLocal(from)) throw new Error("Open Oh'Jarvis through the web server on this machine first, and turn this on there. From here it would lock you out.");
    next.localOnly = !!input.localOnly;
  }
  const before = zone();
  setValue('settings', next);
  if (next.timeZone) process.env.TZ = next.timeZone;
  return zone() !== before;
}
