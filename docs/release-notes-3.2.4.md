wherdr 3.2.4 makes sending and recovery dependable: a message is never typed twice, merged or lost, a message a Stop took back can be sent again, and agents and coordinators come back after a reboot or a herdr-core restart instead of leaving a bare shell. The board opens much faster and paints active work first, and **To review** opens a task's own files, links and screenshots. Thanks to [@simonsmallchua](https://github.com/simonsmallchua), [@tianenfield](https://github.com/tianenfield) and [@followcat](https://github.com/followcat) for a large share of this release. Update as usual: the banner's *Update with Alfred*, or `update.sh 3.2.4` in the install folder.

## Fixed

**Sending: never typed twice, merged or lost.** The server never types a message it already delivered, and re-sending a long message or one with uploads asks first. *Retry* after an uncertain send is refused rather than typed twice, two tabs no longer take each other's sends, two messages sent in a row reach the agent as two messages, and messages held while Codex installs survive a reload. (#1119, #1126, #1145, #1147)

**A message a Stop took back can be sent again.** Stopped before Claude replied, the message comes back into the field and sending it again is no longer refused as *Already sent*. A message still sitting in Claude's input reads *Not sent* instead of sent, and a delivered message never comes back as *Not sent*. (#1165, #1125, #1149)

**Recovery after a reboot or a herdr-core restart.** Agents started by wherdr resume their own conversation after a reboot. A worker herdr-core could not resume no longer stays *Working* with no agent: the engine starts it again. A coordinator kept across a restart counts as stopped, with *Resume*, and nothing is typed into the shell left in its place. (#1122, #1169, #1163)

**Stuck tasks go on.** A task sent back after its PR was merged goes on with a new branch and PR, pm actions retry when herdr-core is busy, and a task's declared files are kept while it has changed nothing yet. (#1112, #1120, #1152)

**And more.** A pipeline watch shows when its status command hits the 60-second limit, thanks to [@tianenfield](https://github.com/tianenfield) (#1167); a Claude coordinator's first message arrives as a prompt (#1133); a task file missing step fields no longer breaks the board (#1115); Claude's add-dir trust prompt is a card you can answer (#1142); an open terminal no longer leaves a phantom draft that delays later sends, and another machine's agent cards show their real *since* time (#1124); and choices, the image viewer and the message field behave on a phone.

## New

**To review: files, links and screenshots.** A task waiting for you lists, as chips, the files of its folder (opened read-only in wherdr's own viewer), the links its step and report name, and its screenshots. Thanks to [@simonsmallchua](https://github.com/simonsmallchua). (#1076, #1164)

**Mark done.** Finish a started task where it stands, with no step action run, for tasks with nothing to land or verify. Thanks to [@simonsmallchua](https://github.com/simonsmallchua). (#1074)

**Background jobs.** The *N shells running in the background* line of a Claude Code conversation opens its background shells, agents and monitors with their latest output, and *Stop* ends one. Claude Code's recap shows as a quiet line. (#1123, #1128, #1130)

**A direct reply to a task's agent is told.** A message you send to a task's worker or reviewer is logged on the task and shown on its sheet, and its coordinator hears it at its next wake. Thanks to [@simonsmallchua](https://github.com/simonsmallchua). (#1078)

**A comment with your answers.** A questions card has an *Add a comment* field, sent with the answers. (#1121)

**For projects and integrations.** Choose per project how long idle agents are kept (#1155), let *On state change* run at every new wait (#1150, #1161), read what tasks did while you were away (`GET /api/pm/events`, #1136) and the board's light summary (#1140), refresh Codex quotas on demand (#1134, #1151), and let plugins read core documents their manifest declares (#1127). Thanks to [@tianenfield](https://github.com/tianenfield), [@simonsmallchua](https://github.com/simonsmallchua) and [@followcat](https://github.com/followcat).

## Improved

**The board opens much faster.** It no longer sends every task ever made, paints its last known cards at once, reads active work first and Done after, shows the 20 latest done cards, and a quiet poll redraws nothing. (#1157, #1158, #1159, #1160)

**One waiting count everywhere.** *n waiting for you* follows the same rule on every screen, and a task whose agent is working does not count. Thanks to [@simonsmallchua](https://github.com/simonsmallchua). (#1070)

**On the phone and elsewhere.** The back gesture closes the top sheet, rotating keeps a sheet's content, an offline machine shows on its cards, choices cards draw longer options, and the ⌘K palette shows coloured badges. (#1146, #1138, #1137, #1114)

[Full changelog](https://github.com/afloury/wherdr/blob/v3.2.4/CHANGELOG.md)

Join us on Discord: https://discord.gg/ky36WYmtVE
