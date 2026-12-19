// The design rules of every app's dashboard and operations, in one place.
//
// Two readers:
//   normalise()  while an app runs: whatever dashboard.js returns is brought to
//                a known shape and size, so no app can break the shared
//                dashboard. Forgiving: it never fails.
//   lint...()    before an app is deployed: the same rules, strict. Every
//                problem is reported to the builder, which fixes it before the
//                user ever sees the app.
//
// Strict when building, forgiving when running.

export const LIMITS = {
  widgets: 24,        // widgets on one dashboard
  stats: 8,           // stat widgets (the first four are the app's tile)
  statLabel: 18,
  statValue: 14,      // value and unit together
  unit: 6,
  title: 40,
  tableColumns: 4,
  tableRows: 50,
  listItems: 40,
  barItems: 12,
  controls: 16,       // controls in one group
  formFields: 6,
  text: 600,
  chartPoints: 500,
};

export const WIDGETS = ['stat', 'gauge', 'chart', 'bars', 'list', 'table', 'image', 'log', 'text', 'controls', 'form'];
export const CONTROLS = ['toggle', 'slider', 'select', 'button'];
export const FIELD_TYPES = ['text', 'number', 'select', 'boolean', 'time', 'date'];
export const PARAM_TYPES = ['string', 'number', 'integer', 'boolean'];
const STATUSES = ['ok', 'warn', 'error', 'off'];
// The parameter a control's new value goes to when its action names no `field`.
const VALUE_FIELD = { toggle: 'on', slider: 'value', select: 'value' };

const clip = (v, max) => { const s = v === undefined || v === null ? '' : String(v); return s.length > max ? s.slice(0, max - 1) + '…' : s; };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : v);
const tone = (s) => (STATUSES.includes(s) ? s : undefined);
const list = (v) => (Array.isArray(v) ? v : []);

// ---- forgiving: what the dashboard is given ----------------------------------------
// `operations` is the app's Map of operations: a control only keeps an action that exists.
export function normalise(widgets, operations) {
  if (!Array.isArray(widgets)) throw new Error('dashboard.js must return an array of widgets');
  const action = (a) => {
    if (!a || typeof a !== 'object' || !operations.has(a.operation)) return undefined;
    let params = a.params && typeof a.params === 'object' ? a.params : {};
    if (JSON.stringify(params).length > 2000) params = {};
    return { operation: a.operation, params, ...(a.field ? { field: clip(a.field, 40) } : {}) };
  };
  const control = (c) => {
    const base = { label: clip(c?.label, 60), action: action(c?.action), status: tone(c?.status) };
    switch (c?.type) {
      case 'toggle': return { type: 'toggle', ...base, on: !!c.on };
      case 'slider': {
        const min = Number(c.min) || 0;
        const max = Number(c.max) > min ? Number(c.max) : min + 100;
        return { type: 'slider', ...base, min, max, step: Number(c.step) > 0 ? Number(c.step) : 1, value: Math.min(max, Math.max(min, Number(c.value) || 0)), unit: clip(c.unit, 8) };
      }
      case 'select': return { type: 'select', ...base, value: clip(c.value, 60), options: list(c.options).slice(0, 40).map((o) => clip(o, 60)) };
      case 'button': return { type: 'button', ...base };
      default: return null;
    }
  };
  return widgets.filter((w) => w && typeof w === 'object').slice(0, 40).map((w) => {
    const title = clip(w.title, 60);
    switch (w.type) {
      case 'toggle': case 'slider': case 'select': case 'button':
        return { type: 'controls', title: '', items: [control(w)].filter(Boolean) };
      case 'controls':
        return { type: 'controls', title, items: list(w.items).slice(0, 40).map(control).filter(Boolean) };
      case 'form':
        return { type: 'form', title, submit: clip(w.submit || 'Send', 24), action: action(w.action),
          fields: list(w.fields).slice(0, 12).map((f) => ({
            name: clip(f?.name, 40), label: clip(f?.label ?? f?.name, 40), type: FIELD_TYPES.includes(f?.type) ? f.type : 'text',
            value: f?.value ?? '', placeholder: clip(f?.placeholder, 60), options: list(f?.options).slice(0, 40).map((o) => clip(o, 60)) })) };
      case 'stat':
        return { type: 'stat', label: clip(w.label, 28), value: typeof w.value === 'number' ? num(w.value) : clip(w.value ?? '–', 24), unit: clip(w.unit, 8), status: tone(w.status) };
      case 'list':
        return { type: 'list', title, items: list(w.items).slice(0, 100).map((i) => ({ label: clip(i?.label, 80), value: clip(num(i?.value), 80), status: tone(i?.status), action: action(i?.action) })) };
      case 'table':
        return { type: 'table', title, columns: list(w.columns).slice(0, 12).map((c) => clip(c, 30)),
          rows: list(w.rows).slice(0, 200).map((r) => (Array.isArray(r) ? r : [r]).slice(0, 12).map((c) => clip(num(c), 200))) };
      case 'chart':
        return { type: 'chart', title, unit: clip(w.unit, 8), points: list(w.points).slice(-LIMITS.chartPoints).map((p) => ({ t: clip(p?.t, 20), v: num(Number(p?.v)) })).filter((p) => Number.isFinite(p.v)) };
      case 'log':
        return { type: 'log', title, lines: list(w.lines).slice(-200).map((l) => clip(l, 500)) };
      case 'gauge': {
        const min = Number(w.min) || 0;
        const max = Number.isFinite(Number(w.max)) && Number(w.max) > min ? Number(w.max) : min + 100;
        return { type: 'gauge', label: clip(w.label ?? w.title, 28), value: num(Number(w.value) || 0), min, max, unit: clip(w.unit, 8), status: tone(w.status) };
      }
      case 'bars':
        return { type: 'bars', title, unit: clip(w.unit, 8), items: list(w.items).slice(0, 40).map((i) => ({ label: clip(i?.label, 40), value: num(Number(i?.value) || 0), status: tone(i?.status) })) };
      case 'image': {
        const url = String(w.url || '');
        return /^(https?:\/\/|data:image\/)/.test(url) ? { type: 'image', title, url: url.slice(0, 500000), caption: clip(w.caption, 120) } : { type: 'text', title, text: 'This image address cannot be shown.' };
      }
      default:
        return { type: 'text', title, text: clip(w.text ?? '', 4000) };
    }
  });
}

// ---- strict: what the builder is told -----------------------------------------------
const quote = (v) => `"${clip(v, 40)}"`;

// Problems with what dashboard.js returned (the raw value, before normalise).
// `operations`: Map of name -> { params }.
export function lintDashboard(widgets, operations) {
  const out = [];
  if (!Array.isArray(widgets)) return ['dashboard.js must return an array of widgets'];
  if (!widgets.length) return ['the dashboard is empty: it needs at least one stat widget and the controls for what the user does by hand'];
  if (widgets.length > LIMITS.widgets) out.push(`the dashboard has ${widgets.length} widgets; at most ${LIMITS.widgets} (show less, or group more into one widget)`);

  // An action must name an operation and give it exactly parameters it has.
  const checkAction = (where, a, given = [], valueField) => {
    if (!a || typeof a !== 'object') { out.push(`${where} has no action: every control runs an operation ({ operation, params, field })`); return; }
    const op = operations.get(a.operation);
    if (!op) { out.push(`${where}: its action names the operation ${quote(a.operation)}, which operations.js does not have`); return; }
    const params = a.params && typeof a.params === 'object' ? Object.keys(a.params) : [];
    const sent = [...params, ...given, ...(valueField ? [valueField] : [])];
    for (const p of sent) if (!Object.hasOwn(op.params, p)) out.push(`${where}: it sends ${quote(p)} to ${a.operation}, which has no such parameter (the value would be lost)`);
    for (const [name, spec] of Object.entries(op.params)) if (spec?.required && !sent.includes(name)) out.push(`${where}: ${a.operation} requires ${quote(name)}, which this control does not send`);
  };
  const checkStatus = (where, s) => { if (s !== undefined && s !== null && !STATUSES.includes(s)) out.push(`${where}: status ${quote(s)} is not one of ok, warn, error, off`); };
  const checkTitle = (w, name) => {
    if (!w.title || !String(w.title).trim()) out.push(`${name} needs a title`);
    else if (String(w.title).length > LIMITS.title) out.push(`${name}: its title is ${String(w.title).length} characters; at most ${LIMITS.title}`);
  };

  let stats = 0;
  widgets.forEach((w, i) => {
    if (!w || typeof w !== 'object') { out.push(`widget ${i + 1} is not an object`); return; }
    const name = `${w.type || 'widget'} ${quote(w.title ?? w.label ?? `#${i + 1}`)}`;
    if (CONTROLS.includes(w.type)) { out.push(`${name} stands alone: put controls inside a "controls" widget with a title`); return; }
    if (!WIDGETS.includes(w.type)) { out.push(`widget ${i + 1} has the unknown type ${quote(w.type)}; the types are ${WIDGETS.join(', ')}`); return; }
    checkStatus(name, w.status);
    switch (w.type) {
      case 'stat': {
        stats++;
        const label = String(w.label ?? '');
        const shown = `${w.value ?? ''}${w.unit ? ' ' + w.unit : ''}`;
        if (!label.trim()) out.push(`stat ${i + 1} needs a label`);
        if (label.length > LIMITS.statLabel) out.push(`${name}: its label is ${label.length} characters; at most ${LIMITS.statLabel}`);
        if (w.value === undefined || w.value === null || w.value === '') out.push(`${name} has no value (show "–" while there is none)`);
        if (typeof w.value === 'object' && w.value !== null) out.push(`${name}: its value must be a number or a short text`);
        else if (shown.length > LIMITS.statValue) out.push(`${name}: "${clip(shown, 30)}" is ${shown.length} characters; a stat shows at most ${LIMITS.statValue} with its unit (one figure or one or two words; the detail belongs in a list)`);
        if (String(w.unit ?? '').length > LIMITS.unit) out.push(`${name}: its unit is longer than ${LIMITS.unit} characters`);
        break;
      }
      case 'gauge':
        if (!String(w.label ?? w.title ?? '').trim()) out.push(`gauge ${i + 1} needs a label`);
        if (!Number.isFinite(Number(w.value)) || w.value === null || w.value === '') out.push(`${name}: its value must be a number`);
        if (!(Number(w.max) > Number(w.min))) out.push(`${name} needs min and max, with max above min`);
        break;
      case 'chart':
        checkTitle(w, name);
        if (!Array.isArray(w.points)) out.push(`${name} needs points: [{ t, v }]`);
        else if (w.points.some((p) => !p || typeof p !== 'object' || !Number.isFinite(Number(p.v)) || p.v === null)) out.push(`${name}: every point needs a numeric v (leave out the points that have no value)`);
        break;
      case 'bars':
        checkTitle(w, name);
        if (!Array.isArray(w.items)) out.push(`${name} needs items: [{ label, value }]`);
        else {
          if (w.items.length > LIMITS.barItems) out.push(`${name} has ${w.items.length} bars; at most ${LIMITS.barItems}`);
          if (w.items.some((b) => !Number.isFinite(Number(b?.value)))) out.push(`${name}: every bar needs a numeric value`);
        }
        break;
      case 'list':
        checkTitle(w, name);
        if (!Array.isArray(w.items)) out.push(`${name} needs items: [{ label, value }]`);
        else {
          if (w.items.length > LIMITS.listItems) out.push(`${name} has ${w.items.length} rows; at most ${LIMITS.listItems} (show the latest or most important)`);
          w.items.forEach((item) => {
            if (!String(item?.label ?? '').trim()) out.push(`${name}: a row has no label`);
            checkStatus(`${name}, row ${quote(item?.label)}`, item?.status);
            if (item?.action !== undefined) checkAction(`${name}, row ${quote(item?.label)}`, item.action);
          });
        }
        break;
      case 'table':
        checkTitle(w, name);
        if (!Array.isArray(w.columns) || !w.columns.length) out.push(`${name} needs columns`);
        else if (w.columns.length > LIMITS.tableColumns) out.push(`${name} has ${w.columns.length} columns; at most ${LIMITS.tableColumns}, so it fits a phone (split it into two tables, or use a list)`);
        if (!Array.isArray(w.rows)) out.push(`${name} needs rows`);
        else {
          if (w.rows.length > LIMITS.tableRows) out.push(`${name} has ${w.rows.length} rows; at most ${LIMITS.tableRows}`);
          if (Array.isArray(w.columns) && w.rows.some((r) => !Array.isArray(r) || r.length !== w.columns.length)) out.push(`${name}: every row must have one cell per column`);
        }
        break;
      case 'image':
        checkTitle(w, name);
        if (!/^(https?:\/\/|data:image\/)/.test(String(w.url || ''))) out.push(`${name}: its url must start with http://, https:// or data:image/`);
        break;
      case 'log':
        checkTitle(w, name);
        if (!Array.isArray(w.lines)) out.push(`${name} needs lines: ['...']`);
        break;
      case 'text':
        checkTitle(w, name);
        if (typeof w.text !== 'string' || !w.text.trim()) out.push(`${name} needs a text`);
        else if (w.text.length > LIMITS.text) out.push(`${name}: its text is ${w.text.length} characters; at most ${LIMITS.text}`);
        break;
      case 'controls':
        checkTitle(w, name);
        if (!Array.isArray(w.items) || !w.items.length) { out.push(`${name} has no controls`); break; }
        if (w.items.length > LIMITS.controls) out.push(`${name} has ${w.items.length} controls; at most ${LIMITS.controls} in one group`);
        w.items.forEach((c) => {
          const what = `${c?.type || 'control'} ${quote(c?.label)} in ${quote(w.title)}`;
          if (!CONTROLS.includes(c?.type)) { out.push(`${what}: the controls are ${CONTROLS.join(', ')}`); return; }
          if (!String(c.label ?? '').trim()) out.push(`a ${c.type} in ${quote(w.title)} needs a label`);
          checkStatus(what, c.status);
          checkAction(what, c.action, [], c.type === 'button' ? undefined : c.action?.field || VALUE_FIELD[c.type]);
          if (c.type === 'slider' && !(Number(c.max) > Number(c.min))) out.push(`${what} needs min and max, with max above min`);
          if (c.type === 'select' && (!Array.isArray(c.options) || !c.options.length)) out.push(`${what} needs options`);
        });
        break;
      case 'form': {
        checkTitle(w, name);
        const fields = list(w.fields);
        if (!fields.length) out.push(`${name} needs fields`);
        if (fields.length > LIMITS.formFields) out.push(`${name} has ${fields.length} fields; at most ${LIMITS.formFields}`);
        for (const f of fields) {
          if (!f?.name) out.push(`${name}: a field has no name`);
          if (f?.type !== undefined && !FIELD_TYPES.includes(f.type)) out.push(`${name}, field ${quote(f?.name)}: type ${quote(f.type)} is not one of ${FIELD_TYPES.join(', ')}`);
          if (f?.type === 'select' && (!Array.isArray(f.options) || !f.options.length)) out.push(`${name}, field ${quote(f?.name)} needs options`);
        }
        checkAction(name, w.action, fields.map((f) => f?.name).filter(Boolean));
        break;
      }
    }
  });
  if (!stats) out.push('the dashboard has no stat widget: start with one to four stats that tell at a glance whether all is well (they are also the app\'s tile on the main screen)');
  if (stats > LIMITS.stats) out.push(`the dashboard has ${stats} stat widgets; at most ${LIMITS.stats} (the first four are the tile; move the rest into a list)`);
  return [...new Set(out)];
}

// Problems with the operations as operations.js declares them.
export function lintOperations(operations) {
  const out = [];
  for (const [name, op] of operations) {
    if (String(op.description || '').trim().length < 12) out.push(`operation ${quote(name)} needs a description that tells the assistant what it does and when to use it`);
    for (const [key, spec] of Object.entries(op.params || {})) {
      if (!/^[a-z][a-z0-9_]*$/.test(key)) out.push(`operation ${quote(name)}: the parameter ${quote(key)} must be snake_case`);
      if (!spec || typeof spec !== 'object') { out.push(`operation ${quote(name)}: the parameter ${quote(key)} needs a spec { type, description }`); continue; }
      if (spec.type !== undefined && !PARAM_TYPES.includes(spec.type)) out.push(`operation ${quote(name)}: the parameter ${quote(key)} has the type ${quote(spec.type)}; the types are ${PARAM_TYPES.join(', ')}`);
      if (!String(spec.description || '').trim()) out.push(`operation ${quote(name)}: the parameter ${quote(key)} needs a description`);
      if (spec.required && 'default' in spec) out.push(`operation ${quote(name)}: the parameter ${quote(key)} is required and has a default; it is one or the other`);
    }
  }
  return out;
}
