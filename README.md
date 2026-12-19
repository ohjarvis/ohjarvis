<p align="center">
  <img src="docs/img/banner.svg" alt="OhJarvis: the Jarvis that writes its own apps. Describe a tool in a sentence. Jarvis builds it, runs it, and you talk to it." width="100%">
</p>

<p align="center">
  <a href="https://github.com/ohjarvis/ohjarvis/releases/latest"><img src="https://img.shields.io/github/v/release/ohjarvis/ohjarvis?style=flat-square&label=release&labelColor=18191d&color=c3e83d" alt="Latest release"></a>
  <a href="https://hub.docker.com/r/charlyrohart/ohjarvis"><img src="https://img.shields.io/docker/pulls/charlyrohart/ohjarvis?style=flat-square&label=docker%20pulls&labelColor=18191d&color=74c4ff" alt="Docker pulls"></a>
  <img src="https://img.shields.io/badge/linux-x64%20%7C%20arm64-ffd02e?style=flat-square&labelColor=18191d" alt="Linux, x64 and arm64">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL%203.0-ff93c9?style=flat-square&labelColor=18191d" alt="GNU Affero General Public License 3.0"></a>
</p>

<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="#four-apps-jarvis-built"><b>Examples</b></a> ·
  <a href="#how-an-app-comes-to-exist"><b>How it works</b></a> ·
  <a href="#kept-in-a-box"><b>Safety</b></a> ·
  <a href="docs/manual.md"><b>Manual</b></a>
</p>

Most Jarvis projects put a voice on top of a language model. OhJarvis starts from
the other end, with the tools. You say what you need:

> **"Build an app for my Marantz receiver."**

Jarvis looks at what is really on your network, reads the device's documentation,
writes a small app, tests it, and checks it against the real thing. From then on
you can say *"turn the volume down"*, tap a slider on the dashboard, or have it
react by itself when something else happens at home.

<p align="center">
  <img src="docs/img/home.jpg" alt="The OhJarvis dashboard: apps with live figures on the left, and a conversation with Jarvis about share prices on the right" width="92%">
</p>

| | A Jarvis interface | OhJarvis |
| --- | --- | --- |
| **A new ability** | Someone has to program it | You ask for it in a sentence |
| **When you are not talking** | Nothing happens | Apps keep checking, recording and alerting |
| **Where answers come from** | The model | Your apps: their data and your devices |
| **What you see** | A conversation | A page per app, with figures, charts and controls |

## Quick start

You need a computer that stays on and a **Claude account with a paid plan** (Pro or
Max). OhJarvis runs on Claude Code, which the free plan does not include, and works
with no other model. There is nothing to configure.

**With Docker**, on Windows, Mac or Linux. Install
[Docker Desktop](https://docs.docker.com/get-started/get-docker/), open it, paste this
line in a terminal, then open <http://localhost:7700>:

```sh
docker run -d --name ohjarvis --restart unless-stopped -p 7700:7700 -p 7743:7743 -v ohjarvis:/data charlyrohart/ohjarvis
```

On Linux with Docker Engine (not Docker Desktop), put `--network host` in place of the two `-p …`: Jarvis then also
finds the devices in your home by itself.

**With the package**, on Linux (x64 or arm64). Paste these two lines in a terminal. It
starts OhJarvis and says where to open it. The same two lines update it.

```sh
curl -fL https://github.com/ohjarvis/ohjarvis/releases/latest/download/ohjarvis-linux-$(uname -m).sh.gz | gunzip > ohjarvis.sh
sudo bash ohjarvis.sh
```

Then open **System** in the dashboard, sign in with your Claude account, start the
simulated home and say *"turn on all the lights"*.

> [!IMPORTANT]
> OhJarvis has **no login of its own**. Anyone who can reach the port can use it.
> Keep it on a network you trust, or put it
> [behind your web server's login](docs/manual.md#behind-your-web-server).

## Four apps Jarvis built

Each started as one sentence, and all four come in the gallery.

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/img/watcher.jpg" alt="The Website watcher app">
<h3>Website watcher</h3>
<p><i>"Watch my websites and tell me when one goes down or comes back."</i></p>
</td>
<td width="50%" valign="top">
<img src="docs/img/stocks.jpg" alt="The Stock trends app">
<h3>Stock trends</h3>
<p><i>"Follow Nvidia and Apple, analyse their trend, and alert me on big moves."</i></p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/img/shopping.jpg" alt="The Shopping list app">
<h3>Shopping list</h3>
<p><i>"Keep our shopping list, sorted by aisle, so I can tick things off in the shop."</i></p>
</td>
<td width="50%" valign="top">
<img src="docs/img/weather.jpg" alt="The Weather app">
<h3>Weather</h3>
<p><i>"Show the weather here, and tell me when rain starts or the wind gets strong."</i></p>
</td>
</tr>
</table>

The ones that matter are the ones only you need:

- *"Watch the price of this product page and tell me when it drops."*
- *"Keep track of who fed the cat, and remind us at seven if nobody did."*
- *"Log every time the garage door opens, from its webhook."*

## How an app comes to exist

```mermaid
flowchart LR
  A["You describe it"] --> B["Jarvis looks at<br/>your network<br/>and the docs"]
  B --> C["Writes the app<br/>and its tests"]
  C --> D{"Rules and<br/>tests pass?"}
  D -- no --> C
  D -- yes --> E["Runs in<br/>its sandbox"]
  E --> F["Checked against<br/>the real device"]
  F --> G["Talk to it, tap it,<br/>automate it"]
```

One sentence is enough because an app is small. It only declares what to store, do,
show and repeat. OhJarvis supplies the rest, the same for every app:

- **Voice and chat.** Whatever an app can do, you can ask for. Risky actions wait for your own yes.
- **The interface.** Tiles, charts, gauges, switches, sliders and forms, drawn by OhJarvis.
- **Storage.** A SQLite database in the app's own folder. No database server to run.
- **Automations.** By time, interval or event: one app's news can trigger another's action.
- **Notifications** to your phone, through ntfy, Telegram or a webhook.
- **Upkeep.** A crashed app is restarted; one that keeps failing is reported, with an offer to repair it.
- **Undo.** A snapshot before every change, and the exact changes of every build.
- **Memory.** Jarvis remembers what you tell it about you and your home. You can correct, pin or erase every fact.

## Kept in a box

Code written by an AI should not be trusted blindly, so each app runs as its own
process. It reads its own folder, writes only its own data, cannot start other
programs, and needs your approval for each permission. Every build has to pass the
same rules and its own tests, and a change that cannot be made to work is rolled
back. An app from someone else stays off until you have had its code reviewed and
approved it.

This box is a seat belt, not a wall: [the manual says exactly where it ends](docs/manual.md#limits-today).

## Run it from the source

```sh
cd server
npm install        # once; brings the Claude Code CLI
npm start
```

You need a recent Node.js (tested with 26), `git`, `openssl` and `tar`. `npm test`
runs the tests. The rest is in the **[manual](docs/manual.md)**.

## Licence

[GNU Affero General Public License, version 3](LICENSE) or later: use it, change it and
share it. If you pass OhJarvis on, or let others use a version you changed over a
network, give them its source too.

**The apps you make are yours**, under the licence you like. The app template and the
gallery are under the [Apache License 2.0](LICENSE-APPS).

The dashboard's fonts, Geist and Geist Mono, are under the SIL Open Font License. The
Claude Code CLI is a separate product, not part of OhJarvis, under its own terms.
