# OhJarvis manual

Installing and using OhJarvis. For what it is, see the [README](../README.md).

## Install it

Two ways, and nothing to configure in either.

**With Docker**, on Windows, Mac or Linux: one line.

```sh
docker run -d --name ohjarvis --restart unless-stopped -p 7700:7700 -p 7743:7743 -v ohjarvis:/data charlyrohart/ohjarvis
```

Then open `http://localhost:7700`. On Linux with Docker Engine (not Docker Desktop), use
this line instead: on the machine's own network Jarvis also finds your devices by itself.
From inside Docker Desktop it cannot: tell it the address of the device.

```sh
docker run -d --name ohjarvis --restart unless-stopped --network host -v ohjarvis:/data charlyrohart/ohjarvis
```

Everything that is yours is in the volume `ohjarvis`. To update, pull the new image,
remove the container and run the same line again.

**With the package**, on Linux (x64 or arm64): two lines. It asks nothing, starts
OhJarvis, and says where to open it. The same two lines update it.

```sh
curl -fL https://github.com/ohjarvis/ohjarvis/releases/latest/download/ohjarvis-linux-$(uname -m).sh.gz | gunzip > ohjarvis.sh
sudo bash ohjarvis.sh
```

The program is in `/opt/ohjarvis`, and everything that is yours in
`/var/lib/ohjarvis`. It runs as the user `ohjarvis` under systemd, which lets it
write to that folder only, and starts with the machine. The machine needs `git`,
`openssl` and `tar`; the installer says so when one is missing. Other folders,
another user or port, or no service: `bash ohjarvis.sh` takes `--install-dir`,
`--data-dir`, `--user`, `--port` and `--no-systemd`.

Then, in the dashboard, open **System** and sign in with your Claude account. It
needs a paid plan (Pro or Max) or a Console account: the free plan does not include
Claude Code, which OhJarvis runs on. A simulated home (`home-sim`) is included: start
it and say "turn on all the lights".

Everything there is to choose is on the System page and applies at once: the
models, the voice, notifications to your phone, the time zone, the name OhJarvis is
reached by, who may open it.

For the microphone, use `http://localhost:7700` on the same computer, or
`https://<this-host>:7743` from another one: browsers only allow it on a secure
page. The certificate is made on first start, so the browser asks you to accept it
once.

### Who can open it

OhJarvis has **no login**: anyone who can reach the port can use it, including
having it build and run new apps. Keep it on a network you trust. What it does
refuse is a web page from elsewhere acting through the browser of someone at
home: changes need a header only the dashboard sends, and the dashboard only
answers to this machine's names, its addresses, plain names without a dot and
home suffixes (`.local`, `.lan`, `.home`, `.internal`, `.home.arpa`). To reach it by
another name, add that name on the System page, under *Web address*.

### Behind your web server

Optional: for a login, an address of your own, or access from outside. Point the web
server at `http://127.0.0.1:7700`. It can also be under a path, which the web
server removes before passing the request on. For Apache:

```apache
# needs mod_proxy and mod_proxy_http
RedirectMatch ^/ohjarvis$ /ohjarvis/
<Location "/ohjarvis/">
    ProxyPass        http://127.0.0.1:7700/ timeout=3600
    ProxyPassReverse http://127.0.0.1:7700/
    # OhJarvis has no login of its own: give it Apache's.
    AuthType Basic
    AuthName "OhJarvis"
    AuthUserFile /etc/httpd/ohjarvis.htpasswd
    Require valid-user
</Location>
# Only for the apps and the assistant on the machine itself.
<LocationMatch "^/ohjarvis/(mcp|gateway)(/|$)">
    Require all denied
</LocationMatch>
```

The closing slash matters (`/ohjarvis/`), hence the redirect. On an HTTPS site the
microphone works too, without the second port.

Then open OhJarvis through your web server and, on the System page under *Web
address*:

- choose *Only through the web server on this machine*, so that nobody goes around
  its login. With Docker Desktop, write `-p 127.0.0.1:7700:7700` and
  `-p 127.0.0.1:7743:7743` in the line above instead;
- if it says that it does not answer to the name, add the name there (some web
  servers pass it on, Apache only with `ProxyPreserveHost On`).

Calls from outside to an app (`/ohjarvis/hook/<app>/<name>`) are checked by the app
against its own secret; if they must get in without Apache's login, add a
`<Location "/ohjarvis/hook/">` with `Require all granted`.

### From the source

Node.js (tested with 26; the server refuses to start on a Node that lacks the
sandbox flags it needs), `tar`, `openssl` and `git`:

```sh
cd server
npm install        # once; brings the Claude Code CLI
npm start
```

Everything that is yours is then in `server/data`. To keep it running after a reboot:

```sh
cd server
mkdir -p ~/.config/systemd/user
sed "s|OHJARVIS_DIR|$PWD|" ohjarvis.service > ~/.config/systemd/user/ohjarvis.service
systemctl --user daemon-reload && systemctl --user enable --now ohjarvis && loginctl enable-linger $USER
```

A few things are fixed when the program starts, for machines where the usual ones are
taken. They are environment variables: `JARVIS_PORT` (7700), `JARVIS_TLS_PORT` (7743,
`0` for none), `JARVIS_HOST` (the address to listen on, `0.0.0.0`),
`JARVIS_MODULE_PORT_BASE` (7710, the first port given to apps, on this machine only)
and `JARVIS_VOICE` (which voice in `data/voices/` Jarvis speaks with, when there are
several). With the Linux package they go in `/opt/ohjarvis/ohjarvis.env`, one per line
(`JARVIS_TLS_PORT=7744`), followed by `sudo systemctl restart ohjarvis`; with Docker, in
the line that starts it (`-e JARVIS_TLS_PORT=7744`).

## What the foundation gives every app

An app only says *what* to store, do, show, control and repeat. OhJarvis is
the engine underneath, the same for all of them:

| An app declares | The foundation provides |
| --- | --- |
| Operations (`operations.js`) | Voice and chat: Jarvis knows every operation of every running app and routes what you say to them. Risky ones wait for your own confirmation |
| Widgets and controls (`dashboard.js`) | The whole interface: live tiles, charts, gauges, switches, sliders, forms. The app returns data; the design, and the rules that keep every dashboard readable, are OhJarvis's |
| Migrations (`storage/*.sql`) | A SQLite database inside the app's folder, plus a key-value store |
| Settings (`module.json`) | A settings form with the right input for each (switch, number, list, secret), secrets kept out of the chat, a "needs setup" state |
| Tasks (`tasks.js`) | Scheduling |
| Events (`jarvis.emit`, `events.js`) | An event bus: automations and other apps react to what an app announces |
| Webhooks (`webhooks.js`) | A public address for outside services to call |
| A live check (`health.js`) | Monitoring of the device or service it depends on, and an offer to repair the app when it keeps failing |
| Tests (`tests.js`) | A test run before every deploy, in a sandbox without network, together with the check of the app rules |
| Permissions (`module.json`) | A prompt asking you to allow each one before the app may start |
| An own screen (`screen/`, rare) | A sandboxed frame and the shared design kit |

Around the apps: automations (time, interval, event), notifications to your
phone (ntfy, Telegram, webhook), MCP connectors shared by all apps, network
discovery, snapshots before every change, a build history with the exact
changes, export/import, and a gallery to share apps.

The contract an app is written against is `server/template/CLAUDE.md`. It is
copied into every app (again at every start, so all apps always hold the same
text), and it is what the builder reads.

## One set of rules for every app

Every app obeys the same rules, whoever wrote it and whenever. They are not
advice: OhJarvis checks them, and a build that breaks one is not deployed. The
list of what is wrong goes back to the builder until the app is right, so that
you do not have to adjust an app after it was built.

- **Read from the folder** (`core/contract.js`): the fixed layout, a complete
  `module.json`, events that are declared and really announced, and code that
  stays in its box (no other programs, no servers, no `process.env`, all HTTP
  through `jarvis.fetch`).
- **Seen while its tests run** (`runtime/design.js`): the dashboard is drawn on
  an empty database and again after the tests, and must follow the design
  rules: figures first, labels that fit a tile, tables that fit a phone, a title
  on everything, and every switch, slider, button and form wired to an operation
  that exists, with exactly the parameters it takes. An app without tests does
  not pass.
- **Settings are only two things**: what the app needs to reach its device or
  service (addresses, credentials, which are always secret), and choices that are
  yours to make (which rooms, which city, when to warn you). How often it polls,
  how long it waits and how much history it keeps are constants in its code. An
  app has at most eight settings; most have none to three.

The same rules are strict when an app is built and forgiving when it runs: what
a dashboard returns is always cut to something the page can show, so one odd
value never breaks a page. An app that departs from the rules (one made for an
older OhJarvis, or imported) says so on its page, with a button that has the
builder bring it in line.

## Memory

Jarvis remembers what you tell it about yourself, the people around you and
your home, from one conversation to the next, and the memory keeps itself to a
fixed size. It is on the Memory page, where every fact can be corrected,
pinned, forgotten and brought back, and where it can be switched off or wiped.

- **Facts** are one sentence each, in your words. They are the only source of
  truth. A fact is never rewritten: it is confirmed when you say it again,
  replaced when you say otherwise, or dropped; whatever leaves can be brought
  back for 30 days, and every change is in the log on the page.
- **Past conversations** are kept as one short summary each, folded into one
  per week after two weeks and one per month after a quarter; three years of
  months are kept.
- **What Jarvis is given**: the facts that matter most, with every
  conversation (drawn up from the facts by code, about 1,500 tokens); the rest
  is searched, and what looks related to a message is attached to it. Jarvis
  can also look something up (`jarvis__recall`), note something when you ask
  (`jarvis__remember`) and forget (`jarvis__forget`).
- **Learning**: a conversation is read half an hour after its last message, or
  when you press "New conversation". A small model lists what you said that is
  worth keeping, and a second call decides against the facts already there
  whether each is new, said before, or replaces one. Only your own words
  count: every fact must quote them, and what an app, a web page or a notice
  said is refused, as are passwords and codes. Apps never see the memory.
- **Staying in size**: at most 3,000 facts. Something true only for a time
  ("my parents stay until Sunday") expires by itself. Every fact fades unless
  it is said again or used, the less important the faster (a passing remark in
  months, a firm fact about the household in years). Once a night the memory
  is tidied: duplicates and contradictions are resolved (the later statement
  wins), and when it is full the most faded facts are dropped. What you pin
  never fades, nor does what matters most about people, health, safety and
  how Jarvis should behave. The limits are in `core/memory.js` and are
  enforced by code, whatever a model answers.

Everything is in `data/core.db`, searched with SQLite's own full-text index;
there is no other service. The cost is one or two small model calls per
conversation and a few per night, to the memory's model, chosen on the System page.
A model that cannot be reached loses nothing: the conversation waits and is
read later.

The memory is as private as the rest of OhJarvis and no more: the facts are
plain text in `data/core.db`, anyone who can open the dashboard can read the
Memory page, and what Jarvis is given goes to the model with the conversation,
as your messages do.

## Limits today

- No login (by choice).
- Apps are JavaScript. npm packages work when allowed, except those needing a
  native build. No serial, Bluetooth or Zigbee hardware access yet.
- The sandbox limits files, processes and memory, not CPU, and not the
  network beyond OhJarvis's own ports and local sockets: an app can still
  reach other services on this machine and on your network. Node's permission
  model and the framework's network guard are a seat belt, not a wall: they
  keep a well-meaning app in its box, but they live in the app's own process,
  and an app written to escape could find a way. Run apps you did not build
  only after the review, and for real isolation run OhJarvis under its own
  user account (or in a container).
- Listening uses the browser's speech recognition (Chrome, Edge, Safari).
  Speaking uses Piper on the server when `server/data/voices/` holds the
  engine (`piper/`, from the rhasspy/piper releases) and a voice (`*.onnx`
  with its `.onnx.json`, from rhasspy/piper-voices at tag `v1.0.0`);
  otherwise the browser's voices.
- The review of an imported app is advice from an AI, not a guarantee.
- The memory finds facts by their words, not by their meaning: a question
  that shares no word with a fact (or with the search words kept beside it)
  does not find it unless it is among the facts Jarvis always has. What is
  worth remembering is a model's judgement; the Memory page shows what it
  kept and why, and lets you correct it.

## Licence

OhJarvis is open source, under the GNU Affero General Public License, version 3 or
later (`LICENSE`, `NOTICE`). If you pass OhJarvis on, or let others use a version you
changed over a network, give them its source too.

The apps you make are yours, under the licence you like. The app template and the gallery
are under the Apache License 2.0 (`LICENSE-APPS`).

The dashboard's fonts, Geist and Geist Mono, come under the SIL Open Font License
(`server/core/ui/fonts/OFL.txt`). The Claude Code CLI is not part of OhJarvis;
npm installs it under its own terms.
