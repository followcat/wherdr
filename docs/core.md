# herdr-core

[Documentation](README.md) · [Project](../README.md)

wherdr v3 runs entirely on herdr-core (`hc`). This page is the reference for what it supports.

## Setup

Build with `npm run build`, and start the server with `HC_SOCKET` pointing to the socket of the
desired primary hc session
([First launch](quick-start.md#quick-start)). Obtain the endpoint from your hc configuration;
wherdr requires an explicit endpoint and never starts, installs, or scans directories for core
sessions. This avoids accidentally
selecting an inherited or unrelated agent session. The browser cannot choose the endpoint or issue arbitrary
RPC calls.

Extra herdr-core sessions on the same server are discovered automatically from the primary socket's
runtime directory. The scan keeps only user-owned Unix sockets resolving directly in that directory,
excludes holder sockets, proves each candidate with a bounded `hello`, and repeats about every ten
seconds; sessions join and drop independently. `HC_SOCKETS` / `wherdr --hc-sockets` remains an
operator-only supplement for sockets elsewhere. The old browser `hcSockets` setting is ignored.

Every session is a separate dimension rather than a pseudo-machine. A pane keeps its real machine and
carries its session name. Primary-session pane IDs are byte-identical to the single-session form;
secondary-session IDs add a stable session scope, so identical terminals in two sessions never collide.
Machines lists contain real machines only, merged by physical machine where core reports the host.
When several sessions have terminals, Home and the collapsed rail show session tabs (primary first,
then alphabetical) with the count of panes waiting for the person; empty non-primary sessions are hidden,
the strip scrolls sideways on narrow screens, and opening a pane by link, notification or search selects
its session. Alerts, Web Push, state broadcast and search use the all-session state.


`GET /api/core` checks the configured hc: protocol generation 1 and these methods,
in both advertised lists (`hello` and `rpc.discover`): `terminal.list`, `terminal.get`,
`terminal.run`, `terminal.read`, `terminal.attach`, `terminal.send`, `terminal.keys`,
`terminal.interrupt`, `terminal.put`, `terminal.kill`, `terminal.keep`, `events.subscribe`,
`machine.list`, `machine.add`, `machine.connect`, `machine.rename`, `machine.rm` and
`server.status` (`server/utils/core.ts`). A missing method is reported by name. Files,
transcripts and quotas of core machines also use `machine.exec`.

Only the API routes listed in `shared/coreRoutes.ts` answer; every other `/api/` route returns
"Unavailable with herdr-core". Worktrees, Git changes, model and effort pickers, Herdr sessions,
Herdr plugins, the setup guide and the one-tap update are v2 only.

## Inventory

Core mode uses the existing v2 home, workspace cards, tabs and agent screen.
A core poller reads `terminal.list` and `machine.list` and publishes changes through
the existing state WebSocket. The old Herdr poller and TUI
notifications are disabled. Network and passkey guards remain active; legacy
control routes are unavailable in core mode.

The home has one machine-bar item per machine (this core and each `machine.list`
entry, online or offline) with its counters. Terminals are placed like herdr-app
places them: by their `herdr.space` / `herdr.tab` labels, else by the tab of the
machine's `herdr-app` document whose layout holds them; the document (read only,
never written, read with a 5 s cache, which a core `doc` event clears, so a new herdr-app
layout shows at once) gives the space and tab names and the tab order. Terminals with no
such placement are grouped by machine and cwd, one tab and pane per terminal.
"+" in a space's tab row (or header) starts at once a terminal like the space's current one (same kind, same folder; "New tab…" in the tab menu opens the sheet to choose). The header map button lists the space's terminals to switch between. The new terminal carries that
space's `herdr.space`, a new `herdr.tab` and `herdr.seen=0`, so it also appears in
herdr-app. Terminals made from the "New" sheet get the space whose folder holds
their cwd, else a new one. A tab of one terminal not named in herdr-app's layout is renamed
through that terminal's `herdr.title`; closing a tab or a space kills each of its terminals.
**Split right**, **Split down** and **Split with agent…** start the new terminal with its tab's `herdr.space` / `herdr.tab` (from the labels or
the layout); a folder tab gets a wherdr-own `wherdr.tab` label on both terminals, which herdr-app
ignores; the new terminal also gets `wherdr.folder` (its source's folder), so a split started in
another folder (**Open in split** on a folder path) stays in the source's tab. The split layout is
wherdr's own: a tree per tab (leaves are core addresses) in the synced setting `tabSplits`, never
written to herdr-app's document; a pane missing from it goes at the bottom. Move and renaming a tab
named in the layout stay in herdr-app.
Each pane preserves its full core address behind a stable interface identifier.
Agent identity uses core's `agent` field when supplied, otherwise recognised
application/template/command names. Identity does not gate status: OSC 7501
Working and Blocked lift any program's workspace into Working or Your turn.
Idle and Done appear in Ready; absent or unrecognised status also appears in Ready (as in v2.5).
For online machines, the three home counters (your turn, working, ready) count the same rows as their headings, and the machine tabs count rows too. The Herdr sessions row is hidden; `/api/phone` and a read-only `GET /api/update` (no one-tap update) answer.
A state's time (an agent card's "since") is core's `status_ms`. Cores up to 0.1.22 leave
it empty for another machine's terminals in a subscription snapshot: wherdr then reads it
with `terminal.get`, and shows no time until it has one, never the time it connected.
A mixed workspace follows its most urgent terminal. On connection loss the last
inventory stays visible offline; subsequent polls reconcile it with core.

Opening a terminal attaches to it through `terminal.attach` on a framed connection,
one per viewer, so several viewers (phone, computer, herdr desktop) work at once.
A viewer attaches at its own screen size, which fits the terminal to it, so core paints
the screen at that width. When another viewer then sets its size, it follows that size
and shows a banner, and does not resize the terminal again until the user takes control:
typing in the terminal (or in the composer from the conversation view, never under the
terminal), a key of the keybar, or "Fit to this screen". A watching viewer that
reconnects by itself (sleep, network change) keeps watching. Taking control resizes the
terminal once, to the height left without the banner.
A watch-only viewer attaches at the terminal's current size.
The terminal's own answers to a program's queries (cursor position, colors, DECRQSS…)
are not typing: they never take control, and go as `AUTOMATIC_INPUT` when core's hello
and the attach both offer it (core 0.1.18+), so core does not count them as a draft and
later sends do not wait for it; an older core gets them as plain input, as before.
The browser returns credit after xterm has written each chunk (core's 256 KiB window
bounds the relay) and scrolls the history it received locally. In an Antigravity
(`agy`) pane, a program that erases the saved lines (`ESC[3J`, as agy does on a
SIGWINCH) does not wipe the scrollback xterm holds: the current screen first moves
into the scrollback, then clears. A shell's own `clear` keeps its earlier lines only
in an agy pane; other panes keep xterm's stock behavior (see [Terminal](terminal.md)).
The composer sends with `terminal.send` (never retried), Stop calls
`terminal.interrupt` and reports what core observed, keys use `terminal.keys`, and
closing a pane ends its program with `terminal.kill`. Controls that core does not support
yet are disabled or hidden.

Reference: [published 0.1.23 protocol](https://github.com/herdrdev/herdr-core/blob/v0.1.23/schema/README.md)
(0.1.23 is recommended; 0.1.16 to 0.1.22 still work, see the
[0.1.16 protocol](https://github.com/herdrdev/herdr-core/blob/v0.1.16/schema/README.md)).
Generation 1 and both advertised method lists must support the first v3 terminal
milestone; later additive versions are accepted. Newer features are detected from `hello`
and `rpc.discover`, never from the version number. Plain mode is used here;
terminal streams negotiate framed mode on their own connection. Probe connections close
after each reply and have a three-second deadline and a 16 MiB reply limit.

## Conversations

Claude Code, Codex, omp, Devin, Command Code, Antigravity, Cline, Hermes Agent, OpenCode, Kilo Code, Gemini CLI, Qwen Code and Pi terminals open in conversation mode, as in v2, with the same
conversation view, search, queued messages and quotas. The conversation file is found
the way v2 does for Herdr panes, from what core gives: `terminal.get` supplies the
foreground process and pid (Claude Code's `~/.claude/sessions/<pid>.json` names its
transcript), the process tree under the terminal's pid (`ps`, for an agent started by a
shell), the folder and the start time (Codex claims the rollout created right after its
terminal appeared). On a remote core machine the files are read with `machine.exec` on that
machine. A terminal that is not an agent shows only its terminal. Claude Code must keep
saving transcripts: a core started with an explicit `hc server start` from inside a Claude
Code session, or any core older than 0.1.23 started from one, inherits
`CLAUDE_CODE_CHILD_SESSION`, which turns saving off; start it from a plain shell. A core
0.1.23 started on demand (the first `hc` call while none runs) takes the login environment
instead.

A local Codex attached to the shared app-server (`~/.codex/app-server-control/`) is read
from that daemon's paginated history first, so an older thread selected there shows its
whole conversation. wherdr only reads (`thread/list`, `thread/read`, `thread/items/list`):
it never starts the daemon, resumes a thread or types in the terminal. The terminal title
must match exactly one thread name in the same folder; repeated names are not guessed. A
missing or ambiguous match, another folder, or a failed first read falls back to the
rollout lookup above. Once a terminal has read a daemon thread, a failed read keeps that
thread and its last known messages until the daemon recovers or the conversation changes.
Each read has 1.5 s, a whole request 3 s, and a refused connection is retried after 5 s.
An expired paging cursor reloads the conversation's end. Daemon image attachments are not
shown yet; remote machines keep the rollout reader.

Devin CLI (tested with 3000.11.234) is read store-first: its own
`sessions.db` (`~/.local/share/devin/cli/sessions.db`) holds every message as
it is written, while the ATIF transcript only lands when a turn ends. A small
python3 script on the machine running Devin walks the session's message chain
read-only (`?mode=ro`, `query_only`), with per-session bounded queries
guarded by the schema version recorded in the store — an unknown version is
never interpreted, the database is never copied and no table is scanned
whole. Locally the script is spawned; on a remote core machine it runs
through `machine.exec` there, bounded in bytes and time. When the store
cannot be read — missing database, no python3, unknown schema, unknown
session or a failed query — the saved ATIF-v1.7 files at
`~/.local/share/devin/cli/transcripts/<session>.json` answer unchanged (24
MiB maximum, transferred in chunks of at most 4 MiB so remote replies stay
below core's transport limit), and a switch between the two sources resets
the view once rather than mixing items. The reader
omp terminals are read too: the process's tty (`ps -o tty=`, on its machine) names omp's
`~/.omp/agent/terminal-sessions/<tty>` file, whose second line is the current session file.
omp creates that session file with its first reply, not when it starts, so a new omp's
Conversation reads "No conversation for this agent yet." until then (a missing file is looked
for again every second, where other agents' is kept 8 seconds). A tty is reused by the next
terminal and its file keeps the previous omp's session until the new omp rewrites it, a moment
after starting: a file older than the terminal is ignored, unless omp was started with
`-c`/`--continue`, `-r`/`--resume`, `--restore` or `--session`, which keep the file they find.
Where the tty cannot be read or has no such file, the conversation is the newest file in
omp's session folder for the terminal's folder, once it is no older than the terminal
(`--continue` / `--resume` take up an older one).

Devin CLI (tested with 3000.11.234) is read through its saved ATIF-v1.7 files at
`~/.local/share/devin/cli/transcripts/<session>.json` (24 MiB maximum, transferred
in chunks of at most 4 MiB so remote replies stay below core's transport limit). The reader
matches the process PID to `session_locks/<session>.lock` only when the lock is
strictly newer than a proven upper bound on process birth. Linux process metadata
provides that bound; if it is unavailable, the reader requires an explicit `-r <session>` / `--resume <session>` launch
argument from core's exact argv or Linux's NUL-separated process arguments. It never guesses from the folder or the newest transcript. Two agents
in the same folder are resolved independently. If a process has multiple matching
locks after an in-process `/resume`, or no session can be identified, use Terminal;
the conversation reader cannot resolve that case. Local `DEVIN_SESSIONS_DIR` and
`XDG_DATA_HOME` overrides are honored; remote machines use their home and the
default path. No database, hook or agent configuration is modified.
If a transcript exceeds 24 MiB, use Terminal; Conversation cannot read that checkpoint.

The store is what shows a turn in progress — the current prompt, tools and
reply appear as Devin writes them — and history Devin compacted out of the
transcript is recovered: the earlier thread is stitched back in behind a
"Conversation compacted" note. When the store cannot be read, ATIF's
once-per-turn checkpoints apply as before. A tool observation saved in a
later step invalidates older pages that held the call, so reloaded history
includes its result. Only inline image data is shown; image paths are never
opened. Model metadata comes from the same source as the page; model
pickers remain v2 only.

Command Code (`cmd`) conversations are Linux-only for now (machines without `/proc` answer `unavailable`, offering **View terminal**): on Linux, terminals open in the same conversation mode: wherdr reads its
Command Code (`cmd`) terminals open in the same conversation mode: wherdr reads its
project transcripts under `~/.commandcode/projects`, matching the header version 3
format inspected at 1.88.3 and, in one run, 1.88.4 — observed versions, not a live
check. Which file a pane displays follows a process-anchored rule: a candidate's own
header must record the process's exact cwd, or the exact launch arguments must name
it. Cmd's flags accept more — `-r`/`--resume` also takes a session name, `--session`
accepts a transcript path or a unique id prefix, `-c` continues the last session and
`--fork-session` forks one started with `-r`/`-c` — but only a full session id or an
absolute transcript path adds a candidate, and it never pins it.

Exact arguments reach the reader two ways: recorded at a root launch, or sampled live
from a non-root target while its argv still carries them — a retitled foreground
command normally shows nothing but `command-code`, and an exec'd Cmd keeps its
shell's pid and start time. The agent's own environment carries no session identity
either — the `COMMANDCODE_SESSION_ID` it sets belongs to the hook and tool children
it launches. Of the candidates the unique newest one persisted after a conservative
bound on the process's birth is shown — a recorded root launch's birth, or for any
other target the later of birth and its first observation as Cmd; that bound applies
even when sampled argv is exact. A session file already saved when that first
observation happens — or after a reader restart or eviction of the observed evidence —
waits for the next persisted write, not just the first assistant flush. Linux process
evidence backs the bound; without it, with a live Cmd peer in the process's own cwd,
or with an ambiguous newest file, the conversation stays unavailable (the pane offers
**View terminal**) rather than a guess. An interpreter is only a possible peer when
its command line cannot be read: with a readable one, a plain `node`, `bun` or `deno`
process is a proven other (`bun run dev`, `node --enable-source-maps server.js`), while
`command-code`, the package's entrypoint in argv or exe, or a preload of it make it a
peer. A process with no readable command line counts only when it shares the target's
cwd or an eligible header cwd — and one whose own cwd cannot be read blocks
conservatively, since nothing proves it irrelevant — while guessed launch arguments are
never subtracted. Ownership is re-collected after the file and header pass, so a target
lost, moved or reused between the two samples — or a failed refresh — answers
unavailable too; that census judges live peers, not who wrote a disk file: an exited
peer may still own the newest one.

A new process shows no conversation until its first persisted assistant write lands
(the project directory itself may exist from startup). An in-process `/clear` fixes
the new session id, drops the pane back to its untitled `⌘ Command Code · <dir> ·
<model>` and writes nothing to disk at once; checkpoint and metadata files can appear
at the next user message, but the transcript itself lands with the first assistant
flush — until then the prior eligible file is still shown. A resumed session writes
nothing at startup either: it appends to its old file on the next exchange and keeps
its title. A first reply also triggers auto-naming: the session's metadata file gains
a title one to four seconds later (the transcript gains no `session_info` record),
turning the pane's title into `⌘ <Title> · <model>` — display only, never selection
evidence, and an in-process session picker is not covered. What the disk holds is
what shows: a turn appears once Command Code has persisted it, and a reply still
being written arrives with its next flush. Only inline image data is shown, and
sending stays the normal Enter-key terminal send. For model or effort pickers, launch
shortcuts and permission prompts, use the Command Code terminal itself.

Reads are bounded: a 24 MiB logical window aligned to line starts and anchored on
what was already read (overlapping reads can transfer more than the window), remote
chunks of at most 4 MiB, watched-record prefixes of at most 64 KiB, a newest span of
at most 4 MiB, and caps of 4096 watched records and 64 files. The listing of the
project directories forks once per directory, never once per transcript: one `stat`
over a directory and all of its `*.jsonl` entries, NUL-framed and encoded by a single
`base64`, cached between windows while it is unchanged.

A whole-second timestamp's continuity is sampled, not proven byte-for-byte: instead
of a whole-file checksum, Command Code fingerprints the claimed prefix's head and
tail 64 KiB windows — one read of at most 128 KiB when they touch, two disjoint reads
otherwise — at most two reads and 128 KiB per fingerprint, and at most four reads and
256 KiB of fingerprint IO in a request that both captures and validates, on top of the
ordinary bounded reads (other agents keep the whole-file checksum). A rewrite
strictly between the sampled windows can evade the check, and opens are bound to the
observed generation, not yet to the validated header's device and inode — a same-user
rename or symlink swap after validation can still serve other bytes, so this is not
a hostile-user guarantee. The projects root, each project directory and each
transcript file itself may not be a symlink; an ordinary `~/.commandcode` ancestor
link is fine. Once a token's state has settled, an unchanged poll re-reads no
transcript body or fingerprint bytes; the lookup's own census, header and metadata
checks still run.

OpenCode terminals open in the same conversation mode, **read-only**: the pane's
session comes from the service the foreground `opencode` process really has, not
from a label or the newest session. A bounded `/proc` census over `machine.exec`
reports every live opencode-shaped process with its generation, cwd and a
conservative birth bound; the target is the reported foreground pid, or the
terminal's root pid when its recorded launch argv proves an opencode launch — a
child opencode (run inside a shell pane) qualifies only once the census has
observed its generation as opencode. The machine's OpenCode service (its
`service.json` discovery) is then asked, through the same bounded helpers the
snapshot reads use, for the sessions of exactly that working directory: the
unique most recently updated row whose update stamp is at or after the birth
bound answers. No session, an incomplete scan, a live opencode peer in the same
cwd (or one whose cwd cannot be read), a tie, or a failed discovery or catalog
all stay unavailable — the pane keeps its terminal view rather than guess. The
session read itself is fingerprint-verified end to end (server generation, page
and metadata), a transport failure keeps the shown view instead of clearing it,
and a proven-absent session clears it at once. The one whitelisted write is
a session-scoped model switch: `PATCH /api/session/<id>` with a fixed
`{model:{id,providerID,variant}}` body, re-read for verification. Sends,
queued messages, permissions and shell actions stay with the OpenCode
terminal.

Antigravity CLI (`agy`, tested with 1.5.8) is read through its saved
conversations at `~/.gemini/antigravity-cli/conversations/<uuid>.db` (SQLite,
WAL mode; locally it is opened in place, read-only, only while agy holds both
`-wal` and `-shm` sidecars — a read-only open creates them otherwise and would
leave them in agy's folder. Otherwise the database and its `-wal` sidecar are
copied to a snapshot before `node:sqlite` opens them, so remote machines read a
consistent view through `machine.exec`, and 256 MiB is the snapshot limit). A remote conversation keeps
one local base copy between reads: the main file ships over again only when
its own identity moves, a WAL still under the same 32-byte header ships only
its grown tail and is appended to the kept copy — but only after the last
frame that copy holds is re-read unchanged, since a rewound savepoint can
rewrite a spilled frame's header in place inside one generation; a restart or
a stale kept frame rewrites the file once. A copy that ends mid-frame is cut
back to the last whole frame (a frame's 24-byte header and its page are
separate writes), so a partial frame is never trusted across reads — and both
files are stat'ed fresh after the copy so a move under it retries rather than
opening a torn pair.
A WAL-mode checkpoint rewrites changed database pages: remote machines ask for
1 MiB block checksums in one POSIX `dd`/`cksum` exec, fetch only the changed blocks,
and verify size, SQLite header and block checksums — falling back to a full copy
when the tools are unavailable or verification fails. Kept
copies live in the system temp dir under `wherdr-agy-<pid>-*` (often tmpfs, up
to 256 MiB each), and the cache is sized so a few viewed panes do not thrash
while staying under a shared 512 MiB byte budget across machines and trimming
concurrent reads back to the limit on completion: startup, periodic
sweeps and shutdown remove the folders whose process no longer runs or belongs
to the exiting server (another live server's copies and pid-less folders stay
untouched), and a pane that goes takes its copy with it. Step
payloads are protobuf blobs decoded by a small bounds-checked reader
(`server/utils/agyProtobuf.ts`).
The session is resolved fail-closed from what the `agy` process holds open —
`conversations/<uuid>.db`, its WAL/SHM sidecars or `presence/<uuid>.lock` —
checked on Linux through `/proc/<pid>/fd` and elsewhere through `lsof`, then the
exact `--conversation <uuid>` launch argument, then nothing: a descriptor set
naming two conversations resolves to nothing rather than a wrong conversation,
and the `conversation_summaries.db` index is never used (a relaunched `agy` in
the same folder would show its previous conversation until the new one is
written). Local `ANTIGRAVITY_APP_DATA_DIR` is honored; remote machines use their home and the
default path. Checkpoints and internal system steps are not rendered; a tool
result stored in a later step invalidates the pages that held the call, and
model metadata comes from `gen_metadata`. `node:sqlite` needs Node 22.13 or
later and is loaded only when an Antigravity conversation is read: on an older
Node the pane stays in Terminal mode (Conversation unavailable), and no other
agent loads or warns about it.

Cline CLI (`cline`, tested with 3.0.74) terminals open on their saved session: the
manifest `~/.cline/data/sessions/<id>/<id>.json` (pid, start time, folder, model) and
the conversation `sessions/<id>/<id>.messages.json`, one JSON document rewritten whole
on every update, cached on size and mtime so an unchanged file is never parsed again.
`--data-dir` in the launch arguments, or `CLINE_DATA_DIR` / `CLINE_SESSION_DATA_DIR`
on the machine itself — wherdr's own environment, never the pane's, nor its
`/proc/<pid>/environ` — moves the store; `--id <id>` names a resumed session. With the
local backend (`--yolo` or `--data-dir`) the manifest's pid is the engine `.cline`
process under the pane's `node …/bin/cline`, and that PID decides; with the hub
backend (`cline -i` alone) it is the user's shared hub daemon, so the pane's folder
and a session started at or after the process start decide, newest first. A folder
with no manifest, an unknown `--id` or no match leaves the pane in Terminal mode
rather than showing another conversation. User texts lose Cline's
`<user_input …>` wrapper, tool calls are paired with their results, and a call the
user denied or one cancelled before it ran (a hook) shows as failed. The screen is
read too: the field is `❯ Ask anything...` between rules above a footer that names
the model and the auto-approve state, a braille spinner while a turn runs, and a
permission box (`Approve tool call?`, its tool, `[y] Approve` / `[n] Deny`) answered
with its own letters rather than a cursor.

Hermes Agent (`hermes`, NousResearch/hermes-agent) is read from its profile's
`state.db` (SQLite, WAL), built from Hermes' source (v0.23.2, schema 33) and
**not yet tested with a real Hermes**: feedback welcome on
[issue #48](https://github.com/afloury/wherdr/issues/48). The session is the
one the pane shows, never a guess: the TUI's active-session file (named in its
Node process's environment, Linux only), else the session id on the classic
CLI's bottom bar (a bar cut off by a narrow pane gives none). The profile comes
from `-p`/`--profile`, `HERMES_HOME` or `active_profile`, as Hermes resolves
it. Messages are read across compression and `/reset` segments, with rewound
turns and model-only summaries hidden. The database is never written and never
gets sidecars: it opens read-only in place only while Hermes' gateway holds
`-wal` and `-shm`, otherwise with `immutable=1`. Locally through `node:sqlite`
(Node 22.13 or later); on another machine the same read runs there through
Hermes' own Python, without copying the database.

OpenCode (`opencode`, tested with 1.19.6 to 2.6.6) opens in Conversation view on the local
machine and on another core machine. A machine where no OpenCode binary is
found (for 2.x, or no `python3`) says *Conversation unavailable for this
agent* with *View terminal*, and is asked again at most every 8 seconds. Its sessions live in one SQLite file for every
project (`$XDG_DATA_HOME/opencode/opencode.db`, or `OPENCODE_DB`), and no file
names the session of a process, so the terminal's session is picked, read-only,
by `server/utils/opencodeSessions.ts`, never by a guess: the session `-s`
names; with `-c`, the newest root session of the folder; else the one root
session of the folder created since the terminal started, or the one among them
whose title matches the terminal title (`OC | <title>`, cut past 40 characters;
`OpenCode` while untitled). A session switched in place (`/new`, `/sessions`)
is followed only through a title that names exactly one root session of the
folder. Two untitled sessions in one folder give none. The database opens as
Hermes' does: in place while OpenCode holds its sidecars, otherwise with
`immutable=1`, never copied. `server/utils/opencodeTranscripts.ts` reads the
session's `message` rows and their `part` rows in one statement (OpenCode 2.x:
`session_message` and `session_part`, or the parts inline before 2.4.6, for a
session in `session_v2`; a database upgraded from 1.x keeps its older
sessions in the 1.x tables, read from there): text,
reasoning (folded), tool calls with their output or error (a `question` tool
with its answers), compaction and an assistant error as a
notice; one page step per message. The session's own row count and last
update say whether it changed, so other OpenCode sessions writing to the same
file do not cause a re-read. The default database path is used
(`~/.local/share/opencode/opencode.db`); `OPENCODE_DB` or `XDG_DATA_HOME` set
only for the OpenCode process are not followed yet. On another machine the
same session is read by OpenCode's own binary through `machine.exec`
(`opencode db "<SELECT>" --format json`; no `sqlite3` or Python needed): the
pane process's executable (`/proc/<pid>/exe`), else `opencode` on `PATH` or in
`~/.opencode/bin`. That opens the database as every OpenCode start does (its
migrations and a passive WAL checkpoint), so it is not a pure read. OpenCode
2.x has no `opencode db`: there the machine's `python3` runs the same queries
on the database read-only, opened as the local read opens it. Messages
and parts are read in pages after a `rowid` cursor, each up to 1.5 MiB of data
so every reply stays under the 4 MiB exec limit; a part over 64 KiB keeps only
what the view shows, cut where the local read cuts it. A database and WAL
whose size and modification time have not moved since a read made at least
1.5 s after they were first seen spare starting OpenCode again (a later write
within a whole-second mtime would not show in them).

Alfred or a project's coordinator on OpenCode starts as
`opencode [-m <provider/model>] [-c] --prompt '<first message>'`, with
`OPENCODE_DISABLE_AUTOUPDATE=1`: its first message on the command line, `-c` to take up
the last session of its own folder (a resume types any message once it is ready). A
project's coordinator also gets `OPENCODE_PERMISSION` with `edit` denied (OpenCode then
offers no edit or write tool; its shell can still write) and its repository allowed as an
`external_directory`, so reading it asks nothing; a plain folder keeps edits. The New
sheet's OpenCode takes `-c` for *Resume the last conversation* and its first message as
`--prompt`.

Kilo Code (`kilo`, an OpenCode fork; read from the 7.11.3 source, not yet run against a real
model) goes through the same code with its renames: its sessions in
`~/.local/share/kilo/kilo.db` (OpenCode 1.x's tables), read remotely by `kilo db`; its
terminal title `Kilo CLI | <title>` (cut to 37 characters plus `...`, after a status icon
when `title_icon` is set) to tell sessions apart; its npm install's process `.kilo` as well
as `kilo`. Its questions and permissions are read like OpenCode's (from the screen, or from
the local API of a Kilo wherdr started). Alfred or a project's coordinator on Kilo starts as
`kilo [-m <provider/model>] [-c] --prompt '<first message>'` with `KILO_DISABLE_AUTOUPDATE=1`,
`KILO_NO_DAEMON=1` (a running `kilo daemon` would otherwise serve it, without this
environment) and, for a project, `KILO_PERMISSION` with `edit` denied, as OpenCode. The New
sheet's Kilo takes `-c` and `--prompt` too.

Alfred or a project's coordinator on Gemini CLI starts as
`gemini [-m <model>] [--include-directories <repo> --policy <folder>/.gemini/wherdr-policy.toml [--policy ~/.gemini/policies]] [-r latest] -i '<first message>'`:
its first message with `-i` (it stays interactive), `-r latest` to take up the newest
session of its own folder (a resume types any message once it is ready). The policy file
denies its `write_file` and `replace` tools for a project's coordinator (its shell can
still write; a plain folder keeps them). A `--policy` replaces your own policies folder, so
`~/.gemini/policies` (under `GEMINI_CLI_HOME` when set) is passed again when it exists on
the coordinator's machine: your own rules still apply. `GEMINI_CLI_TRUSTED_FOLDERS_PATH` points at
`.gemini/trusted.json` in its folder, which trusts that folder and the repository for this
process only, so no trust dialog shows (an older Gemini that ignores it gets its folder
dialog answered, as Claude's and Codex's are); `.gemini/settings.json` there turns its
self-update off. The New sheet's Gemini takes `-r latest` for *Resume the last conversation*.

An OpenCode started by hand has no API port, so its questions and permission
requests are read from its screen (`parseOpencodePrompt`). A single question
with one answer becomes a choices card, each option answered by its digit key
(OpenCode draws no cursor glyph, so the cursor never matters); its *Type your
own answer* opens OpenCode's field, then sends the text. Several questions at
once, checkboxes, or an answer field already open stay in the terminal. A
permission (`△ Permission required`) offers **Allow once** and **Reject**.
Reject is Esc. Allow once is Enter on the selected button, and the selection
only shows in color: the card appears, and Allow once is sent, only while the
colored screen shows *Allow once* still selected. A selection moved in the
terminal, *Allow always* (which asks to confirm), a subagent's reason box after
Reject, or any other layout leaves the prompt to the terminal, never a wrong key.

An OpenCode that wherdr started as a task worker or reviewer has its local API
(its own port and password, kept in the server's memory only, never sent to the
app). While its screen shows a question or a permission request, wherdr asks the
API for the request itself (`GET /question`, `GET /permission`) and shows it as
the card, whatever the screen shows of it: a single question with one answer,
its options and *Type your own answer*; a permission, **Allow once**, **Allow
always** and **Reject** (no confirm box: the API takes the reply directly). The
card answers through `POST /question/:id/reply` and `POST /permission/:id/reply`,
to the request it was made for only (a request already answered is refused,
never another one), and no key reaches the terminal. A task's one-tap allow or
deny replies the same way to the permission request its wait shows (the engine
keeps that request's id, and follows a newer one), never to another one: a
request gone since then is refused. Several questions,
checkboxes, an API that does not answer, or a wherdr restart (the password is
gone) fall back to the screen as for one started by hand.

GitHub Copilot CLI (`copilot`) is being added in steps. It opens in
Conversation view, on this machine and on another one, its questions and
permissions as cards. Its process is recognised as the `copilot` binary or the
npm package's node loader (`node …/bin/copilot`, also past node flags), never
`gh copilot` itself. Each session is one folder,
`~/.copilot/session-state/<id>/` (`$COPILOT_HOME/session-state` when set),
holding `workspace.yaml` (its `cwd` and `created_at`) and the event log
`events.jsonl`. `server/utils/copilotSessions.ts` picks the terminal's session,
read-only and never by a guess: the one `--session-id <id>` names, or
`--resume <id>` (also a unique prefix of an id); else the session the pane
reported to herdr; with `--continue`, the one older session of the folder
written since the terminal started; with a bare `--resume` (its picker), the
one older session, from any folder, written since then; else the one session
of the terminal's folder created within 15 seconds of its start. Two such
sessions (two Copilots started together in one folder) give none, and a
session created later (`/clear`, `/resume` inside Copilot) is not followed yet.
A `COPILOT_HOME` set only in Copilot's own environment is not followed yet.
`server/utils/copilotTranscripts.ts` reads the session's `events.jsonl`
incrementally, as Gemini's: prompts, replies with their reasoning, tool calls
with their results (an edit's diff over its short result; Copilot's
`report_intent` left out), a tool the user ran without the model, errors and
warnings, paging, search and the model badge (the last reply's model, else the
one chosen). Streaming events are never written, a sub-agent's own events are
left out (its `task` call shows), and a log rewritten by a rewind or a
truncation (also to the same size or larger) is read again from its start: a
checksum of everything read so far, taken on the machine that holds the file,
must still match before reading on, and is checked at each read when the
machine gives modification times in whole seconds only. A
long session that rolled over to a numbered journal shows from its latest file
only. The event shapes come from the `@github/copilot-sdk` types, not yet from a
real Copilot log.
Its screens are read by `parseCopilotPrompt` (checked on screens of a real 1.0.129
run, offline against a local model): a permission or the folder trust is a box at
the bottom of the screen with numbered options (a long one wrapped under its
number), its detail the shell command and the intention above it, the file with
its `+N -N` and diff, or the folder; an `ask_user` form (*Copilot needs
information.*, between rules) gives its message and the field asked for (kept in the question: a text field's card shows no tabs), its tabs (several fields, the
one shown in brackets), unnumbered options, checkboxes (`•`/`✓`) toggled with
Space and a *Confirm* card for its Enter, *Other* as *Type your answer* (the
cursor moves there and the text goes to the field it opens, Enter sends) and a
text field as that answer alone. Its input (`❯` between rules, its footer below)
is recognised, so an idle pane does not open the terminal window; any other
layout stays in the terminal. Copilot writes `permission.requested` to its log
but not an `ask_user` request: the cards come from the screen only.
A task's worker or reviewer can run on Copilot ([Worker and reviewer
agents](project-management.md#worker-and-reviewer-agents)); its launch line pins
the session with `--session-id`, which the rules above read first.
Alfred or a project's coordinator on Copilot starts as `copilot [--model <model>]
[--add-dir <repository>] [--deny-tool 'write(<repository>/**)'] [--resume=<id>] -i
'<first message>'`, with `COPILOT_AUTO_UPDATE=false` and `COPILOT_TELEMETRY_DISABLED=true`
but without a worker's allow-all: you answer its prompts, its folder trust the first time.
The deny rule (a project's coordinator only; a workspace's root covers its members) wins
over every allow, so its `create` and `edit` tools are refused in the repository; its own
folder and its shell still write (checked on 1.0.129 against a local model). A resume takes
up the newest session whose `workspace.yaml` names the coordinator's folder (by its
`events.jsonl`'s last write), found on its machine, else starts a new one: Copilot's own
`--continue` falls back to another folder's session. Copilot reads `AGENTS.md` itself. The
New sheet's Copilot resumes with `--continue`. Typing `/` in a Copilot field lists its
skills (`copilot skill list --json`, no model call; every skill is a `/<name>` command),
then its common built-ins.

Gemini CLI (`gemini`) opens in Conversation view, on this machine and on
another one. Its process is recognised also as the node child it relaunches
(`node --max-old-space-size=N …/bin/gemini`). Each session is one JSONL file,
`~/.gemini/tmp/<project>/chats/session-<time>-<id>.jsonl` (`$GEMINI_CLI_HOME/.gemini`
when set), written from the TUI's start; the folder is the one
`~/.gemini/projects.json` gives the terminal's folder, else the one whose
`.project_root` names it. `server/utils/geminiSessions.ts` picks the terminal's
file, read-only and never by a guess: the one `--session-id` or `-r <id>` names;
with `-r latest`, the one older session written since the terminal started (or,
with none, the newest); else the session created since the terminal started.
Sessions created since then (one per `/clear`) are followed only while each one
was left before the next began: two at work at once give none, nor do two
created within two seconds of the start without a `--session-id` (two Geminis
started together in one folder), and `-r <n>` gives none. A session switched
to with `/resume` is not followed yet, and a Gemini started later in the same
folder, while the first one sits idle, reads as a `/clear`.
`server/utils/geminiTranscripts.ts` reads the file the way Gemini replays it:
a message appended again with the same id replaces the earlier one in its place,
`$rewindTo` drops a message and those after it, `$patch` edits, removes or
reorders messages. Only the bytes appended since the last read are read, in
2 MiB chunks (one reply each from another machine), and a shrunk or replaced
file is read again. The view shows your messages (not the hidden
`<session_context>` one, nor those Gemini's own list hides), the replies with
their thoughts folded, each tool call with its result (an edit's diff, a
shell command's output) and Gemini's notices, with paging, search and the
model; a session over 64 MB is not read, and a `GEMINI_CLI_HOME` set only in
Gemini's own environment is not followed yet.
A task's Gemini worker or reviewer is started with `--session-id` (and taken up
again with `--resume <id>`), so its conversation is always the one it names
([Worker and reviewer agents](project-management.md#worker-and-reviewer-agents)).

Gemini's question, permission and folder-trust boxes become Your turn cards
(`parseGeminiPrompt` in `server/utils/choices.ts`), answered with digit keys, which do not
depend on where its `●` cursor stands. An `ask_user` question shows every option with its
description, also those its scrolled list hides, from the pending call in the session file
(the last copy of the message, its call still `scheduled`), and its last option, *Enter a
custom value*, takes your own words. A checkbox question toggles with digits and ends on
*Done* (↓ from the cursor, then Enter); several questions show their tabs, then the
*Review* page is submitted with Enter. A permission offers *Allow once* (1), *Allow for
this session* (2) and *No, suggest changes* (its digit), with the command the pending call
names; *Modify with external editor* stays in the terminal. The folder trust question
offers its three answers. A box laid out otherwise (a text question, no legend) stays in
the terminal.

Qwen Code (`qwen`, a node script) opens in Conversation view, on this machine and on
another one. A session is one JSONL file,
`~/.qwen/projects/<folder, each non-alphanumeric character as ->/chats/<id>.jsonl`
(`$QWEN_HOME` when set), written from the first message. The process names its
session itself, and `server/utils/qwenSessions.ts` reads that, never a guess:
`~/.qwen/sessions/<pid>.json` (its id and project root, rewritten on `/clear` and
`/resume`), else the newest `<id>.runtime.json` beside the chats that the same pid
wrote since the process started (Qwen never deletes these), else the id
`--session-id` or `-r <id>` names. A claim written before the process started is
another process's. `server/utils/qwenTranscripts.ts` reads only the appended bytes,
in 2 MiB chunks, as Gemini's: a record whose uuid comes again adds its parts, and
the conversation is the branch from the last conversation record up through
`parentUuid`, so a retried turn drops the old one. The view shows your messages,
the replies with their thoughts folded, each tool call with its result (an edit's
diff, a shell command's output), paging, search and the model; Qwen's input box
is recognised, so an idle pane does not open the terminal window. Its questions and
permissions are not Gemini's boxes but Claude-style numbered lists (`›`/`❯` cursor), read by
`parseQwenPrompt` (checked on screens of a real 0.32.0 run): a permission's tool, description and
command or diff from the lines under its `? <Tool> …` title; a question's tabs, its last
option *Type something...* typed in place, checkboxes (box before the number) toggled with
Space and a *Confirm* card for its Enter, and the last step's answers under *Submit answers*.
Alfred or a project's coordinator on Qwen starts as `qwen [-m <model>] [--include-directories
<repository>] [--exclude-tools write_file,edit,notebook_edit] [-c] -i '<first message>'` (the
tools turned off for a project's coordinator, `-c` its folder's newest session), with
`QWEN_CODE_SKIP_UPDATE_CHECK_ONCE=true` and wherdr's no-update `.qwen/settings.json` in its
folder; the New sheet's Qwen takes `-c` too. Not yet: `QWEN_HOME` or `QWEN_RUNTIME_DIR` set
only in Qwen's own environment or settings.

Pi (`pi`, `pi-coding-agent`) is read on `herdr-core` from its tree-branched JSONL sessions under `~/.pi/agent/sessions/<encoded-cwd>/` (or `--agent-dir` / `--session-dir` and `/proc/<pid>/environ` allowlisted exclusively to `PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR`). Session matching checks the running `pi` process (including `MainThread` and ancestor shell wrappers) for `--no-session`, `--session`, `--session-id`, and `-c`/`--continue`/`-r`/`--resume`, never guessing past the creation-time slack when no resume flag is present. Transcript reads follow the `id`/`parentId` tree to the latest leaf via an incremental branch index so abandoned branches never leak into messages, search, model, or pending tools, and `compaction` / `branch_summary` entries render as conversation notices. Settings, keys, prompts (`auth.json`, `models.json`, `settings.json`, `prompts/`), and `~/.omp/agent/blobs/` are never accessed; live `pi` panes open in Conversation view with a read-only model status badge and serialized prompt input.

Text left unsent in Claude Code's own input box (a draft or paste never submitted, or the
prompt Claude puts back after an interrupt) shows at the end of the conversation as
**Not sent** once it has stayed unchanged for two seconds and the colored screen (the first
paint of a passive `terminal.attach`) confirms it is typed text, not Claude's gray suggestion. Its photos show above it as on a sent
message (thumbnails for those wherdr sent, an image tile for each other `[Image #N]`), with **Send now** (Enter, pressed
again every ~1 s while the box still holds that text alone, then a check that the box emptied and a turn started) and **Clear**. When Claude's queue offers
"ctrl+enter to send now", the conversation offers **Send now** too (ctrl+enter, then a check
that Claude took its queue), under the queued message it sends: a note wherdr typed itself (a
card's outcome, a wake) shows there as its tagged row, marked *sent when it finishes*. Each action re-reads the screen first and refuses a box that
changed (`server/utils/coreDraft.ts`). **Send now** spins and disables the row's buttons from
the tap until the message leaves the screen; a failure says why under it (*Not sent: … Try
again*). One action runs at a time per terminal: the same one asked again, from a second tap
or device, joins the one in flight, so a message is never sent twice.
A message sent from wherdr that Claude left in that box (a photo message is pasted, and
Claude may keep a paste there; a large photo is read and resized before its `[Image #N]`
shows, and an Enter pressed before that is lost; after a long idle, Claude may also ignore
Enter for a few seconds with the placeholder already shown) is submitted by wherdr. After
every send to Claude, idle or busy, whatever core reports, wherdr looks at the box: empty,
the message was taken (but an empty box with *Pasting…* under it is Claude still reading
the photos, several seconds for three large ones: wherdr keeps waiting). An empty box only
counts on a screen drawn again since the send: a Claude reading nothing (stalled after an
idle, a loaded machine) shows the same screen, and a second message typed behind the first
would reach it in the same read, as one message. Nothing is typed when that screen cannot be
read first. When the screen stays unchanged for those 18 seconds (or the send got no answer),
the next message waits for Claude to draw again, and is refused (**Not sent**,
with Retry) if it does not in time. A screen with no box at all (a picker or full-screen menu
such as `/resume`, `/model` or `/config`) is never an empty box: nothing is typed into its
search, the send is refused with *Claude is showing a menu: close it, then send again.*, and
after a send a vanished box never counts as taken, unless the message was a slash command
(it opened that menu itself). Otherwise wherdr waits up to 18 seconds from the paste for the box to hold that
message alone, each photo as its placeholder (Claude draws the placeholders before the
text; only their count is compared), presses Enter, and presses it again while the
message is still there (up to ten times over about 16 seconds). A message with photos ends
with a lone `\` on its last line: core presses Enter right after its paste, and Claude,
before it has turned a photo path into `[Image #N]`, would submit the path as plain text;
`\` + Enter is a new line in Claude, so the message waits in the box for wherdr's Enter.
Only when the box keeps the paste as it is: Claude collapses a paste of 3 line breaks or
more, or over 800 characters (counted once it took out the photos it could read), into
`[Pasted text #N +K lines]` (or `[Pasted text #N]`), and a `\` there would sit inside it,
hold no Enter and reach Claude; such a message is sent without it. A stand-in counts as the
message when its line count fits it (its text lines, plus the photos missing from its
`[Image #N]` tags), also for a one-line text, with or without photos.
Claude Code checks and reads a pasted photo path within one second, or keeps it as typed text
for good (after an idle, on a loaded machine): a message whose photo shows as its path is
cleared and pasted once more, only once its field is seen empty; a field that does not empty,
or can no longer be read, after that clear refuses the send (**Not sent**, with Retry for the
whole message), never submitting part of it. A multi-line message shows in the box as
`[Pasted text #N +K lines]`, its photo paths hidden inside: a photo missing from the
`[Image #N]` tags before it is such a path, and is pasted once more the same way. When the
stand-in also hides the `\` (missed photos made a short text long enough to collapse), the
message is pasted once more without it, at once, and goes with its paths if Claude misses
them again.
The 18 seconds count from the first paste, clears and the second paste included: the message
is pasted again only with 6 seconds still left, otherwise it goes as it is at once.
A photo still shown as its path after that, or when the wait ends, is never left there: wherdr takes the
`\` out (Backspace, only while the box ends with it), presses Enter, and the message goes
with its path, which the agent can still open (also a path wider than the box, which Claude
draws over two lines); this leaves one line in the server log (the
wait's duration and the sizes, never the text). A box that never holds the message alone
when the wait ends (part of it, or other text) gets no Enter: the send is refused, so the
message reads **Not sent** with Retry, and that text shows with **Send now** / **Clear**. The whole send (paste, wait, Enters) runs
on the server: switching conversation, closing the page or a phone going to sleep never
stops it. Meanwhile a photo message reads **Sending… adding the photo**, also on another device
or after a reload (the server marks the terminal as sending, with the message), never **Not sent**, and
**Send now** / **Clear** are not offered; the box's text shows as the user's own message, never as
Claude's `[Pasted text #N]` stand-in, also once the send is over and the message is still there. Every change (sending, sent, refused) reaches the open
conversation at once, without leaving it.
A message reading **Not sent** survives a page reload, with its Retry; one still reading
**Sending…** when the page reloaded may have been typed, so it comes back into the message
field to check, never sent again by itself, unless the conversation already shows it. Only
the tab that was sending it takes it back after its own reload: another open tab (a duplicated one included) leaves it alone
(a tab closed mid-send leaves it to the next tab opened after about 20 s). A
**Not sent** or **Sending…** message found in the conversation (a user message from about 10 s
before it on, same text, same photos, as paths, or as the images Claude made of them when the server confirmed it typed that very send) was
delivered: its record is deleted on the device, in every tab, so it never comes back as
**Not sent** once the conversation has moved past it. A **Not sent** message still there a day
after its send, no longer checkable against the conversation, goes. A message typed whose Enter then failed (machine
unreachable) is never **Not sent** with Retry: the text is already in the terminal, a toast
says to check it.
The server remembers each message it typed (the app's id for it and text hashes, three
days, at most 500, kept across a wherdr restart in `delivered.json` of its data folder). The pane
state lists those ids, so a **Not sent** record of a message that did go is dropped on every
device, also in a conversation never opened again. A retry with the same id, terminal and text
is answered as sent while its receipt is kept. While the send is in progress, a matching retry
gets that send's own answer. The server notes each send on disk just before its paste and
records it as sent once it succeeds. One that fails after the paste, or that a wherdr restart
interrupts, may be in the terminal: its retry is refused with "check the terminal before sending
again", never typed a second time. When
only the answer was lost (the network, no answer in 120 s, a proxy's 502/503/504 or an answer
that is not JSON while wherdr restarts), the app first asks the server for that message's receipt:
typed, it shows as sent; otherwise the bubble reads **Not confirmed** with Retry instead of **Not sent**.
A **Not confirmed** message goes once the conversation shows it, a photo Claude turned into an
image included (also when the server pasted it but could not confirm the send, for a line written while that send ran). A new message with uploads or 200 characters or more whose
text matches one typed there in the last three days is refused: its bubble reads **Already sent
at HH:MM** with **Send anyway** and **Cancel** (Cancel puts it back in the field). Short repeats
(*yes*, *continue*) always go. A message a Stop took back into the field, or one still in
Claude's box after every Enter, keeps no receipt: sending it again is no repeat.
A message whose photo still reached Claude as its path is shown as sent, its photo as a
photo, and leaves one line in the server log (photo count and text size, never the text). This also holds for a
message sent while Claude works or ends its turn: Enter then puts it in Claude's own queue.
Enter is only pressed on a box that holds that message alone, so it is never sent twice. A
send that needed more than one Enter, or stayed in the box, leaves one line in the server
log (terminal and Enter count; when it failed, the sizes of what the box held and of what
was expected: characters, images, lines, never the text). A send in progress is noted in
`data/submitting.json` until it ends: if wherdr restarts meanwhile (an update), it resumes
it at startup, the same way and only on a box that holds that message alone.
A message another terminal sent with `hc send` (wrapped in `<hc from="…">`, whatever its other attributes) is another
agent's, not yours: it shows without that wrapper as an *Agent message* notice that names its sender, its photos as
photos ([Notices](conversation.md#settings)). Text of yours that quotes such a wrapper, and a wrapper that is broken or
names no terminal, show as written. Only the display changes: the agent gets the message as it was sent.
A message only tells what wherdr knows: from the tap until it is in the agent's transcript,
its bubble reads **Sending…** with a small turning loader, whatever the send answered or the
screen shows, also on another device or after a reload (the server marks the terminal as
sending while it submits a message, text or photos); it never claims the agent read it.
Held in Claude's own queue, it reads **Queued by Claude · sent when it finishes**. Waiting
messages show in the order they were sent, the oldest on top, whether wherdr or Claude's own
queue lists them. Once in
the transcript, the transcript's own message replaces it. Only once the server is done
(its Enters over) and the message is still in the box does its bubble read **Not sent yet ·
waiting in the agent's input** (the box's **Not sent — still in Claude's input**, with
**Send now** / **Clear**), never while the server still tries; and the box's own bubble is not shown
twice: the box is matched to the message by its text alone, whitespace, `[Image #N]`
placeholders and photo paths left out, since the box may show fewer placeholders than the
message has photos, or a photo still as its path. A new message is never typed into a box that holds text: Claude would submit both
as one message. The send is refused ("Not sent", with Retry): send or clear that text
first (`server/utils/coreInput.ts`).

### Read a message's delivery outcome

Use `GET /api/delivery?pane_id=<pane_id>&client_id=<client_id>` under the same network,
origin and session guard as the other agent routes. Supply the pane ID from
`/api/state` and the ID used with `POST /api/prompt` or text plus Enter in `POST /api/input`.
A client ID is `w-` followed by 1–32 lowercase letters or digits. The read has no
side effects on the terminal and returns no message text.

| `delivery` | Evidence for this pane and client ID |
| --- | --- |
| `sent` | The native send completed successfully and its receipt is still retained. A matching already-delivered retry reads the same receipt. |
| `pending` | Wherdr is handling the send in this process. It may still be waiting for the terminal's writer slot. |
| `queued` | The message is held by wherdr while Codex starts or updates. |
| `unknown` | There is no current confirmation. This includes an unresolved or different pane, an unseen held send, a timeout without a receipt, an unused ID, and an expired or evicted receipt. |

When present, `observed_at` is a Unix timestamp in milliseconds for the receipt,
the start of handling the send, or the queue entry, respectively. The response
always includes `reply: "unknown"`. A successful send records native input
delivery evidence. The terminal's current status, its turn transitions, and
messages in its transcript can reflect other writers or other requests, so the
read contains no correlated turn status or reply.

Generate a fresh ID per message and retry with the same terminal and exact text.
A client ID supplied to `POST /api/prompt`, or to `POST /api/input` with text and
`keys: ["enter"]`, must have that same form. A malformed one (`""`, a wrong prefix,
capitals, other characters, more than 32 characters, or a value that is not a string)
is refused with HTTP 400 and `{ "code": "bad_delivery", "error": "The client ID must
be w- followed by 1–32 lowercase letters or digits, or left out" }`, the code and
status `GET /api/delivery` also uses, before wherdr notes the message, holds it or
types anything, so it is never sent as if it had no ID. The refusal records no
receipt and reserves nothing. Leaving `client_id` out, or sending `null`, keeps
the legacy send: no receipt and no retry protection, so two submissions are
typed twice, and no repeat check against earlier sends, except that a message
held while Codex installs or updates still refuses a repeated long or upload
message (`already_sent`) as before. With or without an ID, a message whose text
already waits there for Codex, short ones included, is refused (`already_sent`,
with the time it was held) unless sent with `force`. Key-only calls to
`POST /api/input` ignore `client_id`. While wherdr knows an ID through a receipt, active request, or held entry,
reusing it for another terminal or text returns `delivery_conflict`. A retry with
the ID and text of a receipt is answered as sent before the pane is looked up,
even if the terminal has closed or moved since. Older receipts
compare text after trimming surrounding whitespace because that is what they
stored. Paste ranges and the prompt's tab are metadata outside the text identity.
A held send that may already have reached the terminal returns
`delivery_unconfirmed` on a matching retry while its failed queue entry remains.

Receipts survive ordinary restarts when the local save succeeds. They expire
after three days, and only the newest 500 are retained. A crash can interrupt
the send before the receipt is saved, and Claude's input recovery after restart
does not establish a receipt for the original client ID. With an `unknown`
outcome, check the terminal before retrying. An explicit retry can type again
if the original send may have reached the terminal and its ID has no surviving
evidence.

## Creating terminals and agents, machines

New opens the usual sheet. A terminal or an agent CLI (Claude, Codex…) is started with
`terminal.run` in the chosen folder, on this machine or on a core machine (`on`), with no
inherited parent, `wait: false` and a request label. On a core whose `terminal.run` takes a
`size` (it says so in `rpc.discover`, herdr-core 0.1.18+), New, "+" and the splits start it at
the grid of the last terminal this browser fitted (half of it for a split), so its first screen
is drawn at the right width instead of core's headless 200×120 then resized; an older core, or a
browser that has shown no terminal yet, keeps core's default. A task's worker gets none. Agents run through the machine's shell
with the usual user bin folders on `PATH`. Home, folders (browser, Git detection) and
installed agents of any machine come from `machine.exec`; folders must stay under the
machine's home. When core does not answer in time, the inventory is searched for the label:
found means created, not found is shown as "not confirmed" and is never relaunched blindly.
herdr-core 0.1.22+ may answer `unavailable` while the program already runs (it could not save
its registry, a full disk): every `terminal.run` of wherdr (New, a task's worker or reviewer,
a coordinator) then looks for a live terminal with its labels first (each start's own: the
request, the run, or the coordinator's start label), and takes that one; only
when none is found is the answer a refusal, so a worker or a coordinator never starts twice.
Resuming the last conversation and a first message are offered: the first message is sent
once the program is ready, waits while it shows a dialog (such as trusting the folder), and the
app says when it was not sent. Worktrees are not offered with core.

Claude and Codex quotas work as in v2 (home rows, Settings › Agents › Claude quotas): the server reads each
machine's quota files, this machine's from disk and core machines' through `machine.exec` (the status line
installer goes on its stdin), with a 30 s cache. The [explicit Codex quota refresh](quotas.md#refresh-codex-quotas-on-demand)
uses the selected machine's Codex app-server, through the same `machine.exec` path for remote machines.

Settings › Machines lists core's machines with their state, reconnects one
(`machine.connect`), renames (`machine.rename`) or forgets (`machine.rm`) one, and adds one over
SSH (`machine.add` with a target and an optional name, like `hc machine add`). The target must already accept this host's SSH login: wherdr never
asks for a password, installs core on the machine, or accepts a `via` command.

## Agent actions

The **…** menu of an agent holds Take control of this terminal, Reconnect, **Rename pane**,
**Browse files**, **Keep after restart** and Close. These go through core and are shared with
the other hc clients:

- **Rename** writes the `herdr.title` label; an empty name brings the automatic one back.
- **Read / unread** writes `herdr.seen`: opening a finished agent marks its turn as read.
- **Keep after restart** sets `terminal.keep`: a kept terminal comes back as a shell when core
  restarts or loses it.
- **A task's worker comes back by itself** on a core that resumes programs (it says so in
  `rpc.discover`: terminal.run's `keep` names OSC 7577, herdr-core after 0.1.22). A Claude or Codex
  worker's line starts a small reporter beside the agent: once its conversation id is known, and
  again each time it changes (Claude's `/clear` or `/resume`, read from a SessionStart hook added
  with `--settings` for that launch only, on any core: wherdr's own resumes read it too; Codex's conversation, fresh or `/new`, from the rollout
  file it keeps open), it reports how to resume it with herdr-core's Program Resume Protocol
  (`ESC ] 7577 ; pid=…:time=…:argv=…:cwd=…:mac=… BEL`, signed with the terminal's
  `OSC7577_TOKEN`), and keeps its terminal once it has. After a reboot, a crash or a core stop, herdr-core
  starts it again in its worktree with no client connected: Claude `--resume <id>`, Codex
  `resume <id>`, told it was interrupted and to check git status and continue. The resumed worker
  reports again, so a second reboot resumes it too. An older core, or one without the token (its
  state folder not private), gets the usual line: nothing is kept, and the engine resumes the
  task ([Project management](project-management.md#the-engine-resumes-the-work)).
- **Answers** to a question (one-tap or typed) re-read the screen first; a question that changed
  meanwhile is refused instead of answered blindly. A choice is sent with `terminal.keys`.
  A question Codex asks while it keeps working (`request_user_input_async`, shown under *Queued
  follow-up inputs*) is Your turn with a notification, its turn still running: folded, its card
  takes the options from the rollout and unfolds it (⇧←) before the answer; open, a digit answers,
  and *Other* takes your own words. A Claude Code question whose `Ask` header scrolled out of a
  short pane keeps its newer layout (no *Chat about this*, the free answer typed in place).
- **Attachments** (photos and files) are copied to the agent's machine with `terminal.put`,
  8 MB per file at most. To another machine, a herdr-core 0.1.22 or later sends the file on in
  pieces itself, so a big file does not stall that machine's other terminals.
- **Files**: the agent's folder is read on this machine, or with `machine.exec` on a core machine
  ([Files](files.md)).

## Notifications

Push alerts come from core's events (`events.subscribe`), with herdr-app's rules: **needs you**
when a terminal becomes blocked (or errors), **finished** when it goes from working to idle or
done. Nothing for a sub-agent (a terminal with a parent), nothing before the first snapshot,
nothing while someone views that agent, one alert per request and one per finished turn, and only
if the state still holds after a short settle. A wait left for longer than that settle, then begun
again, is another request, in the same turn too; a shorter flicker is the same one, unless core
names another permission. What the agent is (yours, a coordinator, a task's) gives
the push its type: see [Notifications](notifications.md#a-default-and-exceptions).
