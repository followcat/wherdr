# wherdr

[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/ky36WYmtVE)

**Many projects, many agents, one place, wherever you are.** Run Claude Code, Codex, OpenCode,
Pi, Gemini CLI and more on all your machines, and follow, answer and steer them from your
browser or your phone. Self-hosted: nothing runs in the cloud.

- **A coordinator per project**: an agent plans your tasks, hands them to other agents and moves
  them through review and PR. Autopilot keeps going while you're away.
- **Any agent, any machine**: 10 agent CLIs, on this computer and on every machine you reach
  over SSH, in one list with their state (Your turn, Working, Ready).
- **Anywhere**: a web app you can install on your phone, with push notifications and one-tap
  answers, over a private network such as Tailscale.

**[Try the live demo in your browser](https://wherdr.dev/demo/)**: no install, fictional data.

<p align="center">
  <a href="https://wherdr.dev/demo/"><img src="assets/wherdr-hero.png" width="720" alt="wherdr on a computer: the home screen with Alfred, Tasks to review, two project coordinators and an agent waiting for an answer. Real app, fictional demo data."></a>
</p>
<p align="center"><sub>Click for the demo, or watch the <a href="assets/wherdr-readme.webp">36-second tour</a> (4 MB).</sub></p>

## What it does

- **Conversation** for Claude Code, Codex, OpenCode, Gemini CLI, Pi, Devin, Command Code,
  Antigravity, Cline, Hermes Agent and omp: the real transcript, one-tap answers, queued messages,
  quotes, attachments.
- **Terminal**: the real terminal, shared with your other devices.
- **Projects**: tasks on a board, each through its workflow (work, review, PR, merge), with
  agents doing the steps. Off until you turn it on.
- **Alfred**, wherdr's assistant: sets up your projects with you and coordinates them on request,
  showing each change before making it.
- **Machines as tabs**, **search**, **files**, **Claude and Codex quotas**, **Web Push
  notifications** and an optional **passkey lock**.

## Quick start

wherdr runs on [herdr-core](https://github.com/herdrdev/herdr-core) (`hc`), a small daemon that
keeps your agents' terminals alive. On Linux or macOS, with Git and **Node.js 22**, from a plain
shell (not inside a Claude Code session):

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | sh   # hc, into ~/.local/bin
~/.local/bin/hc server start
git clone -b v3 https://github.com/afloury/wherdr.git
cd wherdr
npm ci
npm run build
npm start
```

Open **http://localhost:7683** and start **Alfred**, who sets up your first project with you.
`npm start` finds the default hc session; for another one, set `HC_SOCKET`
([First launch](docs/quick-start.md)). On Linux, [`scripts/install.sh`](scripts/install.sh)
does all of this and runs both as services ([Installation](docs/installation.md#installation));
or give [Install with an agent](docs/install-with-an-agent.md) to Claude Code or Codex.

**wherdr is a remote shell as your user.** Keep it on localhost or a private network such as
Tailscale; never expose it to the public Internet. Read [Security](docs/security.md) before
remote access.

Coming from wherdr v2 (the Herdr plugin, on `main`)? See [Migrate from v2](docs/migrate-from-v2.md),
and [Migrate from a 1.x Docker install](docs/migrate-from-1.x-docker.md) for old v1 containers.

## Documentation

- **[herdr-core](docs/core.md)** — How v3 uses hc: inventory, terminals, conversations, machines. The reference for what v3 supports.
- **[Overview and architecture](docs/overview.md)** — What wherdr does and how it connects to herdr-core.
- **[First launch](docs/quick-start.md)** — Build, start and open wherdr v3.
- **[Installation and updates](docs/installation.md)** — Requirements, running as a service, updating.
- **[Install with an agent](docs/install-with-an-agent.md)** — Prompts for a coding agent that installs or updates wherdr.
- **[Migrate from v2](docs/migrate-from-v2.md)** — Install v3 beside v2 and import what it can use.
- **[Home and agent list](docs/home.md)** — Machine tabs, spaces, states, new agents and search.
- **[Conversation and replies](docs/conversation.md)** — Read transcripts, answer questions, attach files and quote replies.
- **[Terminal](docs/terminal.md)** — The real terminal, shared viewers and taking control.
- **[Files](docs/files.md)** — Browse and download the files of an agent's folder.
- **[Computer, phone and iPad](docs/devices.md)** — Layouts, keyboard shortcuts and touch controls.
- **[Project management](docs/project-management.md)** — Projects, the board, workflows, coordinators and autopilot.
- **[Alfred's command](docs/alfred.md)** — What Alfred reads and changes, after your yes.
- **[Machines](docs/machines.md)** — Machines reached by herdr-core over SSH.
- **[Claude and Codex quotas](docs/quotas.md)** — Remaining usage on every machine.
- **[Notifications](docs/notifications.md)** — Web Push, Do not disturb, default and exceptions.
- **[Settings and configuration](docs/configuration.md)** — Environment variables and in-app settings.
- **[Phone access and private networks](docs/networks.md)** — Tailscale or another private network with HTTPS.
- **[Install as an app](docs/phone.md)** — Add wherdr to your home screen or desktop.
- **[Security](docs/security.md)** — Remote-shell access, passkeys and network restrictions.
- **[Development and tests](docs/development.md)** — Run from source, test the core build.
- **[Troubleshooting](docs/troubleshooting.md)** — herdr-core connection, conversations, machines, network.

Questions and feedback: [Discord](https://discord.gg/ky36WYmtVE); bugs: [GitHub issues](https://github.com/afloury/wherdr/issues).

[All documentation](docs/README.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)

Unofficial project; not affiliated with or endorsed by Herdr, Anthropic or OpenAI.
