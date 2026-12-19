![OhJarvis: the Jarvis that writes its own apps](https://raw.githubusercontent.com/ohjarvis/ohjarvis/main/docs/img/banner.png)

**Tell it what you need, in a sentence.** Jarvis builds a small app for it, keeps it running, and from then on you use it by voice, chat or dashboard.

> "Build an app for my Marantz receiver."

[Source and docs](https://github.com/ohjarvis/ohjarvis) · [Manual](https://github.com/ohjarvis/ohjarvis/blob/main/docs/manual.md) · [Releases](https://github.com/ohjarvis/ohjarvis/releases)

## Start it

There is nothing to configure. Install [Docker Desktop](https://docs.docker.com/get-started/get-docker/), open it, and paste this line in a terminal:

```sh
docker run -d --name ohjarvis --restart unless-stopped -p 7700:7700 -p 7743:7743 -v ohjarvis:/data charlyrohart/ohjarvis
```

Open <http://localhost:7700>, sign in with your Claude account on the System page, start the simulated home and say *"turn on all the lights"*.

**On Linux with Docker Engine** (not Docker Desktop), use this line instead. On the machine's own network Jarvis also finds the devices in your home by itself.

```sh
docker run -d --name ohjarvis --restart unless-stopped --network host -v ohjarvis:/data charlyrohart/ohjarvis
```

**You need a Claude account with a paid plan** (Pro or Max). OhJarvis runs on Claude Code, which the free plan does not include, and works with no other model.

![The OhJarvis dashboard: apps with live figures, and a conversation with Jarvis](https://raw.githubusercontent.com/ohjarvis/ohjarvis/main/docs/img/home.jpg)

## Good to know

| | |
| --- | --- |
| **Tags** | `latest`, and one per version |
| **Platforms** | `linux/amd64`, `linux/arm64` |
| **Volume** | One, `/data`, with everything that is yours (your apps and their data, what Jarvis remembers, the Claude sign-in, the gallery). Back it up and you have everything. |
| **Ports** | `7700` dashboard, `7743` HTTPS (browsers only allow the microphone over HTTPS) |
| **Network** | From inside Docker Desktop Jarvis cannot search your network: tell it the address of a device. |
| **Upgrade** | `docker pull charlyrohart/ohjarvis`, `docker stop ohjarvis`, `docker rm ohjarvis`, then the same line again. The volume is kept. |
| **User** | Runs as a non-root user (`node`) |

**OhJarvis has no login of its own.** Anyone who can reach the port can use it. Keep it on a network you trust, or put it [behind your web server's login](https://github.com/ohjarvis/ohjarvis/blob/main/docs/manual.md#behind-your-web-server).

Models, voice, phone notifications, time zone: everything there is to choose is on the System page.

## Licence

OhJarvis is open source, under the GNU AGPL 3.0 or later. The apps you make are yours. The Claude Code CLI is a separate product, not part of OhJarvis, under its own terms.
