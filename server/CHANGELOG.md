# Changes

## 1.0.0 (2026-12-19)

One set of rules for every app, checked by OhJarvis; a tighter box around
apps; a Jarvis that remembers; and a new look.

**Jarvis speaks in short**

- Aloud, Jarvis says one short sentence written for the ear; the full answer is
  on the screen. The same goes for briefings sent by an automation, a finished
  build and the review of an app. Questions and confirmations are still read whole.

**Nothing to configure**

- Everything there is to choose is on the System page and applies at once: the
  time zone, the name OhJarvis is reached by, who may open it, the memory's model
  and a second gallery. A new container takes the time zone of the first browser
  that opens it.
- The installer asks no questions: it installs, starts OhJarvis and says where to
  open it.
- When nobody is signed in to Claude, Jarvis says to sign in on the System page,
  instead of naming a command of Claude Code's terminal.

**One folder for everything that is yours**

- Your apps, Claude Code's folder (the sign-in) and OhJarvis's own state are all
  in `server/data` now: `data/apps`, `data/claude` and the rest. There is nothing
  to configure, and one folder to back up.
- `server/apps` and `server/temp` of an earlier copy are moved into it at the
  next start. An installation made with the installer is moved when you upgrade.
- Docker: one volume, `/data`. The image does not start without it.
- `JARVIS_APPS_DIR`, `JARVIS_CLAUDE_HOME` and `JARVIS_GALLERY_DIR` are gone.
- What a new installation starts with is in `server/seed`, and is copied by
  OhJarvis itself. An app you deleted does not come back.

**Apps**

- Every app is held to the same rules, and a build that breaks one is not
  deployed: the list of what is wrong goes back to the builder until the app is
  right. The rules that can be read from an app's folder are in
  `core/contract.js`; those for its dashboard and operations are in
  `runtime/design.js` and are checked while the app's tests run.
- A dashboard is drawn on an empty database and again after the tests, and must
  follow the design rules: figures first, labels that fit a tile, tables that
  fit a phone, a title on everything, and every control wired to an operation
  that exists, with exactly the parameters it takes.
- Tests are required. `t.response(status, body)` stands in for an answer that
  is an error.
- Settings are only what the app needs to reach its device or service
  (credentials are always secret) and choices that are the user's to make; at
  most eight. Timings and limits are constants in the code.
- An app that departs from the rules says so on its page, with a button that
  has the builder bring it in line.
- What a dashboard returns is always cut to something the page can show; empty
  charts, lists and tables say so, and a control with nothing to act on is
  dimmed.

**Containment**

- An app can no longer reach OhJarvis's own ports on this machine (it could
  use the dashboard's API as if it were the user) or open local sockets, and is
  limited to 256 MB of memory. Its token is taken out of its environment.
- All of an app's HTTP goes through `jarvis.fetch` and `jarvis.fetchJson`
  (a time limit, clear errors, and a stand-in during tests). App code may not
  start programs or servers, or read `process.env`.

**Memory**

- Jarvis remembers what you tell it from one conversation to the next: facts
  about you, the people around you and your home, and a short summary of each
  conversation. What matters most is given to it with every conversation; the
  rest is searched, and what looks related to a message is attached to it.
- A conversation is read a little after it ends. Only your own words become
  facts: each must quote them, and what an app or a web page said, passwords
  and codes are refused. Jarvis has three new tools: `jarvis__recall`,
  `jarvis__remember` and `jarvis__forget`.
- The memory keeps to a fixed size (3,000 facts): a newer statement replaces an
  older one, temporary facts expire, old summaries are folded by week and by
  month, and when it is full the weakest facts are dropped. What you pin is
  kept, and so is what matters most about people, health, safety and how
  Jarvis should behave. Whatever leaves can be brought back for 30 days.
- A Memory page shows every fact with the words it came from, lets you search,
  add, correct, pin and forget, shows what changed and why, and can switch the
  memory off or wipe it.
- "New conversation" no longer deletes the previous lines at once: they are
  hidden, and removed when the memory has read them.
- The model that keeps the memory, `haiku` to begin with, is chosen on the System page.
- Tests: the memory's rules and limits with a scripted model, over three
  simulated years (`test/memory.test.js`); `test/memory-year.js` measures it
  with the real model.

**Dashboard**

- Type is Geist (Geist Mono for code and logs only), served by OhJarvis
  itself: the same on every device, nothing fetched from elsewhere. Sentence
  case, nothing below 12 px, figures with aligned numerals.
- A new icon, which stays clear at the size of a browser tab.
- The Settings tab shows each setting as what it is (a switch, a number, a
  list, a secret), named in words.

**Project**

- Only the simulated home is part of OhJarvis. Your own apps, their settings
  and their copy of the contract stay out of git; share an app by publishing it
  to the gallery.
- Licensed under the GNU Affero General Public License, version 3 or later. Apps
  belong to whoever makes them; the app template and the gallery are under the
  Apache License 2.0 (`LICENSE`, `LICENSE-APPS`, `NOTICE`).
- `ohjarvis.service` no longer carries a fixed path.
- Tests: the app rules, the containment, and the dashboard's pages (run by a
  stand-in for the browser, `test/fake-page.js`).
