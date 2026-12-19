// Module settings, shared by the framework host and the core.
// A module declares its settings in module.json ("settings"); the values live
// in config/settings.json, and secret ones in config/secrets.env.
import fs from 'node:fs';
import path from 'node:path';

// The app format this OhJarvis speaks. (It lives here because the sandboxed
// framework host may read runtime/ and needs it too.)
export const FRAMEWORK = 3;

export const settingsFile = (dir) => path.join(dir, 'config', 'settings.json');
export const secretsFile = (dir) => path.join(dir, 'config', 'secrets.env');

export function parseEnv(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

export function coerce(spec, raw) {
  switch (spec.type) {
    case 'number': {
      const n = Number(raw);
      if (raw === '' || Number.isNaN(n)) throw new Error('must be a number');
      return n;
    }
    case 'boolean':
      return typeof raw === 'boolean' ? raw : ['true', 'on', 'yes', '1'].includes(String(raw).toLowerCase());
    case 'list':
      return Array.isArray(raw) ? raw : String(raw).split(',').map((s) => s.trim()).filter(Boolean);
    default:
      return String(raw);
  }
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
const readEnv = (file) => { try { return parseEnv(fs.readFileSync(file, 'utf8')); } catch { return {}; } };

// values: what module code reads. missing: required settings without a value.
// view: what the dashboard shows (secret values masked).
// stored: false leaves out the values saved for this home (tests run without them).
export function loadSettings(dir, meta, { stored = true } = {}) {
  const plain = stored ? readJson(settingsFile(dir)) : {};
  const secrets = stored ? readEnv(secretsFile(dir)) : {};
  const values = {};
  const missing = [];
  const view = [];
  for (const [name, spec] of Object.entries(meta.settings || {})) {
    if (!spec || typeof spec !== 'object') continue;
    const raw = spec.secret ? secrets[name] : plain[name];
    let value = raw === undefined || raw === '' ? spec.default : raw;
    try { if (value !== undefined) value = coerce(spec, value); } catch { value = undefined; }
    const set = value !== undefined;
    if (!set && spec.required) missing.push({ name, description: spec.description || '', secret: !!spec.secret });
    values[name] = value;
    view.push({
      name, description: spec.description || '', type: spec.type || 'string', secret: !!spec.secret, required: !!spec.required, set,
      value: spec.secret ? (set ? '••••••••' : '') : Array.isArray(value) ? value.join(', ') : value ?? '',
    });
  }
  return { values, missing, view };
}
