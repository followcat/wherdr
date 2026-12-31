# Home and agent list

[Documentation](README.md) · [Project](../README.md)

## Features

### Agents on herdr-core

- **Live list** of every hc terminal, on this machine and on each core machine, refreshed from
  core's events. Terminals are placed as herdr-app places them: by their `herdr.space` /
  `herdr.tab` labels, else by the tab of the machine's herdr-app layout that holds them (space
  and tab names and the tab order come from it). Other terminals are grouped by machine and
  folder. Details in [herdr-core › Inventory](core.md#inventory).
- **States**: three only: **Your turn** (blocked: a question or a permission), **Working** and
  **Ready** (idle or done; an agent that reports no status also counts as Ready, as in v2.5).
  A space with several terminals follows its most urgent one. Three counters at the top (your
  turn, working, ready) count what the tab lists: the same rows as the headings, plus Alfred and
  the tab's running coordinators (one waiting for your answer counts in your turn). A counter's
  digits roll to its new number (a tab switch, a live update; none on the first paint or with
  reduced motion). When core does not answer, the last
  list stays visible, marked offline, and the home says **herdr-core is not responding**.
  An omp card also shows its context usage as a thin line along its bottom edge (green, ochre
  from 60 %, rose from 85 %; paler when it is the last reading); the figures are in the
  conversation header. omp's own status line, gauge and welcome screen never stand as the card's
  preview.
- **Quick answers**: a waiting agent's card shows its question and options; **answer in one tap**
  without opening it. The question is read again before the answer is sent; if the agent now
  asks something else, the answer is refused. The same request still takes it, whatever the
  terminal's size or a live line such as Claude's auto-block countdown: a permission is known by
  its tool call in the transcript (Claude, Codex, omp), whose full command the card shows.
- **Rows**: one line per card, starting with the agent's state square, then its logo; an agent
  outside a task adds its current activity on a second line, and terminal spaces are filed under
  Ready. The open row (Alfred, a coordinator, an agent, or a task's row while any of its agents is open) alone gets the accent left bar and a
  light accent tint; Your turn and Unread have no bar of their own (their heading, square and
  bold title say it). Every agent terminal is its own row, with its
  pane or tab label.
- **Backlot studio groups**: terminals carrying `backlot.studio` fold into one collapsible row per
  studio and machine, and Hollywood's terminals into one `Hollywood` row. The header shows the
  group's state, machine and session, and how many roles wait for you; inside, each role keeps its
  own agent row, state, activity and answers. A waiting role puts the group in **Your turn** and
  opens it even if you folded it before. The `backlot-stage` and `backlot-server` daemons never
  appear in the list or its counters.
- **Studios and opening design decisions**: machines publishing a `backlot/1` document appear in the
  **Studios** section with their blocking alarms and asks/questions count (waiting decisions count
  with asks, never with blocking alarms). When a studio's opening design waits on you
  (`waiting_user` or `suggest_skip`), its card and detail sheet show the round (or skip suggestion
  reason), producer summary and up to three questions with recommendations and section references,
  with **Read** (opens the Markdown document via `backlot report show` with jumpable `R<r>` and
  `§R<r>.<W|D|P|U>` headings), **Reply** (messages the producer), **Sign off**, **Skip** and
  **Discuss**. Sign-off and Skip ask for confirmation first, naming the mode and the document
  that will be frozen; other active phases show a quiet status line (`design · R2 · proposal`).
  Studios with newer unknown ledger kinds show a read-only **Upgrade backlot** banner with
  actions disabled.
- **Task agents**: an agent the [project engine](project-management.md) started for a task keeps
  its own status, but its row is named after its task: the task id badge, the
  task title (cut when long; a pane you renamed keeps your name, in the conversation header and
  search too) and how long it has been in its state (`8 min`, `2 h`). A second line gives its
  role, then its machine (when the list mixes several) and its last message: **DEV** (working on
  the task), **REVIEW**, **FIX** (sent back by the review, red CI or you) or **CATCH-UP** (merging
  the base branch). The line starts with that agent's state square (its tooltip says the state), then the small icon of the agent that runs the role (Claude,
  Codex…); a reviewer's verdict reads as a short line (`Passed, 0 findings`, `2 findings: 1 major,
  1 minor`), never its raw JSON. Several agents of the
  same task (the worker and its reviewer) share one row, in the group of the most urgent: the
  title line, then one line per agent with its own state, which opens that agent; the row's menu
  lists each agent's actions under its role. A reviewer kept between rounds shows dimmed. A
  row keeps its task look after a restart of wherdr or herdr-core: an agent is found by its
  task and role, even when it was resumed or its terminal re-attached.
- **Order**: the header (logo, version, Search, Board, Settings; when the list is too
  narrow, Search, then Board move into a ⋯ menu, Settings always stays a button), the counters, the quotas (a
  machine's own quotas under them), Alfred, the [project tabs](#projects-as-tabs), *Needs you
  now*, the [Tasks to review](#tasks-to-review) card, the [coordinators](#coordinators), then the agents of
  the machines shown, in one *AGENTS* section. *Group by*, on its title line, sorts them under
  *Status* (the default: Your turn, Working, Ready) or *Project & status*: the projects in the
  coordinators' order, each with its statuses inside, agents of no project last under *No project*.
  Every heading has its count, and a status its color and square (pulsing for Your turn and
  Working, hollow for Ready). The Ready sort is on the Ready heading, under each project in
  *Project & status*. Ready lists the unread agents first, then the read ones, in one list with
  no sub-label: a filled square and bold title mark the unread, a hollow square the read. The choice is kept on each device. When the list mixes several machines,
  each card carries its machine's name. There is no section per machine. The list never scrolls
  sideways: long titles and badges are cut with an ellipsis, and its scrollbar stays thin, shown
  while the pointer is over the list.
- **Long press**: on a phone, a long press on a row or card of the list (Alfred, Tasks to review,
  a coordinator, an agent) opens its menu only: no text selection, no iOS callout, no icon drag.
  Conversations, notes and fields keep their text selectable.
- **First load**: until the quotas, Alfred, the coordinators, the tasks to review and the task
  agents have all been read once, the list shows the shapes of its sections (headings and rows at their real
  size) and the counters show no number, then everything appears at once in its final order.
  These reads start together as soon as the app opens, before the live state is in, each sent once.
  When the app reopens on a device that kept all of them, the whole last-known list shows at once
  instead, under **Connecting…**, and each section is replaced as its fresh read comes.
  Later refreshes keep what is shown. A read that fails, or has not answered after 10 seconds,
  no longer holds the others: the list shows the sections that came, with an error naming the
  ones that did not (*Quotas did not load.*, *Tasks to review did not load.*) and **Try again**;
  the error goes as soon as a later read of that section answers (a poll, a wake, Try again).
  Right after wherdr restarts, the quotas can take longer than that: each remote machine is read
  through herdr-core, which may still be reconnecting; a new quota read joins the one already
  running instead of starting another.
  While the live connection is down (the app reopened before the network is back) a failed read
  shows no error: the shapes stay, and what failed is read again as soon as the connection returns
  and each time the app comes back to the foreground. Each read gives up after 8 seconds.
  The list kept on this device shows alone only while the network is down.

### Alfred

Alfred, wherdr's assistant, is always the first row of the agent list, even
with no agent and projects off, on every machine tab and every project tab. Its row is one line, in the coordinator rows' order:
its state square as on the agent cards (pulsing violet while working, hollow green when ready,
hollow grey when not started), lined up with the coordinators' squares, a small emblem (the
wherdr ram in a bow tie, also in its conversation's header), its name, then, when not started, a play icon (no chevron: the whole card opens it). Its
state and agent (*Ready · Claude*) show in the row's tooltip. A tap on it opens its
conversation. It sits on the list's background with a light mauve wash that sets it apart
from the coordinators; like other rows,
it looks selected (the active machine tab's lighter tone, an accent left bar and
accent name) only while its conversation is the one open. It helps you get started and, with projects
on, coordinates all of them when you ask it: it has no autopilot, each
project's coordinator runs its own. The first *Start* asks which agent (Claude,
Codex, OMP…, those offered in Settings › Agents) runs it; the choice is kept, and wherdr
never changes it on its own: if that agent is no longer offered, the **Agent**
button in Alfred's conversation opens a window that says so, and you pick another there. The same window
changes Alfred's agent for its next conversation. It runs with that agent's default
model: change the model inside Alfred. Its menu (right click, or long press on a touch
screen), *Restart with…*, moves it
to another agent at once (when an account runs out of tokens, for instance): the old session
stops and the new one carries on from the same home folder, `alfred/` in
wherdr's data folder. Picking the agent it already runs (Claude, Codex, OMP, OpenCode, Kilo Code, Gemini CLI, Qwen Code or Copilot) resumes
its conversation instead of starting a new one: the window says so, and its button reads *Resume*. There, `AGENTS.md` (and `CLAUDE.md`, `GEMINI.md`,
`QWEN.md`, which point to it, and Gemini's and Qwen's no-update `.gemini/settings.json` and `.qwen/settings.json`) is wherdr's and rewritten at each start; `identity.md` (its name and tone) and `memory.md` (what it learns about
you, cleaned up at each start) are its own. Give it another name and the row
shows it as soon as its turn ends. Its replies are headed with its name, and the message field
says *Message to Alfred…*. Its start instructions, sent by wherdr, show as a collapsed *Start instructions
sent by wherdr* line, never as your message nor as the conversation's title. Alfred reads and changes projects, coordinators and settings with
[`wherdr alfred`](alfred.md): it shows you each
change first and makes it only after your yes.

With no project yet, Alfred's first message also offers to set up the first one
with you: here, one question at a time, or with the New › Project form, which it can open
for you (Settings › Projects › *Add project*). A user coming from wherdr v2 gets
the offer to set up their v2 projects instead. Alfred asks one question per message: with
such an offer, it asks whether you want to give it another name only once the offer is answered.
Home's empty list says so too: *Set up a project with Alfred* opens Alfred's conversation with the
setup asked of it, and *Open the setup window* opens the same window. Coming from wherdr v2, it
counts the v2 projects not set up yet instead (*3 projects from wherdr v2: set them up with Alfred.*),
and *Set up with Alfred* asks Alfred to set them up.

### Coordinators

Under Alfred and [Tasks to review](#tasks-to-review), while project management is on, one row per running project coordinator, on
one line: its state square (as on the agent cards: pulsing violet while working, hollow green
when ready, hollow grey when stopped or not started), its project's key badge in the project's
color, its name, then a play icon when stopped or not started (no chevron: the whole card opens
it). Its name is the
project's, unless you named it in the project's General tab (*[WHR] wherdr*; the tooltip reads
*Coordinator of wherdr · Claude · Ready*: its agent and state live there)
([Project management](project-management.md)). The rows sit on the list's background like the
agent cards; a tap opens its conversation, and only that row looks selected while it is open
(the active machine tab's lighter tone, an accent left bar and accent name). A row is one card,
whatever lines it holds (chips, members, a notice): the selected tone and the accent bar cover its
full height, and hover, the press on a phone and the keyboard focus ring light the whole card
(a chip or a member's line, which open something else, only change themselves); Alfred's card
does the same. Under an active row
(its agent working or waiting for you, or a task of its project at work or waiting, a chip showing
and leaving with its task's Working card; a workspace's: its members' too), chips name its running tasks: each the agent cards' state square (pulsing violet
while working, amber while waiting for you, those first) and the task's id, *ABC-12*, side by side,
wrapping onto the next line (five tasks take two lines), never a sideways scroll; a single machine's
tab lists that machine's tasks only. A tap on a chip opens its task's sheet (an agent whose task is
not known yet: its conversation); hover, or a long press on a phone, gives its title, its board
column (*Working*, *Review*, *Your turn*) and its machine. A click anywhere else on the chips' line
acts as the row: it opens the coordinator, and a right click or a long press there opens the row's
menu, the same as on its name (a chip keeps its own tap, long press and no browser menu). Idle rows get no chips. A coordinator whose terminal ended (its machine restarted, say), or that herdr-core kept
across its restart with *Keep after restart* (a bare shell, its program gone), stays, marked
*Stopped*; wherdr never types a message into such a shell, and a message for that coordinator
starts it again (the shell ended): a tap offers *Resume the conversation* (its last one, with the agent that ran it and
the same options) or *New conversation*. One whose machine is offline keeps its place with a grey square and
*Offline · mac-mini* (*Reconnecting… · mac-mini* while core reconnects) in place of its last
state in its tooltip, the conversation header's words, back to normal by itself once the machine is online. One that never started (a workspace just added whose
start failed, say) shows *Not started* in its tooltip and a play icon: a tap launches it with its saved agent; right
after a failed start a line under its row says *Did not start* and herdr-core's reason in full, and a
tap starts it again. One whose first message never reached its session
(running or stopped) says *First message not delivered* under its row, and its menu starts with *Send again*
(a new conversation when its session ended). Its menu (right click on a computer, long press on a
phone, where it opens as a sheet) offers, in order: *Open the board* (filtered on its project),
*Project settings* (its General tab), *Autopilot* (its tab, with a check while autopilot is on),
*Rename…* (an inline field; empty gives it its project's name back), *Mute notifications* /
*Unmute notifications* (the conversation header's levels, kept across its restarts), *Add to
group…* (files its project in a project group, or a new one), *Restart with…*, which picks another agent that becomes its default (its folder and memory stay, the
current session stops; picking the agent it already runs resumes its conversation instead of starting a new one), and *Stop the coordinator*, after a short confirm: its agent ends; its wakes
start it again only with [*Wake stopped coordinators*](project-management.md#wake-a-stopped-coordinator) on (12 starts a day at most; a background job, a pull request it watches or a check it scheduled keeps it up). Mute and Stop show while it runs. Alfred's row keeps
its own menu. A coordinator shows only in its own row, never again among the agents. Its
conversation header's ⋯ menu (on a phone and a computer) starts with the same three entries,
*Open the board*, *Project settings* (*Workspace settings* for a workspace) and *Autopilot*,
before the conversation's own; Alfred's and other agents' menus have none of them.

A row whose project has tasks waiting for you says how many at its end (*2 need you*), whatever its
coordinator's state, stopped or not started too. *n need you* is a link: one task opens its sheet;
several open *Tasks to review* filtered to the project. It reads the same live list as *Tasks to review*:
a task you merge, approve or send back leaves both at once, and a new one waiting joins both at once. A parked task (it waits for another task, no
agent works on it) never counts as *working* on a coordinator's, a workspace's or a member's row.

A [workspace](workspaces.md)'s coordinator is its **workspace row**, in the same list (its
members have none of their own): its key badge and name, its coordinator's state, then its
members' key badges with how many tasks are *working*; *n need you* stands on the row itself (both count
its members' and its own features'). A member with a task waiting has a small
orange square on its badge. A tap on the badges lists the members, each opening its board and
showing its own counts. On a touch screen the badges and each member's line are 44 px tall. *n need you* counts what *Tasks to review* lists (not what you snoozed or dismissed; a task whose agent works counts as *working*). It is a link: one task opens its sheet; several open
the workspace's board, or, on a member's line, *Tasks to review* filtered to that member. Its menu is a coordinator's, with *Workspace settings* for *Project settings*;
*Open the board* shows the workspace's features and every member's tasks. It reorders
like any coordinator.

**Show**, on the *COORDINATORS* line (kept on each device), chooses which coordinators are listed:

- **All** (the default): every one.
- **Active**: the running ones, even if idle (not *Stopped*, not *Not started*), and any that *Working* keeps.
- **Working**: those working or waiting for you now, and those with a task of their project working or
  waiting for you now, stopped or not: the same rule that shows a row's task chips. An idle conversation, however recent, is not enough.

The tooltip of each option says the same in a few words. With *Active* or *Working* the count reads *5 of 12*. A workspace counts its members' tasks as its own, and
lists the members the same rule keeps (*Active*: all of them while its coordinator runs).

To focus on some projects, make a [group of projects](#projects-as-tabs)
and pick its tab. *Add to group…* in a row's menu files its project in one of your project groups,
or in a new one you name there, without opening Settings.

Their order is yours and follows you to every device: drag a row by the ⠿ handle that shows on
hover (or with the up and down arrows on it), or long press it on a phone, then drag.

The [project tabs](#projects-as-tabs) under Alfred focus it on one project: its row alone,
under *COORDINATOR*; a group's tab on its projects.

Coordinators and **Tasks to review** follow the [machine tab](#machines-as-tabs): a tab shows the
projects whose allowed machines it holds (a project on machines of several groups shows on each
of those tabs), **All** shows every project, and Alfred shows on every tab. A workspace shows
under its tab group (unless its *Shown in* says otherwise), and its members' tasks to review show
where it does. An open coordinator
conversation stays open on the tabs that show its project. The board follows the tab too when
its picker is on *Follow machine tab* ([Board](project-management.md#board)); notifications stay
global.

### Tasks to review

Under Alfred (and the project tabs) and *Needs you now*, above the coordinators, while something waits for you on the tab's projects, one **Tasks to
review** card with its count: tasks to approve, an agent's question, a failure to try again, a
decision. Under its title, the ids of the first ones as their project's key badge, in its color, on
one line (… when they do not all fit). A tap opens them one at a time (a sheet on the phone), with what to open ([To review](project-management.md#to-review): its links and screenshots, one tap each), Approve, Reject and each
item's own answers, and Snooze or Dismiss to hide an item for a while or until something new happens
([Tasks to review](project-management.md#tasks-to-review)).

Under a [project tab](#projects-as-tabs) (or a project group's tab), the card and the window it
opens list the same tasks: those of the tab's projects, under the window's default filter *Follow
tab* (which follows the machine tab too). When other projects also have tasks to review, *All
done* after the last one says *N more in other projects · Show*; *Show* adds them after the tab's
own, grouped by project (each marked *Other project: Name*), without changing the tab, until the window
closes. On **All** everything shows, with no such line. Opened any other way (a `#/review` link, a
notification, the board, the command menu), *Follow tab* follows the machine tab only.
It opens at once, with placeholders until the board is read.

### Offered agents

Settings › Agents › **Offered agents** is the one list behind every agent choice: the New
sheet, a project coordinator's agent, Alfred's. Uncheck a program to hide it everywhere; drag
a row by its ⠿ handle (or use its arrows) to reorder: the first is the default and comes first
in every picker. Programs only: each starts with its own default model, changed inside the
agent. Alfred runs with any of Claude, Codex, OMP, Pi, OpenCode, Kilo Code, Kimi, Gemini CLI, Qwen Code,
Copilot, Amp, Droid, Devin, Cursor Agent and Antigravity CLI (other programs are left out of its picker: wherdr knows no instructions
file they read). A Qwen Code pane opens in Conversation view, its questions and permissions as cards;
a Copilot pane opens in Conversation view, its questions, permissions and folder trust as cards.
A project's coordinator runs with Claude, Codex, omp, OpenCode, Kilo Code, Gemini CLI, Qwen Code or Copilot only: those are the ones that
can be kept out of the project's repository. wherdr does it for Claude (a deny rule) and Codex (the
sandbox). omp is kept out by its tool list: it starts without an edit tool (and without
`ast_edit`, `eval`, `task`, `debug` and `lsp`; the `write` tool left only reaches omp's internal devices, not files), but its shell can still write, as Claude's can. OpenCode is kept out the same way: it starts with
its edit permission denied (no edit or write tool), may read the repository without a prompt, and
its shell can still write; Kilo Code, its fork, the same. Gemini CLI too: a policy file wherdr writes in the coordinator's folder
denies its `write_file` and `replace` tools; its shell can still write. Qwen Code starts with its `write_file`,
`edit` and `notebook_edit` tools turned off (`--exclude-tools`); its shell can still write. Copilot starts with its file
writes in the repository denied (`--deny-tool 'write(<repository>/**)'`); its shell can still write. So omp, OpenCode, Kilo Code, Gemini CLI, Qwen Code and Copilot
are offered for a project's coordinator but never picked for you: with no explicit choice, the first
offered Claude or Codex is the default, even when omp, OpenCode, Kilo Code, Gemini CLI, Qwen Code or Copilot is first in your order (the first
of them is the default only when neither is offered). A task's worker and reviewer run with Claude,
Codex, omp, OpenCode, Kilo Code, Gemini CLI, Qwen Code or Copilot ([Worker and reviewer agents](project-management.md#worker-and-reviewer-agents)).
Choices and order follow you on every device.

### Proxies

Settings › Agents › **Proxies** keeps named proxies on the server (every device shares the list):
a name, a URL (`http://`, `https://` or `socks5://`, optionally `user:pass@`), an optional
comma-separated bypass list, and the machines it is offered on (all by default). Entries can be
added, edited, deleted and reordered. A password never comes back: the list shows
`user:•••@host:port`, and an edit that leaves `•••` keeps the stored password.

A proxy is **machine-relative**: `127.0.0.1:7890` names that machine's own proxy. The one picked
in the New sheet — or the machine's remembered choice for paths without a picker (a new tab like
the current one, a task's worker, reviewer or coordinator) — reaches the program as environment
(`HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY`, upper- and lowercase), never in its command
line, so it stays out of titles and argv.

### Named agents

Settings › Agents › **Named agents** gives a name to a command on some machines: an
executable on the machine's PATH (often a wrapper script) and its fixed options, for a second
account of the same program (a subscription and an API key) or launch options such as
`--thinking medium`. Each one has a name (`omp-sub`), the program it runs (claude, codex,
omp, opencode, kilo or gemini: wherdr reads its conversation, choices and status as that program's), the command
(`omp-sub --thinking medium`) and the machines that have it; *Add named agent*, then edit or
remove a row. A workflow names it in `prefs.agent`, `reviewAgent`, `fallbackAgent` or `reviewFallbackAgent`
([Worker and reviewer agents](project-management.md#worker-and-reviewer-agents)). The list
follows you on every device and is read by the engine.

**No secret ever goes in wherdr**: only a name and a command line (a command naming a key,
token, secret or password, as `--api-key VALUE` or `TOKEN=…`, is refused). Options are split
on spaces and passed as typed, so quotes are refused: an option whose value has spaces goes
in the wrapper script. The wrapper script reads its key itself, from the
keychain for instance:

```sh
#!/bin/sh
# ~/bin/omp-sub: omp on the API account, its key from the keychain.
OMP_API_KEY="$(secret-tool lookup service omp-api)" exec omp "$@"
# macOS: security find-generic-password -s omp-api -w
```

### Machines as tabs

When several hc sessions have terminals, the **session switcher** replaces the version text in the header: the current session's name with a chevron, plus a small square count of the panes waiting in the other sessions. Its menu lists the primary session first, then the others alphabetically — a square state mark, the name, the terminal count and a square waiting chip for each, with the current session checked — and ends with the version and **About**. Empty non-primary sessions are hidden and the choice is kept on the device. With one session the version link stays in the header. In the collapsed rail the sessions stay as square buttons. A session shows its own Home; opening a pane from a link, notification or search selects its session.

The **machine tabs** at the top of the list are **All**, then one tab per machine (the host, the
machine wherdr runs on, shown by its host name with a **HOST** badge, and each core machine,
online or offline) with its count: the total of its counters (its rows,
Alfred and its coordinators). A machine's tab shows its full name when it fits (13 characters
or fewer: `studio`, `mac-mini`); a longer name shows its initials instead, split on `-`, `_`, `.`
and spaces, a number kept whole (`notebook-pro-alice`: **NPA**, `build-server-10`: **BS10**), the
same on a phone and a computer. Its full name, then its state, show in a tooltip on hover or
keyboard focus, and screen readers read the full name, the state and the count
(`notebook-pro-anna, offline, 1`). A long name of one part stays as it is, cut. Machines with
the same initials get more letters (**NPAL**, **NPAN**), else a number. Groups and **All** keep
their names, and the picker and every other place show a machine's full name. A tap shows that machine alone, with its projects' coordinators
and tasks to review,
with its Claude and Codex quotas at the top; an offline or reconnecting machine says so there.
The tabs hide when they would show a single machine. Each tab has a **menu**, on a right click or
a long press: a machine's tab its actions (New agent here, Keep awake, Reconnect, Machine settings),
then *Add to group…* (an existing machine group or a new one named there), *Hide this tab* and
*Tab settings…* (Settings › Appearance › Home screen › Machine tabs); a group's tab *Edit group…*,
*Delete group* (after a confirm) and *Tab settings…*; **All** *Tab settings…* only. With the
*Picker* style, a right click on the picker opens the current tab's menu. As on the rows, a long
press on a tab, a group's tab or the picker opens the menu only: no text selection, no iOS callout.
With the tabs hidden,
the list shows no machine chips while every machine is online: the New sheet picks the machine.
An offline or reconnecting machine gets one compact line at the bottom (state, name, known
agents) with **Reconnect**. A task's agent on it keeps its card in its group (Working, say), its square grey
and *Offline · mac-mini* in place of its last message, until the machine is back. Claude quota setup lives in Settings › Agents only.
With the *Tabs* style, when the tabs do not fit, the row scrolls sideways: with a finger, a two-finger trackpad swipe, or
the mouse wheel; with a mouse, hovering it shows an arrow on each side that has tabs hidden, and
a click scrolls it. A swipe on the row only scrolls it; a swipe (finger or two-finger trackpad)
on the list under the tabs moves to the next or previous tab: a swipe switches the tabs row right
above where it starts, so the machine tabs above the [project tabs](#projects-as-tabs) row, and
everywhere under them when that row is not shown. A machine tab slides everything under the
machine tabs.
Settings › Appearance › Home screen › **Machine tabs** orders the tabs, hides some of them, or
hides them all. Its style, kept across devices: **Auto** (the default) shows the tabs while they all
fit in the row's width and the picker as soon as they would not, again on resize, rename or a
new machine or group (a width right at the limit does not flip back and forth); *Tabs* always shows
the row; *Picker* always replaces it with one compact **picker**, a selector like the other filters: the current tab and
its count, a tap listing All, the groups and the machines, one line each with its count on the right; the swipe under it still changes tabs. In **Groups**, create a named selection of machines; groups follow you across
devices; deleting a group puts the projects shown in it back to Automatic.
Machines themselves are managed in [Settings › Machines](machines.md#manage-machines).

A project's coordinator and its tasks to review show on the tabs holding one of its machines
(**All** shows every project); a machine paused for the project counts only while one of its
tasks still runs there. The project sheet's **Shown in** (General tab) keeps it on one
group or on all tabs instead ([General](project-management.md#general)). Push notifications are
not filtered by tab; the board is, when its picker follows the machine tab.

### Projects as tabs

A row of **project tabs** sits right under Alfred, above *Needs you now*, *Tasks to review* and
the *COORDINATORS* line: **All**, then one tab per project,
built like the [machine tabs](#machines-as-tabs) (the same cells, overflow arrows, sideways scroll
and Auto · Tabs · Picker style). A tab shows the project's color square, its name and its count:
its agents and its running coordinator on the current machine tab. A workspace's tab (a small
layers icon) covers its members. The row follows the machine tab like the coordinators: it lists
only the projects whose coordinator shows there (on **All**, those with a machine on the machine
tabs), and a group's tab only while one of its projects shows, counting only those. A project shown
with nothing under way is dimmed. A picked project the machine tab no longer shows (another tab, or
its machine unchecked) falls back to **All**. The row hides when it would show a single project, and it scrolls with the list, as the machine tabs
do not stick either.
A swipe that starts under this row (finger or two-finger trackpad) moves to the next or previous
project tab. A project tab (swipe or tap) slides only what is under its row (Needs you now, Tasks
to review, the coordinators and the agents); the counters, quotas, Alfred and the row itself stay
still. Above it, a swipe still changes
machine tabs, and with the machine tabs hidden it changes project tabs everywhere. A swipe on the
row itself only scrolls it.

A tap on a project **focuses the whole list on it**: its coordinator row (a workspace: its row
and members), and only its tasks' agents in Your turn, Working and Ready, and in Needs you and
Tasks to review. Alfred stays at the top; the agents without a task and the other coordinators
hide; the title reads *COORDINATOR*. A group's tab focuses it on the group's projects the same way. The machine tabs keep filtering by
machine: their counts and the counters show only the project's work, and the tabs where it has
nothing are dimmed. On a machine tab where it has nothing, a line says where it runs, with a
button to each of those tabs and to All machines. **All** brings back the usual list. The tab you
picked is kept on the device, like the machine tab.

Each project tab (a group's tab and **All** too) **remembers the last conversation** you opened
while it was picked, a coordinator, an agent or Alfred, and picking it again on a computer shows
that conversation at once, as the machine tabs do. An open conversation the new tab also holds
stays open (Alfred belongs to every tab); one it does not hold gives way to the tab's last one, or
to the empty screen when it has none, or when that one is gone or no longer in the tab. Like the
machine tabs' memory, it is kept on the device. On a phone the list stays first.

Each project tab has a **menu**, on a right click or a long press, like the machine tabs: *Open the
board*, *Project settings* (its sheet), *Add to group…* (an existing project group or a new one
named there, as in a coordinator row's menu), *Hide this tab* (it still shows under All and in its
groups) and *Tab settings…* (Settings › Appearance › Home screen › Project tabs). A group's tab has
*Edit group…* (its members, its name), *Delete group* (after a confirm) and *Tab settings…*;
**All** has *Tab settings…* only.

Settings › Appearance › Home screen › **Project tabs**, right under Machine tabs, sets them the
same way: **Show the project tabs** (on by default), the **Auto · Tabs · Picker** style (Auto by
default), their order (drag the ⠿ handles, or the up and down arrows on them), one checkbox per
project, and **Groups**, named selections of projects, each a tab of its own. A project you
uncheck only gets no tab of its own: it still shows under **All**, in its groups (not dimmed) and in
the [coordinators](#coordinators). These settings follow you across devices.

### New agents and tabs

- **New** opens a sheet: an agent (Claude Code, Codex…, those installed on that machine and offered
  in Settings › Agents, in the order set there: the first is preselected) or
  a plain terminal, the machine (the current machine tab's first online machine; on **All**, or
  when none is online, the host), a folder (recent folders, a folder browser, Git detection), a
  name, **resume** the last conversation (Claude, Codex, OpenCode, Kilo Code, Gemini CLI: `-r latest`), and an optional first message
  (typed once the agent is ready; OpenCode and Kilo Code get it on their command line, `--prompt`). The terminal is started
  by core in that folder; it joins the space whose folder holds it, else a new space.
  With saved proxies (below), a **Proxy** picker offers **None** plus the entries of the chosen
  machine; the last choice on that machine is preselected, and remembered on the server at launch.
- The **folder browser** (New sheet, project and workspace forms) shows the machine's folders as a
  tree under its home, opened on the current folder with its parents expanded; a folder's
  subfolders are read the first time it opens, Git repositories carry a **git** mark, and a big
  tree draws only its visible rows. The path field at the top takes a pasted or typed path (Enter
  opens it in the tree); past 8 subfolders, a field filters the selected folder's subfolders.
  **Choose this folder** takes the selected one; a folder the system refuses to list says why
  (macOS privacy protection, permissions).
- **+** in a space's tab row starts at once a terminal like the space's current one (same kind,
  same folder) in a new tab of that space. The new terminal carries the space's labels, so it
  also appears in herdr-app.
- A tab's menu (right click, or long press on its chip) has **New tab like this one** (same kind
  and folder as that tab, when its folder is known), **New tab…** (opens the sheet), **Rename
  tab** (a tab of one terminal not named in herdr-app's layout: the name is stored as that
  terminal's name in core) and **Close tab**.
- A space's menu (right click, or long press on its card; on an agent's row, its Space group)
  has **Close space**, except for a project coordinator's or a task agent's space: its project
  manages it.
- Close tab and Close space first say how many terminals stop and how many agents are
  interrupted, then close each terminal as **Close this terminal** does; one that could not be
  closed is named, the others close all the same. Closing an agent's pane ends its program.
- Splitting a pane is in its **…** menu ([Terminal](terminal.md)); move of tabs stays in herdr-app.
- Worktrees are v2 only.

### Search

The magnifier (⌘K / Ctrl+K; in the header's ⋯ menu when the list is narrow) opens one palette
for everything, full screen on a phone and a square window on a computer:

- **Conversations**: the agents whose name, task or folder match; below the settings, the messages of the Claude
  Code and Codex agents of online machines, grouped by agent, the match highlighted. Choosing a
  message opens its conversation at that message. A coordinator shows its project's key badge and a
  task's agent its task id, in the project's color, as on the home cards; a plain agent has none.
- **Tasks**: by id or title, the id in its project's colored badge; opens the task's sheet.
- **Projects**: opens the project's board.
- **Settings**: each section and each setting an agent can point at (`ui targets`), a project's settings once per project; a setting opens
  its section with the setting highlighted.
- **Actions**: New agent, New task, Tasks to review, Notes and Keyboard shortcuts.

With nothing typed it shows the recent conversations and the actions. ↑/↓ move, Enter opens, Esc
closes.

### Notes

The Notes button in a conversation's header, beside Search (Mod+Alt+P on a computer), opens
and closes the [notes](alfred.md#notes); it shows as pressed while they are open. When the
header is narrow (a phone, a side-by-side cell, a narrow window) Notes is the first entry of
the header's ⋯ menu instead (after a coordinator's board, settings and autopilot entries). Alfred and the coordinators write them for you:
read-only, a short whiteboard. On a computer of
at least 1280 px they open beside the conversation or Home's list, like Settings (drag the panel's left edge
to resize it); otherwise in a sheet. On a page without the panel (the board, a settings page) the open
panel hides rather than turning into a sheet, and is back beside the next conversation. The panel stays open after a reload, on the linked file it
showed if that file still exists, kept on each device (the sheet does not reopen). They follow Home's tabs by default (**Follow
tab**), both rows: the machine tab and the [project tab](#projects-as-tabs), with a muted line saying which
(*Work · following the tab*, *Work · WHR · following the tabs* once a project tab is picked); the menu at the top shows
**All** or one tab instead (every group and every machine shown as its own tab, then the project groups and projects, in
the bars' order), and the choice follows you across devices. A tab shows its own notes and the ones
scoped All; a group's tab also shows the notes of its machines, so a machine's note stays
there when the machine joins a group. A project's tab shows that project's notes and those of the project groups holding
it; a project group's tab shows the group's and its projects'. With the project tab on All, only the machine tab counts.
The tabs with no note of their own say so (*No notes for Work yet*) above the All notes. Each note shows its title, its
scope (a project's key badge for a note scoped to a project) and its lines: headings, `---` separators drawn as a thin rule, checkboxes you cannot tick, project key badges (a task id opens its
sheet), the agents' own badges, and links. A link to a place in wherdr opens it in place, a
link to another note scrolls to it. A link to a Markdown file the agents wrote under the
notes folder (`plans/x.md`, see [notes file put](alfred.md#notes)) opens it rendered in the
same panel or sheet, with a back arrow to the notes; a long file scrolls there. Links in the
file work the same way, relative to it (`steps.md`, `../other-note.md`), never outside the
notes folder. A link that leads nowhere, or outside the folder, is muted; its tooltip says why. An agent's change shows
within a few seconds, without a reload.

### Also

**Quotas** (remaining Claude and Codex usage, see [quotas](quotas.md)), **notifications**
([Notifications](notifications.md)), the **passkey lock** (Face ID, Touch ID, Windows Hello,
Android…) and optional [wherdr plugins](plugins.md#wherdr-plugins).

Herdr sessions and Herdr plugin actions are v2 only.
