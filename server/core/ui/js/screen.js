// An app's own screen: its screen/ folder shown in a sandboxed frame, and the
// bridge through which that page may run its own app's operations and read
// its dashboard. The frame has no origin of its own, so it cannot reach the
// OhJarvis API any other way.
import { el, api, post, toast, at } from './dom.js';

// Draws the frame into root, or, if it is already there for this version of
// the app, only tells it that something may have changed. A new version
// reloads it: its files changed.
export function screen(d, root) {
  const old = root.querySelector('iframe.frame');
  const key = `${d.id}@${d.version}`;
  if (old && old.dataset.key === key) { old.contentWindow?.postMessage({ ohjarvis: true, kind: 'changed' }, '*'); return; }
  const frame = el('iframe', 'frame');
  frame.dataset.key = key;
  frame.dataset.id = d.id;
  frame.title = `${d.name}: its own screen`;
  frame.setAttribute('sandbox', 'allow-scripts allow-forms');
  frame.src = at(`/m/${d.id}/`);
  if (old) old.replaceWith(frame); else root.append(frame);
}
// Whether root already shows the screen of this version of the app.
export const showing = (d, root) => root.querySelector('iframe.frame')?.dataset.key === `${d.id}@${d.version}`;

addEventListener('message', async (e) => {
  const frame = document.querySelector('iframe.frame');
  const m = e.data;
  if (!frame || e.source !== frame.contentWindow || !m?.ohjarvis || !m.id) return;
  const id = frame.dataset.id;
  const reply = (extra) => frame.contentWindow?.postMessage({ ohjarvis: true, id: m.id, ...extra }, '*');
  try {
    if (m.kind === 'call') {
      const out = await post(`/api/modules/${id}/op/${String(m.operation).replace(/[^a-z0-9_]/g, '')}`, m.params || {});
      if (out.waiting) { toast('Waiting for your confirmation'); return reply({ result: { waiting: true } }); }
      return out.ok ? reply({ result: out.result }) : reply({ error: out.error });
    }
    if (m.kind === 'dashboard') return reply({ result: (await api('GET', `/api/modules/${id}`)).widgets });
    reply({ error: 'unknown request' });
  } catch (err) { reply({ error: err.message }); }
});
