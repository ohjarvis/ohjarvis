// The bridge a module's own screen uses to talk to its module. It is loaded
// by screen/index.html as <script src="jarvis.js"></script> and gives:
//
//   await jarvis.call('operation_name', { ...params })   run an operation of this module
//   await jarvis.dashboard()                              the module's current widgets
//   jarvis.onChange(fn)                                   called when the module's state may have changed
//
// The screen runs sandboxed inside the OhJarvis dashboard: it cannot reach
// OhJarvis or other modules, only this bridge.
(() => {
  const waiting = new Map();
  const listeners = [];
  let next = 1;
  const ask = (kind, payload) => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    parent.postMessage({ ohjarvis: true, id, kind, ...payload }, '*');
    setTimeout(() => { if (waiting.delete(id)) reject(new Error("no answer from Oh'Jarvis")); }, 130000);
  });
  addEventListener('message', (e) => {
    const m = e.data;
    if (!m || !m.ohjarvis || e.source !== parent) return;
    if (m.kind === 'changed') return listeners.forEach((fn) => { try { fn(); } catch { /* the screen's own error */ } });
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result);
  });
  window.jarvis = {
    call: (operation, params = {}) => ask('call', { operation, params }),
    dashboard: () => ask('dashboard', {}),
    onChange: (fn) => { listeners.push(fn); },
  };
})();
