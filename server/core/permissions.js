// What an app may do beyond its own folder. An app declares these in
// module.json; nothing is granted until the user allows it, and an app with
// something still to allow does not start.
//
//   "permissions": ["discovery", "webhooks", "packages"]
//   "ai": true                      runtime AI
//   "connectors": ["name"]          MCP connectors set up in OhJarvis
//   "modules": ["id"] or ["*"]      other modules it may call and listen to
const LABELS = {
  discovery: 'Look for devices on your home network',
  webhooks: 'Receive calls from outside services (webhooks)',
  packages: 'Use third-party code packages, downloaded from npm',
  ai: 'Use AI while it runs (this uses your Claude plan)',
};

const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);

export function required(meta = {}) {
  const out = list(meta.permissions).filter((p) => p !== 'ai' && Object.hasOwn(LABELS, p));
  if (meta.ai) out.push('ai');
  for (const c of list(meta.connectors)) out.push(`connector:${c}`);
  for (const m of list(meta.modules)) out.push(`module:${m}`);
  return [...new Set(out)];
}

export function describe(key) {
  const [kind, name] = key.split(':');
  if (kind === 'connector') return `Use your "${name}" connector`;
  if (kind === 'module') return name === '*' ? 'Call and listen to all your other apps' : `Call and listen to your "${name}" app`;
  return Object.hasOwn(LABELS, key) ? LABELS[key] : key;
}
