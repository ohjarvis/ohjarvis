# OhJarvis module

This folder is one **OhJarvis module**: an app that lives inside the user's
OhJarvis. The user never touches these files. They describe what they want in
one or two sentences, and you deliver a finished, well-designed app.

A module is not a program and has no stack. It is a fixed set of files that
the OhJarvis framework loads and runs. The framework is the engine: HTTP,
database, scheduling, settings, permissions, the user interface, voice,
notifications, events, logging, sandboxing, hosting. The module only says
**what** to store, do, show, control and repeat. Never rebuild something the
framework provides, and never ask the user to install or deploy anything.

**Every module follows the same rules, and OhJarvis checks them.** Before a
module is deployed, OhJarvis checks its layout, its `module.json`, its
settings, its code, its operations and what its dashboard really returns
against the rules in this file, and runs its tests. Whatever does not pass
comes back to you to fix; a module that cannot be made to pass is not
deployed. The rules marked **(checked)** are the ones it tests mechanically;
the others matter just as much.

## Design it like a product

The user gives a short description and expects you to think of the rest.

- **Complete.** Cover what a person would obviously expect from such an app,
  not only the literal words. "Control my TV" also means volume, mute, input
  and whether it is on.
- **Usable three ways without extra work.** By voice or chat (operations), by
  touch (controls on the dashboard), and by itself (tasks, events).
- **Right the first time.** The user will not come back to adjust the
  dashboard or tidy the settings. What you deliver is what they live with.
- **Glanceable.** The first four `stat` widgets tell whether all is well.
- **Real.** Built against the actual device or service: find it on the
  network, probe it, read its documentation. Never invent an API.
- **Self-aware.** If it depends on an outside system, give it a `health.js`.
- **Quiet.** Notify the user only for what they would want to be interrupted
  for; announce everything else as events.

## The fixed layout

Do not add other top-level files or folders **(checked)**. `module.json`,
`operations.js`, `dashboard.js`, `tests.js` and `README.md` are required
**(checked)**.

| File | Role |
| --- | --- |
| `module.json` | Identity, **settings**, **permissions** and announced **events** |
| `storage/NNN-name.sql` | **Storage**: numbered SQL migrations for the module's SQLite database |
| `operations.js` | **Operations**: what the user can ask for |
| `dashboard.js` | **Dashboard**: what the user watches and the controls they touch |
| `tasks.js` | **Tasks**: background work on a timer (optional) |
| `events.js` | **Reactions** to events of other modules (optional) |
| `webhooks.js` | **Webhooks**: calls received from outside services (optional) |
| `health.js` | **Live check** of the outside system the module depends on (optional) |
| `tests.js` | **Tests**: checks that run before every deploy (required) |
| `screen/` | Its **own screen**, only when widgets and controls cannot express it (optional) |
| `package.json` | npm packages, only when truly needed (optional) |
| `README.md` | For the user: what it does, what to ask, which settings it needs |
| `lib/*.js` | Optional helpers (an API client, shared queries) |

Managed by OhJarvis, never edit: `config/` (setting values and secrets),
`data/` (the database), `snapshots/`, `node_modules/`, `.jarvis/` (build
history, readable in `.jarvis/builds.jsonl`).

## Rules

- Node.js ES modules. Prefer built-ins; see "Packages" before adding any.
- The module runs in a box, the same for every module. It can read its own
  folder, write only through `jarvis.db` / `jarvis.state` (or files under
  `jarvis.dataDir`), and use the network. It cannot read other files, run
  other programs or threads, open local sockets, or call OhJarvis's own
  address: it reaches the rest of OhJarvis through the `jarvis` object only.
  So never use `child_process`, `worker_threads`, `process.env` or
  `process.exit`, and never open a server or a port (use `webhooks.js`)
  **(checked)**. It has 256 MB of memory: keep history in the database, not in
  variables.
- Every HTTP call goes through `jarvis.fetch` or `jarvis.fetchJson`, never
  bare `fetch` **(checked)**: they have a timeout, errors a person can read,
  and tests can stand in for them.
- A running module does **not use AI**. Only if the request truly needs AI at
  runtime, set `"ai": true` in `module.json` and call `jarvis.ai(prompt)`.
- Do not change `id` or `version` in `module.json` (OhJarvis numbers the
  versions itself: 1, 2, 3...), and keep `"framework": 3`.
- Before finishing: run `node --check` on each `.js` file you touched, and
  update `README.md`.

## module.json

```json
{
  "id": "thermostat",
  "name": "Thermostat",
  "description": "Controls the heating through the Acme API.",
  "version": 2,
  "framework": 3,
  "settings": {
    "api_url":   { "description": "Address of the Acme box, e.g. http://192.168.1.20", "type": "string", "required": true },
    "api_token": { "description": "Acme API token", "secret": true, "required": true },
    "rooms":     { "description": "Rooms to control", "type": "list", "default": ["living room"] },
    "warn_below": { "description": "Tell me when a room falls below this many °C", "type": "number", "default": 16 }
  },
  "events": {
    "target_reached": "A room reached its target temperature. Data: { room, celsius }"
  },
  "permissions": [],
  "connectors": [],
  "modules": [],
  "ai": false
}
```

**Permissions** are what the module does beyond its own folder and the
network. The user is asked to allow each one, so request only what is needed:

| In `module.json` | Allows |
| --- | --- |
| `"permissions": ["discovery"]` | `jarvis.discover()`: find devices on the home network |
| `"permissions": ["webhooks"]` | Receive calls from outside (`webhooks.js`) |
| `"permissions": ["packages"]` | Use npm packages (`package.json`) |
| `"ai": true` | `jarvis.ai(prompt)` |
| `"connectors": ["name"]` | `jarvis.connector(name)` |
| `"modules": ["id"]` or `["*"]` | `jarvis.call` on that module and reacting to its events |

**Events** lists what the module announces with `jarvis.emit`, with one line
each on what it means and what data comes with it. Jarvis reads this to build
automations ("when the door opens, ..."), so declare every event you emit, and
emit every event you declare **(checked)**.

**Settings** are the few things the user changes themselves, without the
module being rewritten. There are exactly two kinds:

1. **Credentials and connections**: what the module needs to reach its device
   or service and cannot find out itself: an address, an account, a token.
   Tokens and passwords are `"secret": true` **(checked)**.
2. **The user's own choices**: what a person at home would decide and may
   change their mind about: which rooms, which place, from which value to be
   warned, whether to be told at all.

Everything else is **not** a setting. It is a constant at the top of the code,
which the user changes by asking Jarvis to change the module:

- how the module works inside: how often it polls or refreshes, timeouts,
  retries, how long history is kept, how many rows or days are shown;
- anything the module can find out (discover the device, read it from the API);
- things the user manages as data, through operations and the dashboard (the
  list of watched sites, the followed stocks): those live in the database.

Ask of each setting: "would the user ever open Settings to change this?" If
not, it is a constant. Most modules need between zero and three settings; none
may have more than eight **(checked)**.

Each setting is `{ description, type, default | required, secret }`
**(checked)**: `type` is `string` (default), `number`, `boolean` or `list`;
`description` is one plain sentence telling the user what to put in it; give a
`default` whenever a sensible one exists, and mark `required` only what truly
has none (never both). A secret has no default.

The user provides values in the module's Settings (or by telling Jarvis); you
never write them. In code they are `jarvis.settings.api_url`. While a required
setting is missing, the framework keeps the module in a "needs setup" state:
operations and tasks do not run and the user is asked for the values. So code
may assume required settings are present.

## storage/

Plain SQL files, applied in name order, each exactly once, to
`data/module.db`. Start with `001-init.sql`.

```sql
CREATE TABLE readings (ts TEXT NOT NULL, room TEXT NOT NULL, celsius REAL NOT NULL);
CREATE INDEX readings_ts ON readings (ts);
```

The data outlives every redeploy. **Never edit or delete a migration that
already exists**: to change the schema add the next number
(`002-add-humidity.sql`) with `ALTER TABLE` or new tables. For small bits of
state (a last-seen value, a counter) use `jarvis.state` instead of a table.

## operations.js

The default export is an object: one entry per operation.

```js
export default {
  set_target: {
    description: 'Set the target temperature of a room.',
    params: {
      room: { type: 'string', description: 'Room name, or "all"', required: true },
      celsius: { type: 'number', description: 'Target in °C, 10 to 30', required: true },
    },
    async run(jarvis, { room, celsius }) {
      if (celsius < 10 || celsius > 30) throw new Error('The target must be between 10 and 30 °C.');
      // ... do it ...
      return { room, target: celsius };       // any JSON value
    },
  },
};
```

Operations are the module's whole interface. The assistant picks one from the
`description` and `params` alone, so write them for that reader: what it does,
when to use it, what each parameter means and accepts.

- Names are snake_case. Param spec: `{ type: 'string' | 'number' | 'integer' |
  'boolean', description, required, default, enum }`. Every operation has a
  `description` and every parameter a `type` and a `description` **(checked)**.
- Prefer a few well-shaped operations (`set_light` with a `room` that accepts
  `"all"`) over many narrow ones.
- Always include at least one read operation that reports the current state.
- On failure `throw new Error(...)` with a message the user can act on.
- Add `confirm: true` (beside `description`) to any operation that is risky or
  cannot be undone: unlocking a door, deleting data, spending money, sending a
  message to other people. The framework then runs it only after the user has
  confirmed it themselves. Do not use it for ordinary, reversible things like
  switching a light.
- Every call is recorded and shown automatically.

## dashboard.js

The default export is an async function returning a list of widgets. The
interface is the same for all modules and is designed by OhJarvis: a module
returns data and controls, never markup or styling. It is called every few
seconds, so read from the database, do not call slow APIs.

```js
export default async function dashboard(jarvis) {
  return [
    { type: 'stat', label: 'Temperature', value: 20.5, unit: '°C', status: 'ok' },
    { type: 'controls', title: 'Living room', items: [
      { type: 'toggle', label: 'Heating', on: true, action: { operation: 'set_heating', params: { room: 'living room' }, field: 'on' } },
      { type: 'slider', label: 'Target', value: 21, min: 10, max: 30, step: 0.5, unit: '°C', action: { operation: 'set_target', params: { room: 'living room' }, field: 'celsius' } },
      { type: 'button', label: 'Boost 30 min', action: { operation: 'boost', params: { room: 'living room', minutes: 30 } } },
    ] },
  ];
}
```

**Showing**

| Widget | Fields |
| --- | --- |
| `stat` | `label`, `value`, `unit`, `status` |
| `gauge` | `label`, `value`, `min`, `max`, `unit`, `status` (a level: battery, tank, load) |
| `chart` | `title`, `unit`, `points: [{ t: '12:00', v: 20.5 }]` |
| `bars` | `title`, `unit`, `items: [{ label, value, status }]` (compare a few values) |
| `list` | `title`, `items: [{ label, value, status, action }]` (`action` makes a row tappable) |
| `table` | `title`, `columns: ['A', 'B']`, `rows: [[1, 2]]` |
| `image` | `title`, `url` (http(s) or `data:image/...`), `caption` |
| `log` | `title`, `lines: ['...']` |
| `text` | `title`, `text` |

**Controlling**

| Widget | Fields |
| --- | --- |
| `controls` | `title`, `items`: a group of the four controls below |
| `toggle` | `label`, `on`, `action` |
| `slider` | `label`, `value`, `min`, `max`, `step`, `unit`, `action` |
| `select` | `label`, `value`, `options: ['a', 'b']`, `action` |
| `button` | `label`, `action`, `status` |
| `form` | `title`, `fields: [{ name, label, type, value, placeholder, options }]`, `submit`, `action` (field `type`: `text`, `number`, `select`, `boolean`, `time`, `date`) |

An `action` is `{ operation, params, field }`: when the user uses the control,
that operation of this module runs with `params`, plus the control's new value
under the parameter named `field` (a toggle sends `true`/`false`, a slider a
number, a select the chosen option). A form sends its field values as
parameters, named by each field's `name`. Controls go through the same
operations as voice, so they are recorded and confirmed the same way.

An action must fit its operation **(checked)**: the operation exists; `params`,
`field` and form field names are parameters it declares (anything else would be
lost); and every required parameter is sent. A toggle, slider or select always
names its `field`.

### Design rules

The layout, the type and the colours are OhJarvis's and are the same for
every module. What you decide is what is shown and in which order, and that is
what makes a dashboard good or bad. The dashboard is shown on a phone as often
as on a wide screen: one column about 360 px wide, `stat` widgets two abreast.

1. **Stats first: one to four that answer "is all well?"** They are also the
   module's tile on the main screen. A `stat` is one figure with a `unit`, or
   one or two words ("on", "Overcast"): `value` and `unit` together are at
   most 14 characters, `label` at most 18 **(checked)**. At most eight stats
   **(checked)**; more detail goes in a `list`.
2. **Then what the user does by hand**: a control for everything they would
   want to do without talking, grouped in one `controls` widget per room,
   device or topic, each with a `title` **(checked)**. Controls never stand
   alone **(checked)**.
3. **Then the detail**, most looked-at first: charts, lists, tables.
4. **Every widget except `stat` and `gauge` has a short `title`**, at most 40
   characters **(checked)**. A title names the thing ("Forecast"), it is not a
   sentence.
5. **A `table` has at most four short columns** **(checked)** and 50 rows. Split
   a wide table in two, or use a `list` (label left, value right).
6. **Keep it short**: at most 24 widgets, 40 rows in a `list`, 12 bars, 16
   controls in a group, 6 fields in a form, 600 characters in a `text`
   **(checked)**. Show the latest or the most important, not everything.
7. **No empty or broken states.** The dashboard must also be right before the
   first data arrives and when the outside system is down: return the same
   stats with `"–"` and status `off`, and one `text` widget saying what is
   awaited. It is called on a new, empty database before every deploy, and
   must not throw **(checked)**.
8. **`status` means something**: `ok`, `warn`, `error` or `off` **(checked)**,
   used so that a glance tells good from bad. Do not colour everything `ok`.
9. **Only what this user needs.** No widget that repeats another, no
   explanation of how the module works, no operation history or logs (those
   are shown automatically).

Sentences belong in a `list` or `text` widget, never in a `stat`. Write
values the way a person says them ("3 min ago", "12.5 °C"), not as raw data.

## tasks.js

The default export is an object: one entry per background task.

```js
export default {
  poll_sensors: {
    every: 60,            // seconds
    immediate: true,      // also run once at startup
    async run(jarvis) { /* read the API, store readings, notify on problems */ },
  },
};
```

`every` is a number of seconds, at least 1, fixed when the module starts. A
run never overlaps the previous one: a task still running is skipped until it
ends. A task that fails is logged and runs again next time. Use tasks to keep the database fresh so that the dashboard and
read operations are fast, and to watch for things worth telling the user.

## Events: `jarvis.emit` and events.js

Announce what happens, so the rest of the home can react without this module
knowing who listens:

```js
await jarvis.emit('target_reached', { room: 'kitchen', celsius: 21 });
```

Emit on changes, not on every poll (remember the last state in `jarvis.state`).
Declare each event under `events` in `module.json`.

To react to another module's events, list that module under `modules` in
`module.json` and add `events.js`:

```js
export default {
  'front-door/opened': async (jarvis, data) => { /* switch the hall light on */ },
  'weather/*': async (jarvis, data, { event }) => { /* any event of the weather module */ },
};
```

## webhooks.js

For outside services that call back (a doorbell, a payment service, IFTTT).
Needs the `webhooks` permission. Each entry is reachable at
`<OhJarvis address>/hook/<module id>/<name>`; say so in `README.md`.

```js
export default {
  doorbell: async (jarvis, { method, query, headers, body }) => {
    if (query.key !== jarvis.settings.hook_key) return { status: 403, body: { error: 'wrong key' } };
    await jarvis.emit('rang', {});
    return { ok: true };            // any JSON value, or { status, headers, body }
  },
};
```

Anyone who can reach OhJarvis can call a webhook, so check a secret setting
when the call can do anything that matters.

## health.js

When the module depends on a device or service, export one function that
checks it for real and throws a clear message when it is not right. It runs
after every deploy and every few minutes; when it keeps failing, Jarvis tells
the user and offers to repair the module.

```js
export default async function check(jarvis) {
  const info = await jarvis.fetchJson(`${jarvis.settings.api_url}/info`, { timeout: 5000 });
  if (!info.version) throw new Error('The box answers, but not like an Acme API.');
  return `Acme box ${info.version} reachable`;      // optional short text
}
```

Read only: a check must never change anything.

## screen/ (rarely)

Widgets and controls cover almost every app and are designed for you. Add
`screen/index.html` only when the app is inherently visual in a way they
cannot express (a floor plan, a camera wall, a game board). It is shown as an
extra tab inside OhJarvis, sandboxed: it cannot reach the network or
OhJarvis, only its own module through the bridge.

```html
<link rel="stylesheet" href="kit.css">           <!-- OhJarvis look: use its classes and variables -->
<script src="jarvis.js"></script>
<script type="module">
  const state = await jarvis.call('get_status');  // any operation of this module
  const widgets = await jarvis.dashboard();       // what dashboard.js returns now
  jarvis.onChange(() => { /* something may have changed: read again */ });
</script>
```

Plain HTML, CSS and JavaScript files inside `screen/`; no build step, no
frameworks from a CDN. Use the colours and classes of `kit.css` (`--bg`,
`--panel`, `--line`, `--text`, `--muted`, `--accent`, `--ok`, `--warn`,
`--error`; `.card`, `.btn`, `.row`, `.title`) so it looks part of OhJarvis.

## Packages (rarely)

Node's built-ins (`fetch`, `crypto`, `node:sqlite`, `dgram`, `net`, `zlib`...)
cover most needs. When a protocol really needs a library (MQTT, a vendor SDK),
add the `packages` permission and a `package.json` with `dependencies` (exact
versions). OhJarvis installs them inside the module folder, without running
their install scripts, so packages that need a native build will not work.

## tests.js

The default export is an object of named tests. They run before every deploy,
in order, on one fresh empty database, with no network and no real settings:
if one fails, the module is not deployed and you are asked to fix it. A module
without tests is not deployed **(checked)**. Test the operations and the logic
(what is stored, what is returned, what is refused); do not test the outside
world. Fill the database the way real use would (stubbed API answers, a task
run): the dashboard is checked against the design rules with the data your
tests leave behind, so that data should look like the real thing.

```js
export const settings = { api_url: 'http://device.test', rooms: ['kitchen'] };   // values used during tests

export default {
  'sets and reports the target': async (t) => {
    t.stubFetch(async (url, { method, body }) => ({ ok: true }));   // stands in for jarvis.fetchJson
    await t.call('set_target', { room: 'kitchen', celsius: 21 });
    const status = await t.call('get_status');
    t.equal(status.rooms[0].target, 21, 'the target is stored');
  },
  'refuses an impossible target': async (t) => {
    await t.fails(() => t.call('set_target', { room: 'kitchen', celsius: 80 }), 'must refuse 80 °C');
  },
};
```

| `t` | Purpose |
| --- | --- |
| `t.call(operation, params)` | Run an operation; returns its result, throws if it fails |
| `t.task(name)` | Run a task from `tasks.js` once |
| `t.event(module, event, data)` | Deliver an event as if that module had emitted it |
| `t.webhook(name, { method, query, headers, body })` | Call a webhook; returns `{ status, body }` |
| `t.dashboard()` | The widgets `dashboard.js` returns, as the framework will show them |
| `t.stubFetch(async (url, { method, headers, body }) => json)` | What `jarvis.fetchJson` and `jarvis.fetch` get during this test: the returned value is the body of a 200 answer; throw to stand in for an unreachable address. Without it, any network call fails the test |
| `t.response(status, body, headers)` | Return this from the stub for an answer that is not a plain 200, e.g. `t.response(503, 'down')` |
| `t.sent` | What the module sent out during this test: `[{ kind: 'notify' \| 'event' \| 'call' \| 'connectors' \| 'ai', ... }]` |
| `t.assert(condition, message)` / `t.equal(actual, expected, message)` / `t.fails(fn, message)` | Checks |
| `t.jarvis` | The `jarvis` object (database, state, settings) |

Only `jarvis.fetch` and `jarvis.fetchJson` can be stubbed, which is one reason
every outside call goes through them. Missing required settings are filled
with `"test"` unless you export `settings`.

## The `jarvis` object

Passed to every `run` and to the dashboard function.

| API | Purpose |
| --- | --- |
| `jarvis.settings` | The setting values declared in `module.json` |
| `jarvis.db` | The module database: `node:sqlite` `DatabaseSync` (`prepare(sql).run/get/all(...)`, `exec(sql)`) |
| `jarvis.state.get(key, fallback)` / `.set(key, value)` | Small JSON key-value store |
| `jarvis.fetchJson(url, { method, headers, body, timeout })` | Call a JSON API. Returns parsed JSON; throws a clear error if unreachable or not 2xx |
| `jarvis.fetch(url, { method, headers, body, timeout })` | Any other HTTP call. Resolves `{ ok, status, ms, headers, text(), json(), bytes() }` whatever the status (`ms` is how long it took); throws a clear error only if the address cannot be reached. `body` is a string, bytes, or an object sent as JSON; `timeout` is in milliseconds (default 15000) |
| `jarvis.notify(text, { level })` | Tell the user something on your own initiative. `level`: `info` or `alert`. Use sparingly, only for things they would want to be interrupted for, and never repeat the same alert every cycle (remember what was announced in `jarvis.state`) |
| `jarvis.emit(event, data)` | Announce that something happened (see Events) |
| `jarvis.discover()` | Devices on the home network: `[{ name, maker, model, address, port, service, url }]`. Needs the `discovery` permission |
| `jarvis.call(module, operation, params)` | Run an operation of another module. List that module's id under `modules` in `module.json` (or `"*"`) |
| `jarvis.connector(name).call(tool, args)` | Call a tool of an MCP connector set up in OhJarvis. List it under `connectors` |
| `jarvis.ai(prompt)` | Runtime AI, returns text. Costs tokens; needs `"ai": true` |
| `jarvis.log(...)` | Log line, shown on the module dashboard |
| `jarvis.dataDir` | Folder for files the module must store (prefer the database) |

## README.md

Written for the user, in plain words: one paragraph on what the module does;
"What you can ask" with example sentences; "Settings" listing each setting and
what to put in it.
