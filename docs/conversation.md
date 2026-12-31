# Conversation and replies

[Documentation](README.md) · [Project](../README.md)

Claude Code, Codex, omp, Devin, Command Code, Antigravity, Cline, Hermes Agent, OpenCode, Kilo Code, Gemini CLI, Qwen Code, GitHub Copilot CLI and Pi terminals open in conversation mode; any other terminal shows only its
[terminal](terminal.md). Command Code conversations are Linux-only for now. How wherdr finds the conversation file on herdr-core is described in
[herdr-core › Conversations](core.md#conversations). Cline's data-folder variables
(`CLINE_DATA_DIR`, `CLINE_SESSION_DATA_DIR`) are read from wherdr's own environment, never
from the pane's: they count only when the wherdr service has them too.

- **Conversation view**: the agent's real transcript (Claude Code, Codex, omp, Devin, Command Code, Antigravity, Cline, Hermes Agent, OpenCode, Kilo Code, Gemini CLI, Qwen Code, GitHub Copilot CLI and Pi), rendered as
  Markdown, with grouped tool calls, images (full-screen viewer with pinch / wheel zoom and pan; it closes
  with its cross, Escape, a tap outside the image and, on a phone, a swipe down or the back gesture,
  and closing it leaves the sheet it was opened from open, such as Tasks to review or a task's sheet),
  timestamps, search and infinite scroll back to the first message (Command Code follows the bounded
  reads described under [herdr-core › Conversations](core.md#conversations)). Every message shows its time,
  muted and always on the right: under your messages, at the end of the agent reply's action
  row or of its end-of-turn line (`✓ 27 s · 1 action … 21:39`), with the day for an earlier one (*Yesterday 21:39*, then a short
  date); hover or tap it for the full date and time. Reading a conversation never
  touches the terminal, so it never resizes it. A command the agent proposes (shell code block,
  or inline `! command`) can be copied without its prompt (`$ `, `❯ `, `% ` in a shell block, and root's `# ` in a
  `console` block with no other prompt, where `# ` next to `$ ` stays a comment or output), and, with Claude Code, Codex, omp or Pi,
  run in the agent's shell mode with **▷ Run** (shown on every such block, after a confirmation).
  The button then says *Running…*, and *Ran at 16:42* once it has finished; it stays a button, to
  run the command again. The run shows at once in the conversation as omp shows its actions: a
  *! · You ran* card with the command, the elapsed time and the working ring (in the agent's colors, as the message field's halo), its output so far
  underneath (Claude Code: read from its screen). The card keeps its place in time: a message sent
  while it runs, and the agent's reply, show under it. When the transcript writes the command, that
  entry takes the card's place (shown once), with its run time and its output folded.
  Run while Claude is working: Claude Code queues the command and runs it once, when its turn
  ends; until then it shows only as its queued bubble, and the card starts when Claude runs it.
  An inline command (`~/tools/update.sh 3.2.2`, `./script --flag`) is a command, not a path: an
  executable path followed by arguments opens the command menu, while a bare path stays a path.
  A command in any agent's reply (with or without **▷ Run**) also has **Run in split right**, **Run in split down** (a new shell
  pane beside the conversation) and, in a browser on the agent's own computer, **Run in my terminal**:
  each asks you to confirm, runs the command in the agent's folder, and stays open when it ends
  (**Run in my terminal** is refused when that folder is outside the folders chat files may use).
  A folder the agent writes (`~/project/`, with or without its closing slash) has **Open in split right** and **Open in split down**
  (a shell in that folder beside the conversation, on the agent's machine, from any device), and,
  in a browser on the agent's own computer, **Open in my terminal**: it opens the computer's default terminal app
  (Linux: `xdg-terminal-exec`, else `$TERMINAL`; macOS: the default terminal) outside wherdr, in
  your shell, in that folder. **Open in file manager** shows the same folder in the desktop's file
  manager (`xdg-open`, or `open` on macOS). Neither is offered on a phone, a remote browser or for an agent on
  another machine, and only for folders chat files may use (Settings › Security).
- **Following new messages**: a new or growing reply (typed in as it arrives, or shown at once)
  keeps the view at the bottom only if you were at the bottom. Scroll up (wheel, touch, keyboard
  or scrollbar) and the view stays where you are until you scroll back to the bottom or tap the
  **↓** button; content above that changes height (images, folding) does not move it. A
  conversation still opens at its last message.
- **Typewriter and *New***: only a reply that arrives while you watch the open conversation is
  typed in (**Settings › Conversation › Typewriter**). A reply already there when you open the
  conversation, or when the app comes back from the background or offline, shows at once; if
  this device never showed it, a thin *New* divider sits above the first such reply for a few
  seconds, gone sooner once you scroll or write. None on a conversation's first open on a device.
- **Message field focus**: the focused message field's border takes the agent's color, a
  second color glides slowly around it, with a faint glow around the field (omp's running
  actions get the same moving border, without the glow). It is frozen when the system asks for
  reduced motion. There is no setting for it.
- **SVG diagrams**: complete code fences labelled `svg` render as isolated, theme-aware images.
  **Source / Preview**, beside **Copy** in the card header, switches the same card between the
  diagram and its original markup; **Copy** always copies that markup. Click or use Enter/Space
  on the image for the full-screen viewer. Static shapes, text and local definitions are
  supported, up to 150,000 source characters, 2,000 source elements and 10,000 expanded
  reference instances. Incomplete, unsupported or unsafe diagrams stay readable code. Scripts,
  foreign HTML, animation and external resources are rejected; raw inline SVG is not inserted
  into the page. Other fence languages and file-explorer document fences remain code.
- <a id="tickable-checklists"></a>**Tickable checklists**: the Markdown task items (`- [ ]` / `- [x]`) in an agent's reply are
  checkboxes you can tick, also nested and inside an accordion; the box stands where the bullet was, and on a phone a tap on the
  item's words ticks it too. Ticking is passive: nothing is sent and the agent is never woken or prompted. The ticks are kept on
  the server for each conversation and reply, so they survive a reload and show on your other devices: within a few seconds while
  the conversation is on screen and one of its last five replies holds a list (or ticks wait to be sent), otherwise when you open
  it. A chip above the message field (*2 ticked items will be sent*) says what the next message will carry; **×** on it drops
  that state without sending it. When you send a message, wherdr appends a compact block to it:
  `Checklist from your 10:39 message:` then one line per item you changed, `[x] Header`, `[ ] Alert card › one layout` (text shortened, a nested item with
  its parents' labels). Only your own changes since the agent wrote the list or since they were last sent are counted and sent:
  an item the agent ticked itself is not. After sending, that state counts as sent: a later change is sent again with a later
  message. A block never goes alone (an empty message stays unsent), never with a slash command, and a choice tapped in the
  conversation does not carry it. It works in a coordinator's chat, a task agent's and Alfred's.
- <a id="live-status-cards"></a>**Live status cards**: a code fence labelled `wherdr` whose lines are all `status …` shows one
  card per line, read from wherdr's own data, never from what the agent wrote:
  `status machine:<key or name>` (online or offline, free memory, load, agents),
  `status quota:claude` or `status quota:codex` (5-hour and week windows, each number marked *left*),
  `status pr:<KEY>#<n>` (the PR of a task of project KEY, as the engine last read it) and
  `status op:<task id>` (the step the task's engine runs now, such as a watched pipeline, and
  since when). Up to 8 lines. Cards refresh every 15 s while they are on screen; a source that
  is gone (machine removed, no quota read, unknown task or PR) shows **unavailable**. A PR or
  operation card opens its task. On a phone the cards stack, one per line. A block with any
  other line stays code; file documents never show cards.
- **Links into wherdr**: an agent sending you somewhere in wherdr gives its in-app address, as a
  Markdown link (`[Phone](#/settings?section=phone)`) or as inline code that is only the address
  (`` `#/board?task=KEY-12` ``). Either shows as an action button with an icon and a readable
  label instead of the address: the link's text, or the place's name for inline code (*Open
  Settings › Projects › KEY › Guards*, *Open Task KEY-12*, *Open Board › KEY › ui*). A tap opens
  the place in the app, on a computer and a phone,
  without reloading; Back returns to the conversation. Other links open in a new tab, other
  inline code stays plain. The addresses an agent gives, and no others (a coordinator has this list
  in its instructions, Alfred reads it here):
  - `#/` is Home; `#/review` is Tasks to review (the former `#/decisions` opens it too).
  - `#/board`, with `?project=KEY`, `?tag=TAG` or `?task=ID` (a task's sheet over the page).
  - `#/settings?section=<section>`, one of `appearance`, `conversation`, `terminal`, `agents`,
    `machines`, `projects`, `backlot`, `plugins`, `phone`, `notifications`, `security`,
    `shortcuts` or `about`; `section=pacing` opens Agents at its Pace group.
  - A tab of Settings › Conversation: `#/settings?section=conversation&tab=<tab>`, with `display`,
    `dictation` or `read-aloud`.
  - A project's sheet: `#/settings?section=projects&project=KEY&tab=<tab>`, with `general`,
    `workflow`, `guards`, `automations`, `webhooks` or `autopilot` (the coordinator's autopilot panel).
- **Task cards**: an agent shows a task where it stands with a code fence labelled `wherdr`, one
  line `task KEY-12` per task. Each line shows the task's row as in the sidebar's Tasks to
  handle: its key, title, step and what to do, read live from the board (every 15 s, and after
  an action in a task's sheet), never what the message says. A tap opens the task's sheet over
  the conversation. A task that is not on the board says so; a block with any other line stays
  plain code. Alfred and coordinators get this in their instructions.
- **Task ids as badges**: a task id written in a message, an agent's or your own (`WHR-861`,
  **WHR-855**), shows as its project's key badge in the project's colour, as a note's `[[KEY-12]]`,
  when its key (2 to 8 capitals or digits, a capital first) is a project or workspace of this
  wherdr; any other key stays text. A tap opens the task's sheet over the conversation (one not
  on the board says so). Code, links, `wherdr` blocks, a quote's reference line and the Terminal
  view keep the id as text, and copy, quote and read-aloud keep it as written.
- <a id="places-an-agent-opens-for-you"></a>**Places an agent opens for you**: when you ask Alfred or a project's coordinator to show you
  a place, it can open it in the wherdr you are on (`wherdr alfred ui open
  '#/settings?section=phone'`, `wherdr pm ui open '…'`): of the apps showing its conversation,
  the one you last used (within 15 minutes), and no other, so a computer left open on the same
  conversation stays as it is while you are on your phone. On a computer window at least 1280 px
  wide, a Settings place opens in the side panel beside the conversation (bare `#/settings` on
  Appearance, "Opened by Alfred" at its top; close it with ×). The agent is told where it went
  (phone or computer), and ends its reply with a "Place in wherdr" card (a ```wherdr block of
  `open <in-app link>` lines) that names the place: a tap opens it, now or later. That card is the
  one element shown for the place; only if the reply ends without it does an "Opened by Alfred"
  bar appear above the message field, in the conversation column and as wide as the field (× dismisses it). With
  no app in use on the conversation, it gives you the link instead. Opening is all it does: it
  changes no setting. It works only in a turn that follows your message (never in an Autopilot
  wake), and a coordinator opens its own project's places and global Settings sections only. To
  show you where a setting is, the agent points at it (`wherdr alfred ui open --target
  terminal.key-order`; `ui targets` lists the settings it can point at): on a wide computer the
  side panel opens on its section and highlights it; on a phone the card names the setting with a
  crosshair, and a tap opens the page and highlights it. A part of a project's sheet takes the
  project too (`ui open --target project.guards --project WEB`): its sheet opens on that tab,
  highlighted. Other targets include *Machines › Add machine* and *Phone › Use it on your phone*.
- <a id="buttons-an-agent-puts-in-its-reply"></a>**Buttons an agent puts in its reply**: Alfred or a project's coordinator can give you the
  button for a task instead of telling you to go and find it (`wherdr pm ui action resume|step|open
  <task>`): *Resume WHR-12* for a stopped task, the step's own button (*Merge*, *Approve
  screenshots*) for a step that waits for you, or *Open WHR-12*. The card says who suggests it and
  sits in the reply (a ```wherdr block of `action <id>` lines). It says what you decide, read live
  from the task and never from what the agent wrote: the task's id and title, and what the button
  does (*Accept: merges the PR into main once it is ready*). You can look first: *Open the task*
  opens its sheet, and *Screenshots (3)*, when the task has some, opens them as `ui show shots`
  does; closing either brings you back to the conversation, and neither runs the action. On a phone
  they are full-width rows above the button. Only your click runs it, through
  the same action as the task sheet, and only if the task still waits the same way: if it moved
  on since, the card says *This changed since* and runs nothing.
  After the click it shows the outcome (*Merge: done by you · 14:02*, or *approved by you, merges
  once ready* for an approved merge whose PR is not ready yet); a refused step action (a PR in conflict, red
  checks) keeps the button, with the reason under it, as the task sheet does. Done or
  changed, the card keeps the task's title and *Open the task*. The agent can add one only
  in a turn that follows your message, never in an Autopilot wake, and a coordinator only for its
  own project's tasks. A button lasts a day, and a new one for the same task and action replaces
  the older one. An agent's token cannot click (`/api/ui/act` refuses it); without a passkey,
  though, any program on this computer reaches the app's API, as the task sheet's buttons do.
- **Setting changes Alfred proposes**: Alfred never changes a setting itself, even after a yes in
  text. It proposes one (`wherdr alfred setting set <key> <value> --propose`) and its reply carries
  a card: *Setting change proposed · by Alfred*, the setting (*Conversation › Typewriter*), before
  → after (*default → slow*) and the message of yours it answers. *Show me* opens Settings on that
  setting and highlights it; *Apply* changes it from your session (never a token); *Cancel* drops
  it. The card then says *Applied by you · 14:02* or *Cancelled by you*. If the setting changed
  since (in Settings, on another device), it says so and applies nothing. Only in a turn that
  follows your message, never in a wake; a new proposal for the same setting replaces the older.
- <a id="project-changes-alfred-proposes"></a>**Project changes Alfred proposes**: the same card, for a project change
  (`wherdr alfred project add|template|guards|machine … --propose`, or `coordinator start …
  --propose`): *Change proposed · by Alfred*, the place (*Project WEB › Guards*) and the lines the
  change would make. *Show me* opens the project's sheet on that part, highlighted; *Apply* makes
  the change from your session, only if it would still make the same lines (else *This changed
  since: nothing was applied*); a check that fails then (a folder that is no longer a repository)
  shows under the buttons.
- <a id="what-a-card-tells-its-agent"></a>**What a card tells its agent**: once you click *Apply* or
  *Cancel* on one of these cards (a setting, a project change, a coordinator start, a task's
  button), or answer a workflow or automation change, wherdr tells the agent that proposed it in
  its conversation, so it goes on by itself (Alfred moves to the next project): *Applied:
  Project WEB › Guards*, *Cancelled: …*, or *Not applied: …* with why (changed since, a check
  that failed). It shows as a muted *From the card* row, not as a message you typed: the agent may
  propose the next card, but the click is never your yes to anything else (a *Cancel* cannot end
  a step that waits for you or merge a PR). A second click on a closed card tells nothing.
  Typed while the agent works, the note (like a wake) waits in Claude's queue as the same small
  row, marked *sent when it finishes*, with Claude's **Send now** under it: never a bubble, never
  a **Send now** with no message.
  While that agent does not run, nothing is typed: its next start's first message lists what you
  applied or cancelled since, as the same *From the card* row (at Alfred's start too, beside its
  collapsed start instructions).
- **Files and screenshots beside the conversation**: an agent can show you a file of its own
  folder (`wherdr pm ui show file docs/plan.md`, a path relative to its folder: never `~`, `..`
  or a path outside it), a coordinator also a file of one of its project's tasks' folders (its
  report, screenshots, mockups: `ui show file ABC-24/mockups/page.html`, or the absolute path under
  the pm tasks folder; another project's task only within its reach; a task's file is read on the
  machine the task ran on, and the command fails with `not_found`, naming that machine, when it is
  not there), or a task's screenshots (`wherdr pm ui show shots WHR-12`, once the task
  has some). A task with no screenshots of a step (a study, say) shows the images of its folder's
  `shots/` instead (`<pm tasks folder>/WHR-12/shots/`, on the machine the task ran on; PNG, JPEG, WebP or GIF,
  subfolders up to two deep, hidden files and links left out, the first 500) as a plain gallery with
  each file's name, loaded one by one, with no total size limit (50 MB per image); with neither, it
  is refused. On a wide computer they open in the side panel, in place of Settings (drag its left
  edge, or the arrow keys on it, to resize; double-click: default width; kept on the device): the file
  read-only as in Files, as a document under the panel's one header (see [One file shown alone](files.md#one-file); an HTML page runs as a page up to 256 KB, a larger one shows its start as text), the screenshots by step, before and after side by side, with a button
  to open the task. On a phone a card shows above the message field, in the conversation column and as wide as the
  field, and a tap opens a sheet
  (before and after toggled). A tap on a shown image (the file, an image of a shown Markdown
  file, a screenshot) opens the full-screen viewer, with zoom and pan, through the images shown
  together. The card also stays in the reply (a ```wherdr block of
  `show file|shots …` lines), and a tap shows it again. Showing approves nothing: the agent adds
  the step's button (*Approve screenshots*) with `ui action step`. Only in a turn that follows
  your message, and a coordinator shows its own project's tasks only.
- **Wakes**: in a coordinator's conversation, a wake (Autopilot, Engine, Incident,
  Step check) is a compact muted row, not one of your bubbles, with the coordinator's answer under
  it; routine runs fold into one row that counts them by kind with their tasks
  (*5 checks · ✓ 3 merged WHR-352 354 355 · ⏳ 1 waits for you · 1 quiet*; a chip opens the
  task's sheet; many chips wrap onto the next lines inside the row, so the conversation never
  scrolls sideways, on a phone too), read from each wake's first line and task lines, standing out when one waits
  for you. Open, each wake is one line: an icon, its task, a short label (*merged*,
  *Scheduled*, *Health check*) and the reply's first sentence, a tap showing the full reply;
  quiet checks are dimmer, two or more in a row fold into *N quiet checks*. A message of yours that
  Claude took in the same turn as a wake keeps its own bubble (photos included) beside the wake's row. See
  [Who sends a wake](project-management.md#who-sends-a-wake).
- **Questions and permissions**: native questions, approvals and menus show their options; a tap
  answers, and the option tapped is marked (✓) at once while the answer is on its way. wherdr reads the screen again right before answering and refuses the answer if the
  question changed meanwhile. A free answer selects its option, waits for the field, then types
  the text. Claude Code's question box (*Type something.* and *Chat about this* up to 2.1.330;
  an *Ask* header and *Type something else* from 2.1.339, its free answer typed on that row),
  its plan approval (*Would you like to proceed?*, *Tell Claude what to change* typed in place)
  and its permission requests are read on both layouts (a multiSelect question in a form of
  several ends with *Next* instead of *Submit*); tested with Claude Code 2.1.330, 2.1.339
  and 2.1.353. A Codex MCP tool approval shows the tool and its arguments above *Allow* and
  *Cancel*. Cline's permission box answers with its own letters (`[y] Approve`, `[n] Deny`).
  Unrecognized blocking screens offer the real terminal.
- **Recap**: when you come back to a Claude Code conversation, Claude Code writes a short summary
  of the work in progress (its terminal's *※ recap: …*). It shows where it sits in the
  conversation as a quiet italic line with a small *Recap* label, not a message: it is never an
  agent reply (no notification, no read-aloud, not the latest reply). The latest recap is a shade
  brighter than older ones.
- **While the agent works**: the line under the conversation shows what it is doing, read from
  its screen: Claude Code's own verb with its spinning star (*✻ Orbiting…*, orange), omp's running
  step and the turn's time; other agents, or a Claude conversation that is not open, show
  *… is working…*. The line goes once the turn ends, together with the reply that ends it when
  the conversation brings that reply within 0.6 s (the list does not bounce); the conversation is
  read again a second after the turn ends, for a reply written just after.
- **Sending a message**: the message shows in the conversation at once, photos included (from
  the device's own copy), and stays one bubble until the agent's transcript has it: its states
  (*Sending…*, queued, sent) ease into each other, its tag gives way to its time without moving
  anything, its photos never reload, and the input box adds no second *Sending…* line under it.
  Under `prefers-reduced-motion` the changes are instant.
- **Background jobs**: when Claude Code's turn is over but jobs it started still run (its footer
  counts them, *· 1 shell*), the line says so with a still dot, *1 shell running in the
  background*, instead of *Claude is working…*; the composer is at rest, messages go at once.
  With exactly one job, the line names it instead: a shell by the short description Claude gave
  its command (*Wait for the preview deploy running in the background*, the name shortened with
  an ellipsis on a phone), an agent or a monitor by its own; a shell without one keeps the count.
  Tap the line to open **Background jobs**: a sheet with each job Claude Code still runs (its
  shells started with `run_in_background`, a `!` command sent there with ctrl+b, its background
  agents, its teammates (*@name · description*; the output of one in its own pane read from its own session) and monitors), all of them, newest first, each with its kind and running time, its command (a shell's
  description above it when Claude gave one, the command then smaller; an agent's or monitor's description), its latest output (12 lines; an agent: its latest words and tool
  calls) and **Stop**. wherdr reads the list from Claude's whole transcript: its last 8 MB first,
  so a long conversation answers at once (a job started earlier shows a moment later, once the
  rest is read in the background), then only what was added (a job's start, then its *task-notification*, or a teammate's shutdown, once it ends) and the output from the file Claude Code writes it to, on the
  machine the agent runs on; the sheet refreshes every 2 s. A slow first read says *Reading the
  conversation…*, and after 20 s *Reading the conversation took too long.* with **Try again**,
  which goes on from what was read. Stop asks first, then goes through
  Claude Code itself, as you would in its terminal: ↓ to its footer, Enter for its Background
  list, the job's row, x. Claude's list shows no job ID: the row is taken as the job's only when
  no other running job could be shown the same way (two commands cut to the same *…*), or when
  the whole list lines up with the running jobs, else nothing is pressed. It never kills a process: when Claude is working, text waits in its
  field or its list does not show that job, nothing is pressed and the sheet says to use the
  Terminal tab. Other agents show no such line.
- **Composer**: send messages while the agent works (queued: the agent's own queue when it takes
  them, else held by wherdr and sent when the turn ends; a matching Retry from any device uses the
  existing send while it runs or its receipt while retained. A refused send reads **Not sent** with
  **Retry** / **Cancel**, even when an earlier message holds its text; Cancel puts it back in the
  field, and Send then sends it again at once. A send whose answer was lost reads **Not confirmed**
  unless the server's receipt says it was typed, and goes once the conversation shows it (photos and files included),
  and a message with photos or a long text already sent there asks first, **Already sent at
  HH:MM** with **Send anyway** / **Cancel**, see [Conversations on hc](core.md#conversations); a message sent while
  wherdr types a wake or another of its own messages into the agent waits for it, then goes;
  while Codex installs or updates itself, a message waits as **Queued · sent when Codex is ready**,
  and comes back into the field if Codex exits instead, see [Codex updates](quotas.md#codex-updates);
  while Pi works, **Enter** sends right away to steer the turn, and **Alt+Enter** (or
  **+** › **Queue follow-up**) keeps the message in wherdr as **Queued** until the turn ends, one
  follow-up per turn (**Queued · sent when Pi is ready** when the turn ended in an error). It is
  never typed by itself after a **Stop** or an Escape pressed in wherdr's terminal, once Pi exited or
  another Pi runs there, or after a send that may have reached it: it comes back into the field,
  pasted text included, on one device (the one that pressed Stop, else the first with wherdr on
  screen; once a device took it, no other gets it). The server keeps it until a device has it, up to
  three days, also across its restarts.
  An Escape pressed in a terminal outside wherdr is not seen: the follow-up then goes once Pi is
  idle), attach or paste
  photos and the files the agent can read (Claude Code: PDFs, notebooks, text and code of any
  extension; Codex: notebooks, text and code), up to **8 MB per file** (core's `terminal.put`).
  Above the field, every attachment is the same square tile (about 96 px on the phone, 120 px on
  a computer), on one row that scrolls sideways (swipe, trackpad, Shift+wheel) and fades out at
  the right edge while more tiles follow: a badge with the extension (*JPG*, *PNG*, *PDF*, *MD*,
  *LOG*, *TXT*) and the remove cross on top, a preview (the photo cropped to fill, the first lines
  of pasted text or a text file in small mono type, an icon for a PDF or another file), then the
  file's name and its size or the line count. A tap opens a photo, or the whole pasted text with
  *Copy*. While it uploads, the preview is dimmed under a spinner and the name shimmers; a refused
  upload stays with the reason in red until you remove it, and Send waits for it to go (*Remove
  the attachment that failed*), as it waits for an upload still running (*Photo is uploading…*).
  A photo sent from this device shows in the message at once, from its own copy; an image that
  fails to load is tried again once, then shows *Tap to reload*.
  A sent message shows its attachments on their own row above its bubble, outside it, on the
  bubble's side (right for yours), wrapping onto more rows; the bubble holds only the text (none
  when there is no text). Photos are plain square thumbnails (a single photo larger); files and
  pasted text are the field's square tiles, without the cross: a sent file (original name) in the
  message and its history, also in conversations from v2, a tap opens or downloads it; photos past nine end on a *+N* tile, a tap
  on a photo opens the viewer on all the message's photos, and an image an action already showed
  higher up is a small *Same image as above* link. A photo stays a picture in the message,
  never its file path, also when the message was sent again (**Send now**, **Retry**) or waited
  in the agent's queue.
  Slash commands typed in the field (`/compact`, `/clear`…) are sent as text; **+** also lists
  the common ones of Claude Code, Codex, omp, Pi and Antigravity. Typing `/` at the start of an omp,
  Claude Code, OpenCode, Pi, Gemini CLI or Copilot field lists the commands, skills and prompts that agent has, so that a skill is found without
  knowing its name (`/ret` offers `/skill:retro`): the list narrows as you type, `↑` `↓` move, `Tab`
  or `Enter` complete the highlighted one, `Esc` closes it, a tap picks on a phone, and **+** opens it
  too. It is read from the agent itself, on the pane's own machine and in its folder (OpenCode: a short-lived `opencode serve` answering its command list, about a second; Pi: offline RPC; Gemini CLI: its `.toml` command files in `~/.gemini/commands` and the folder's `.gemini/commands`, read and never run, named as Gemini names them: a user and a project command of the same name, or one named like a built-in, become `/user.<name>` and `/workspace.<name>`; Copilot: its skills, from `copilot skill list --json`), followed by a short fixed list of the commands the agent keeps to its screen (`/new`, `/resume`, `/permissions`, OpenCode's `/models`, `/undo`…; the agent's own entry wins). A Gemini CLI conversation's model badge shows the model of its session, else the one the folder's or the user's `.gemini/settings.json` names. An OpenCode pane's header shows its `provider/model` (`anthropic/claude-sonnet-4-5`) after its state, as OpenCode names it: its session's once wherdr reads it, else the folder's `opencode.json` or the user's config, read again every 30 s. A command that opens a panel or a
  picker (`/context`, `/model`…) shows the interactive terminal over the conversation, once two screen
  reads in a row agree. It opens at the pane's current size and only takes control (and fits the
  terminal to this screen) on your first key, text or tap; a failed screen read leaves it open, and a
  screen already handled in Terminal view does not bring it back on return to Conversation. **Stop** (or `Esc`
  in the empty field) interrupts the agent (right after a send the button stays Send for 1.5 s,
  so a double tap does not stop it) and says what core observed. The button shows pressed from the
  first tap until the answer; more taps meanwhile ask nothing more. Stopped before Claude replied,
  the message comes back into the field: its *Sending…* bubble goes, and sending it again is
  not refused as *Already sent*. A message Claude refuses (usage policy) and puts back into its
  input shows once, as that input's card: *Refused by Claude — put back in its input to edit*,
  with **Edit** (into wherdr's field, Claude's input emptied), **Send now** and **Clear**; its sent
  bubble goes, and comes back if Claude's input no longer holds it. When Claude Code
  suggests a reply (grayed-out in the empty field), `Tab` takes it on a computer and **Use**,
  inside the field on its right, on a phone. A long pasted text (log, output) becomes a
  tile in the field (*N lines*), sent to the agent as it is and shown as the same tile in the
  conversation; both open in full with Copy; long typed messages fold with Show more. The
  draft (text, quotes, attachments) is kept per agent, across reloads.
- **Usage limit card**: while the conversation shows its usage limit, a card above the message
  field offers *Snooze* and *Resume at reset…*, see
  [Snooze or resume at the reset](quotas.md#snooze-or-resume-at-the-reset).
- **omp context**: in the header, after the state, a small gauge with the percentage of omp's
  context window and the estimated tokens (`68% · 136K`); select it for the window, the exact
  percentage and omp's status line (on a phone, the percentage alone, under the title, in place of the agent kind). The
  estimate comes from omp's rounded percentage, not a token count. Unknown readings stay
  hidden; a reading taken while omp rests, or before its panel hid the gauge, is marked as
  the last one.
- **Composer and terminal together** on a computer: under an agent's terminal, the composer stays
  available without taking control of the terminal's size ([Terminal](terminal.md)).
- The model and effort pickers and Codex update cards are v2 only.

An agent's reply can be quoted in the field question by question and point by point (a list
item or a paragraph that asks nothing), so that one message answers them all:

- **A question**: a small `↳` after it, in the middle or at the end of the message.
- **A point**: a grey `↳` at its end, on hover on a computer, always there and pale on a phone.

Each `↳` is a button reachable with the keyboard (`Tab`, then `Enter`), and selecting a
passage still offers **Reply** on it. A quoted question or point shows `✓`.

**Ask in a new agent.** Beside **Reply**, a selected passage offers **New agent** (right after
the selection on a computer, under the end handle on a phone, below the system's Copy menu).
It opens the New agent sheet as **Ask in a new agent**: the same machine and folder as this
conversation, its program picked (another one can be chosen), and the first message already
holding the quote (its source named, the whole passage below, see below) with the caret under it
for your question. Nothing starts until **Launch**: closing the sheet costs nothing. On a
computer the new agent opens to the right of this one in its tab; on a phone its conversation
opens, and Back returns here. **New agent** is not offered while the machine is offline or the
pane's folder is unknown.

**One syntax for every reference.** Whatever you reply to, the field gets one line that names it,
and your answer goes on the lines below:

```
↳ Quote message 11:37 ~k3f : I can merge the PR —
Go ahead.
↳ Quote point 11:37 ~k3f : Shall I tag the release today? —
Yes
↳ Quote decision 11:37 #3 ~k3f : Publish the release notes on the site? —
No
```

| Line | Written by |
| --- | --- |
| `↳ Quote message <time> ~<code> : <start of the message> —` | **Reply** under an agent message. |
| `↳ Quote point <time> ~<code> : <excerpt> —` | `↳` on a question or a point, **Reply** on a selected passage (**New agent** adds `in <name>@<session>`). |
| `↳ Quote decision <time> #<n> ~<code> : <question> —` | **Yes**, **No** or `↳` on a row of a decision table. |
| `↳ Quote decisions <time> #<rows> ~<code> : <questions> —` | **OK to all** on a decision table. |

- The time is the one shown on the agent's message, so an answer to an earlier message is never
  read as an answer to the last one. The types are the same words in every language.
- The code after `~` is three characters wherdr derives from the message (and the rank of the
  table, from the second table of a message on). It tells apart two messages of the same minute
  and two tables of one message, whatever the excerpt shows. The field draws it dimmed, like
  the words before the excerpt; the quote of a sent message leaves it out. The rows of **OK to
  all** are the numbers the table really has: `#1-4`, or `#1,4` when rows 2 and 3 do not exist.
- A reference is a whole line: it starts with `↳` in the first column and ends with ` —` at the
  end of the line, and only there, so an excerpt may hold dashes of its own. The excerpt is plain
  text on one line; a long one is cut with `…` (a message keeps its start, a passage its start
  and its end).
- Several references fit in one message, each followed by its answer.
- A quote taken into another conversation names its source after the code:
  `↳ Quote point 11:37 ~k3f in api-review@1a2b3c4d : <excerpt> —`. `api-review` is the source
  agent's name, for you and the new agent; `1a2b3c4d` is the start of its agent session, what
  wherdr follows (pane ids are reused after a close). The whole passage follows as `> ` lines (up
  to 2,000 characters), since the new agent cannot read the source conversation. A sent quote
  shows the source's name beside its time (`11:37 · api-review`). Lines without `in …` are of
  the same conversation, as before; a source whose agent session is not known yet is not named.
- Anything else is your own text: a `>` at the start of a line, a `↳` line of an unknown type or
  with words after its dash. Text you paste never becomes a reference either: a pasted line that
  reads like one gets a `\` before its `↳`. A long paste, shown as a **Pasted text** tile, is
  sent exactly as it was pasted.
- In the conversation, each reference of a sent message shows as a quote; tap it to see the
  message it names. Messages sent earlier with `> ` lines still show as quotes.
- A quote that names another conversation opens it (on a computer, in its tab beside this one;
  on a phone, its own conversation, Back returns) and flashes the message it names. If that
  agent is closed, a toast says *api-review is closed*; if its machine is offline, *api-review:
  its machine is offline*; a message no longer loaded there gives the usual *not found* toast.
  The passage itself was sent with the quote, so nothing is lost.

The field draws each of these lines as a token, in the usual field: typing, dictation and
autocorrect work as with plain text, and the message sent is the text itself.

A **closed question**, one that yes or no answers in full, also gets **Yes** and **No** next to
its `↳` (at the end of its row in the list style). A tap refers to the question and writes the
answer under it (`Yes` or `No`), exactly as Reply and typing would; nothing is sent, so several questions can be
answered in a row before sending. On a computer a click hands the field the focus, the caret
right after the answer, so Enter sends it at once; the keyboard stays down on a phone, and a
button pressed with the keyboard keeps the focus. Tapping the other answer
replaces the first; words you typed under a quote are never replaced. The rule is cautious, and
in doubt only Reply is offered: a single sentence that opens like a yes/no question (`Shall I…`,
`Do you…`, `Is it…`, `Want me to…`, `Est-ce que…`, `Je lance… ?`, `On…`, `Dois-je…`) or ends
with `, OK?` / `, d'accord ?`, with no alternative (`or`, `ou`), no interrogative word (`which`,
`how`, `quel`, `comment`…) and no negation.

A **decision table**, a Markdown table whose rows are numbered questions as an agent often writes
them, gets a panel right under it: **OK to all** refers to the whole table and writes `OK to all`
under it (a second tap takes it back), and each row has **Yes**, **No** and `↳`, which refer to
the row by its number and write `Yes` or `No` under it, or nothing for an answer in words; a row
that asks an open question has `↳` alone. Every answer names the message and the row, even for
the last message: the agent may write another one before you send. Here too everything is composed in the field and you send; on a computer the field takes the focus
after a click, so Enter sends. A table qualifies when it has a
number column (a header `#`, `N°`, `No`, `Num`, `ID` or `Q` over short numbers, each once) and a
question column, known by its header (`Question`, `Decision`, `Choix`…), by cells that all end
with `?`, or by an advice column next to it (`Avis`, `Recommendation`, `Suggestion`…). Any other
table is left as it is.

**Choice buttons.** An agent can offer 1 to 4 answers as buttons (a single one is a one-click
confirm, such as `choices "OK, fix the test"`) with a `wherdr` code block, one
element per line:

````md
Which one should lead the release notes?

```wherdr
choices "Rate limits" | "CSV export" | "Both"
```
````

A tap sends that option at once as your reply, quoted to the last question written before the
block (to the whole message when there is none), the same as typing it; to add words, type your
own reply in the message field instead. The option answered is the one your finger went down
on, even if the page moves before the tap ends (the message field folding as it loses focus),
and from the tap the card takes no other answer while yours is on its way; Cancel on that
message puts the card back live. The buttons stay live
until a sent message answers them, even when the agent wrote another message below (a wake, a
report); then they are greyed, the answer given marked. Several cards in one message (two `choices`, or a
`choices` and a `questions` card) each keep their own answer: answering one leaves the others live. A `wherdr` block with a line wherdr does not understand (a
missing quote, no option or more than four, an option over 120 characters, an unknown kind) shows as ordinary code.
Agents are told 80 characters per option and 200 per question; the cards draw up to 120 and 250, so
a near miss still shows as a card, a long option wrapping inside its button.

**Several questions in one card.** When an agent has several questions at once (a plan to
settle, say), it asks them in one `questions` card instead of a numbered list or one message
each: a `questions` line, then one numbered line per question (up to 8), the question (up to
200 characters) then its 2 to 4 options (up to 80 characters each):

````md
A few things before I start:

```wherdr
questions
1 "Which database?" | "Postgres" | "SQLite"
2 "Keep the old API?" | "Yes" | "No, remove it"
```
````

Tap one option per question (tap it again to take it back), or **Other…** and type your own
answer. On a computer, with the focus in the card, a digit goes to that question and a letter
(`a` to `d`) picks that option and moves to the next one; once the last question is answered
the focus is on **Send**, and a letter there changes the last question. **Send** sends all the answers as one
reply, quoted to the message, one line per question: `1A Postgres`, then `2B No, remove it`: the
number, the option's letter and its text, or your own words, exactly as typed, after the number. Send needs one answer at least; a question left
unanswered is sent as `skip`, and the card says how many will be. **Add a comment**, under the
questions, takes words for the whole card ("yes, and also…"): they go in the same reply, on a
last line of their own, `Note: <your words>`, which the agent is told to read and follow; a
comment alone is enough to send (every question then `skip`). Typing in it or in an Other… field
never triggers the digit and letter keys. Like choice buttons, the card stays
live until you answer it, even under a later agent message, and locked while your reply waits
to be sent (a reopen too); Cancel on that reply puts it back live. Once answered it is greyed with the
answers given and the comment under them. In
Tasks to review, the card in the agent's question answers it the same way.

Above the field, **N questions unanswered** counts the questions of the agent's last message
(and the rows of its decision tables) that your draft does not answer yet; tap it to scroll to
the first one. A question counts once it is quoted, a row once it is answered, quoted or covered
by **OK to all**; when the message asks one thing only, any words you type answer it. The line
goes when everything is answered and when you send, and it never shows for earlier messages,
while the agent is working, or while it waits on a prompt. It hangs from the top edge of the
field, so nothing moves when it comes or goes.

## Settings

**Settings › Conversation** has three tabs, each kept in the address so a link opens it:

- **Display** (`#/settings?section=conversation&tab=display`, the default): default pane view,
  **Copy on select** (selecting text with the mouse, in a conversation or the terminal, copies it at
  once and shows *Copied*; never in a text field; on by default on a computer, off on a phone),
  typewriter, reply style, quoted replies and **Notices**. The typewriter's sample reply sits under **Show me**
  (closed by default; it plays once on opening, ↻ replays it, **Hide** folds it).
- **Dictation** (`#/settings?section=conversation&tab=dictation`): off, on this device (its
  models), online, and the rewrite pass ([Dictation design](dictation.md)). A dictation error's
  **Settings** button opens this tab.
- **Read aloud** (`#/settings?section=conversation&tab=read-aloud`): off by default; choosing a
  voice adds a **Play** button under each reply. A voice chosen earlier on the device is kept.
  The voice list and Test.

Each setting says whether it is saved on this device or follows you on every device.

**Notices** follows you across devices. It covers what omp shows outside its replies (PR monitor
reports, agent messages, processes, diagnostics) and, with every agent, the messages other agents
sent it with `hc send`:

- **Compacted** (default): one line per notice: its icon, its label and its first line, with a PR
  monitor report's link, title and state (*MERGED*), and an agent message's sender and the first
  line of what it says. Click or tap the line to read the rest; a link on it (the PR) opens its
  page instead.
- **Expanded**: shows each notice in full.

A message sent with `hc send` names its sender: the task and role (*SHOP-12 worker*), the coordinator
(*Shop coordinator*), else the terminal (*t7*, *host-b/t7* on another machine), also once that terminal
is finished. A long sender shows whole on hover, and wraps once the message is open. It keeps its time (on a phone, once opened), its photos and files. While it waits in Claude's queue it is not shown.
Open, it has **Copy** and **Reply**, and a selected passage can be quoted, as in the agent's own replies.
A wrapper (`<hc from=…>`) you send from wherdr yourself stays your message, also once the conversation goes on in
another terminal (a restarted worker, a moved task, a coordinator's new terminal). Several wrappers in one text are
one message from the first sender (herdr-core does not escape what it wraps, so a message cannot pass for another
sender's), unless Claude queued them apart; the `<hc …>` and `</hc>` tags left in it show as code, folded or open.

Advisor findings, errors, compaction and branch summaries look the same with both, and so does
every other agent's own notice (Gemini's info, warnings and errors).
