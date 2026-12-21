# First launch

[Documentation](README.md) · [Project](../README.md)

## Quick start

wherdr runs from source, on the computer that runs your **hc session**, as the same user.
herdr-core (`hc`) is a small daemon that keeps your agents' terminals alive; wherdr never starts
or installs it by itself.

**Easiest:** give [Install with an agent](install-with-an-agent.md) to Claude Code or Codex on
that computer. On Linux, [`scripts/install.sh`](../scripts/install.sh) does it all: it installs
hc when it is missing, starts hc and wherdr as user services and prints the address
([Installation](installation.md#installation)).

**By hand**, with Git and **Node.js 22** or newer, from a plain shell (not inside a Claude Code
session: Claude Code started by such a core does not save its transcripts, see
[Conversations](core.md#conversations)):

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | sh   # hc, into ~/.local/bin
~/.local/bin/hc server start   # full path: the installer does not change this shell's PATH
git clone -b v3 https://github.com/afloury/wherdr.git
cd wherdr
npm ci
npm run build
npm start   # listens on 127.0.0.1:7683
```

`HC_SOCKET` is the socket of the hc session to drive. Unset, wherdr uses the default session's
socket when it exists: Linux `$XDG_RUNTIME_DIR/herdr-core/default.sock`, macOS
`~/.local/state/herdr-core/default/default.sock`. For another session, set it
(`HC_SOCKET=/path/to/hc.sock npm start`, [The hc socket](installation.md#the-hc-socket)). With
neither, wherdr does not start and says which path to set. If the home screen says
**herdr-core is not responding**, start that session (`hc server start`); if it says to start
wherdr with `HC_SOCKET`, set it and restart.

Open **http://localhost:7683** on that computer. Settings › About shows the version and the
commit it was built from (`wherdr 3.0.0+1a2b3c4 · herdr-core`).

**Alfred**, wherdr's assistant, is the first row of the home screen: start it and it offers to
set up your first project with you, one question at a time, or in the **setup window**
(Home's *Open the setup window*), three steps: turn projects on, pick a project and its coordinator's agent, then meet the coordinator, whose first message proposes how you work
([Alfred](home.md#alfred), [Getting started](project-management.md#getting-started)).

**Key words**, also explained in one line where the interface first shows each one:

- **Alfred**: wherdr's own agent: sets up machines and projects, answers questions about wherdr.
  It runs on the agent you pick (Claude Code, Codex…) with that agent's default model; both show
  where you start it. Reads wherdr's docs and settings. Asks before any change.
- **Coordinator**: a project's agent that plans its tasks and hands them to other agents.

New words (project, workspace, task, session) are explained where the app first shows them and
in [Project management](project-management.md#getting-started).

The rest is in Settings:

1. **Phone**: publish wherdr on your tailnet from Settings › Phone, then
   [install it as an app](phone.md#install-it-as-an-app). See
   [Phone access and private networks](networks.md).
2. **Passkey lock** (optional): Settings › Security, once wherdr is reached over HTTPS.
3. **Notifications**: Settings › Notifications on each device ([Notifications](notifications.md)).
4. **Claude quotas**: Settings › Agents › Claude quotas ([quotas](quotas.md#claude-and-codex-quotas)).
5. **Other machines**: Settings › Machines ([Machines](machines.md)).

To keep wherdr running, see [Installation and updates](installation.md).

> [!WARNING]
> **wherdr is a remote shell on your machine.** Anyone who can reach it can start agents and
> run commands as your user. **Never expose it on the public Internet** (no port forwarding, no
> public reverse proxy, no tunnel). Use it on `localhost`, or from your other devices through a
> private network such as [Tailscale](https://tailscale.com). wherdr refuses any other network
> by itself; the passkey lock is an optional extra. See [Security](security.md#security).

**On a computer**, wherdr shows your hc spaces and tabs, live conversations and real terminals,
with keyboard shortcuts. **On a phone**, installed as a PWA, it follows your agents when you are
away: push notifications when an agent finishes or needs you, one-tap answers and quick replies.

Now open the [Board](project-management.md#board), or talk to Alfred.

**Coming from wherdr v2?** v2 is the Herdr plugin (`npm install -g wherdr`,
`herdr plugin install`); neither installs v3. v2 also
listens on port 7683: with v2 running on the same computer, start v3 on another port
(`PORT=7684 npm start`) and open that one instead
([v2 and v3 on one computer](installation.md#v2-and-v3-on-one-computer)). To move over, see
[Migrate from v2](migrate-from-v2.md).

*Unofficial project. Not affiliated with or endorsed by Herdr, Anthropic or OpenAI. Claude,
Claude Code, Codex and other product names are trademarks of their respective owners.*
