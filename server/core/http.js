// Small HTTP helpers shared by the dashboard API, the gateway and the static files.
import fsp from 'node:fs/promises';
import path from 'node:path';

export const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

// The request body as text, decoded once (a character split between two chunks stays whole).
export async function readText(req, limit = 1e6) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('request too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
export async function readJson(req, limit) {
  const text = await readText(req, limit);
  return text ? JSON.parse(text) : {};
}

export const bearer = (req) => (req.headers.authorization || '').replace(/^Bearer /, '');

export const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.woff2': 'font/woff2' };

// A file below `root`, named by a relative path from a URL. No hidden parts, no climbing out.
export async function serveFile(res, root, name, headers = {}) {
  const parts = name.split('/');
  const full = path.join(root, ...parts);
  if (parts.some((p) => p === '' || p.startsWith('.')) || !full.startsWith(root + path.sep)) return notFound(res);
  const stat = await fsp.lstat(full).catch(() => null);
  if (!stat?.isFile()) return notFound(res);   // a link or a device is never served
  // A font is the same for everyone and rarely changes: browsers keep it, and an app's own
  // screen (a frame without an origin) may load it too.
  const font = path.extname(full) === '.woff2';
  res.writeHead(200, { 'content-type': types[path.extname(full)] || 'application/octet-stream', 'cache-control': font ? 'public, max-age=604800' : 'no-cache', ...(font ? { 'access-control-allow-origin': '*' } : {}), ...headers });
  res.end(await fsp.readFile(full));
}
export function notFound(res) {
  res.writeHead(404);
  res.end('not found');
}
