# Notifications

[Documentation](README.md) · [Project](../README.md)

## Notifications

With notifications enabled on a device, wherdr sends a Web Push when an agent **needs you** (its
terminal becomes blocked, or errors) or has **finished** (it goes from working to idle or done).
These come from herdr-core's events, with herdr-app's rules: nothing for a sub-agent (a terminal
with a parent), one push per request and one per finished turn, only if the state still holds after
a short settle (4 seconds), and none for an agent currently on screen. An agent that asks again
after its first request was answered notifies again, in the same turn too. A status that leaves
its wait for less than the settle and comes back is the same request, unless herdr-core names
another permission: a second question asked that fast after the first is not told apart. Details in
[herdr-core › Notifications](core.md#notifications).

**Do not disturb** (top of Settings → Notifications) stops every push, for this device or for all
devices, for 1 hour, until 8 am or until turned back on. The server applies it before sending and
keeps it across restarts (`data/quiet.json` for all devices). While it is on, the agent list
shows one line, “Notifications silenced until 08:00”, that opens these settings (a crossed-out bell
under the counters when the list is collapsed).

**Private notifications** (Settings → Notifications, off by default) makes every push say only
“wherdr · An agent needs you”: no message, question, task or terminal title, link or project
name, so nothing private shows on a lock screen. A tap opens the app. It applies to every
device (`privateNotifications` in `settings.json`), the test notification included.

On Android, the status bar shows wherdr's mark in one colour (`/icons/badge-96.png`), and the
notification itself keeps the app icon. Android draws only that image's transparency, so a
replacement in `BRANDING_DIR` (`icons/badge-96.png`) must be white on transparent. A device that
already gets notifications takes a new image with the app's next update, without enabling them again.

**A notification closes by itself** on a device whose app is open, once what it tells is read or
over. An agent's: when you read its conversation on that device, when it no longer waits for you,
or when its finished turn was marked read elsewhere. The grouped *decisions wait for you*: when none
of the decisions it counts waits any more (opening one of them changes nothing). The app looks when
it opens or comes back, then every 10 seconds; while it is closed, notifications stay. An agent's
stays too while its state is not sure: its machine offline or reconnecting, or its wait gone for
less than the settle. So do these, until you swipe them away: those shown before this version; the other kinds (*needs you now*, a
stalled task, a coordinator not answering); a grouped one of more than 100 decisions; those of an
agent wherdr no longer lists. A question only the agent's screen shows (a folder to trust, a Codex
question asked while it works) closes only when you read its conversation.

**On an iPhone or iPad this is not guaranteed.** A new notification is meant to replace the older one
about the same thing (they share a tag), but iOS does not do it reliably
([WebKit bug 258922](https://bugs.webkit.org/show_bug.cgi?id=258922)): both may stay in the
notification centre. One may also stay there once it is read or over: swipe it away.

Every push goes through the same rules: the grouped *decisions wait for you* push leaves out
the types switched off and the projects whose coordinator is muted, and *the coordinator is not
answering* follows that coordinator's exception, like an agent's push.

One thing sends one push, and every new need pushes. A task that waits for you tells it itself:
its agent's own push is left out. A permission or question that begins while its task's *needs
you now* push is open is a new need: it goes into the grouped push. So is the next question or
permission of the same agent once the one before was answered. To know, the finish of a
worker or reviewer is held 90 seconds, longer while its question is left to its coordinator; the
switches count as they are when it is sent. It is dropped when a push about its task went out,
before or after it, for what that same turn handed over or still asks; not when that push was
switched off or reached no device, and not for a turn that began after it. A finish still held
when the server restarts is lost.

The server's log has a line for each push, with its tag, title (the generic one under Private
notifications) and number of devices.

## A default and exceptions

Settings → Notifications stores one policy, synchronized across devices
(`notificationRules` in `settings.json`): **a default for everything, and
exceptions to that default**. Each is one of three:

- **None**: no push of the types below.
- **All**: a push for all of them.
- **Custom** (the default): a push for the types you switch on. Its switches show right under
  the choice, and are kept while you are on None or All. All off or all on, it stays Custom.

| Type | Sent when | Custom, at first |
|---|---|---|
| **An agent asks you something** | a question, a permission or a login; a coordinator's proposal; a coordinator, woken or not, whose last message has a card to answer (once while that question stays open, until you write to it); a usage limit lifted, or a resume at the reset that did not go through | on |
| **A task is ready for you** | a step waits for your button (review, approve, merge), or for your choice after failed reviews; a webhook's task is set aside for you | on |
| **A task is stuck** | it stopped, stalled, failed an action or passed its time limit; its plan lines were not ticked; its coordinator does not answer | on |
| **An agent you talk to finished** | your own agents; Alfred or a coordinator, once per message you send it or card you click; your message sent at the reset | on |
| **A task's worker or reviewer finished** | each time one ends its turn | off |
| **An automation or scheduled run finished** | an agent of a task an automation added; a coordinator's turn started by wherdr or another agent | off |

The first four types on is a new install's default. An install from before these choices that
never changed its notifications keeps sending what it did: Custom with all six types on. Settings
saved before this keep sending the same pushes too: with everything off they are None, with
everything on All, and any other choice is Custom with the same types on.

The screen reads top to bottom:

1. **Do not disturb** turns off every notification, no exceptions: the default and
   the exceptions are ignored while it is on.
2. **Default (applies to everything)**: None, All or Custom, one line that says what it does
   now, and the switches while it is Custom.
3. **Exceptions**: **Add an exception** picks an agent conversation, with its own None, All or
   Custom (an agent's has one switch for its finish, whatever it works for);
   removing one goes back to the default. Right-click → **Notifications** on an agent sets its
   exception: None, All or Custom, **Mute for 1 hour / 8 hours** and **Follow the default**.
   Alfred's or a project coordinator's exception belongs to the coordinator, not its
   conversation: it is listed under its current name (**Alfred**, **SHOP coordinator**) and
   still applies after a restart or on another machine. Coordinator exceptions saved by older
   versions move to Alfred (the main coordinator) or to their project's coordinator; those of
   a machine coordinator or a removed project are dropped, since nothing can match them. An
   exception on a machine wherdr no longer knows shows **Unknown machine**.
4. **This device's notifications** only asks this browser or phone for permission to
   show push notifications, and shows whether it is allowed, blocked or not asked yet.
   While this device has no subscription, the card comes first in the section with one
   main button, **Enable notifications**; once on, it goes back to the end with **Send a test
   notification**.
   Below it, every registered device is listed with the result of the last push sent to it:
   delivered, expired (404/410: the browser dropped the subscription), rejected (401/403),
   push service unreachable, or failed with its HTTP status. Each device keeps its own result,
   so one device's success never hides another's failure. An expired device is no longer
   tried; **Remove** forgets it (otherwise it goes away on its own after 30 days). Only the
   time, the class and the status code are stored in `data/push.json`, never the push
   service's response.

An open conversation suppresses push to **every** device while the page is visible,
focused and recently used (within two minutes). A WebSocket heartbeat renews a
30-second lease every 10 seconds. Hiding, closing, losing the connection or leaving
an idle tab stops renewing it; push resumes when the last lease expires. The global
Do not disturb setting and notification deduplication still apply.

## v2 only

In wherdr v2 on Herdr, wherdr also relays `herdr notification show` notices (as a passive Herdr
client). herdr-core has no such notices.
