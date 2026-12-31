# Design rules

This is the single design reference for wherdr interface changes. Follow the
existing app rather than introducing a second visual system. Source examples below
are in [main.css](../app/assets/css/main.css), unless linked separately.

## Structure and typography

Keep the brutalist herdr.dev style: square corners and thin, 1 px rules separating
surfaces. Use the existing font tokens: Archivo for display headings (`--display`),
Inter for body text (`--sans`), and JetBrains Mono for technical text and labels
(`--mono`). Labels are uppercase mono, with the existing letter spacing; do not
uppercase body copy. Examples: `.hw-sheet-title`, `.menu-group`, `.task-chip` and
the `--font-display`, `--font-sans`, `--font-mono` definitions.

## Theme colors

Use theme variables only in interface styling: `--text`, `--text-2`, `--muted`,
`--dim`, `--line`, `--line-soft`, `--accent`, `--on-accent`, `--bg`, `--surface`
and the semantic state tokens. Do not add hardcoded hex, RGB or named colors to
components. Palette values belong in the theme definitions in `main.css` and
[themes.ts](../app/utils/themes.ts); themes can override the state colors too.
Project key badges ([ProjectBadge.vue](../app/components/ProjectBadge.vue)) take
one of 12 fixed `--project-<color>` tokens (`PROJECT_COLORS` in
[projectKey.ts](../shared/pm/projectKey.ts)), mid-tones readable on dark and light; a
workspace member's badge has a dashed border.
Examples: `.menu button:active` uses `--surface-2`, `.task-chip` uses `--line`,
and `.card-state.working` uses `--working`.

## Agent and pane state

Use the small square indicator, never a circle, rounded dot or circular status
icon. Reuse `.card-state i` or `.pill i`, as in
[AgentCard.vue](../app/components/AgentCard.vue) and
[AgentView.vue](../app/components/AgentView.vue). Their base size is **7 × 7 px**.
Keep the label alongside the indicator so color is not the only signal.

| State | Theme token | Shape and behavior | Source example |
| --- | --- | --- | --- |
| Ready (`idle` in CSS) | `--idle` (green by default) | Hollow square, inset outline | `.card-state.idle i`, `.pill.idle i` |
| Working | `--working` (purple by default) | Filled square, 1.3 s pulse | `.card-state.working i`, `.pill.working i` |
| Blocked | `--blocked` (orange by default) | Filled square, 0.9 s pulse | `.card-state.blocked i`, `.pill.blocked i` |
| Done | `--done` (green by default) | Filled square | `.card-state.done`, `.pill.done` |
| Inactive | `--muted` | Hollow square | `.pill.inactive i` |
| Unknown / shell (card dot only: on the home, no status counts as Ready) | `--dim` | Filled square | `.card-state.unknown`, `.card-state.shell`, `.pill.unknown`, `.pill.shell` |

Preserve the existing deliberate size variations rather than copying them into a
new status system: `.card-state.blocked i` is 8 px; compact home lead indicators
are 9 px (10 px when blocked) under `.card.compact.home-lead`. The shape remains
square. The color names above describe the default Titanium palette, not fixed
colors to impose on other themes.

### Home list rows

On Home, each agent line starts with that agent's own state square, then its logo: a loose
agent's row, and on a task's row each agent's line (worker, reviewer), the square carrying the
state as its tooltip and `aria-label`. An offline agent's square is `--muted`. A status heading
of the Agents section has its state's square too; Ready's is the hollow Ready square, never the
filled Done one. The Ready group has no *Unread* / *Read* sub-labels: unread rows come first,
and their filled square and bold title set them apart from the read ones' hollow square.

The accent left bar (2 px, `::before`) marks the open row only, with a light accent tint
(`color-mix(in srgb, var(--accent) 9%, var(--bg-2))`), the same on Alfred, the coordinators and
the agent rows (`.card.sel`). No state gets a bar: Your turn and Unread are told by their
heading, square, tint and bold title.

## Loading states

Never show a default as if it were the value: while a section's data loads, an
off switch or an empty list would read as real. Show skeletons instead, built from Nuxt UI's `USkeleton`
blocks, with [SettingsSkeleton.vue](../app/components/SettingsSkeleton.vue): muted square
blocks at the size of what comes (rows of a settings card, a switch), a gentle
pulse that stops under `prefers-reduced-motion`, and the buttons that need the
data disabled. A failed load shows its error and *Try again*, never the
defaults. Example: [ProjectsSettings.vue](../app/components/ProjectsSettings.vue).
A view built from several reads waits for all of them before its first paint
(skeletons until then, never the sections that happen to be in), then keeps its
last data on later refreshes: [HomeSkeleton.vue](../app/components/HomeSkeleton.vue).
A complete last-known set counts as all reads: when the device kept every part
the reads have not brought yet, paint them together under the "Connecting…" /
last-known marking, then replace each with its fresh read; with one part missing,
use none and keep the skeletons. A kept part never replaces a fresh one, and none
shows once the app is locked or its offline lease has ended
([useHomeSaved.ts](../app/composables/useHomeSaved.ts)).
The conversation's ([ChatSkeleton.vue](../app/components/ChatSkeleton.vue)) stays
static. Never draw a loading block by hand: use `USkeleton`, which `app.config.ts`
maps to the square, muted, pulsing `.skel` class of `main.css` (never Nuxt UI's
rounded default).

## Instant interactions

A click shows its page at once: the page reads its data itself and shows
skeletons (above) until it is in. Loading data never delays a navigation: never
`await` a request before `navigateTo` when the page can read it, as the Board
button opens `/board` and [BoardView.vue](../app/components/BoardView.vue) then
sends a user without projects on to Settings › Projects. A navigation that must
wait for a request (the conversation of an agent the request starts) keeps the
clicked control busy meanwhile, and goes through `whileHere()`
([whileHere.ts](../app/utils/whileHere.ts)): taken before the `await`, it drops
the navigation once any newer navigation happened (another page, a query change
such as Settings opened beside a conversation, even a return to the same page),
so a late answer never moves the user away from where they went.

## Icons and buttons

Use Lucide icons (`i-lucide-*`) for interface actions. Reuse the icon already used
for the same action; search existing components before choosing one.

| Action | Icon | Existing example |
| --- | --- | --- |
| Send | `i-lucide-arrow-up` | `UChatPromptSubmit` in [Composer.vue](../app/components/Composer.vue) (Nuxt UI submit icon) |
| Back | `i-lucide-chevron-left` | [AgentView.vue](../app/components/AgentView.vue), `.back` |
| More / options | `i-lucide-ellipsis` | [SpaceMenu.vue](../app/components/SpaceMenu.vue), `.space-menu` |

Agent branding and the existing `i-herdr-stop` glyph in `Composer.vue` are not
alternative action icon libraries to extend.

Buttons have square corners: no circular or pill-shaped buttons. Use existing
Nuxt UI controls with the app's classes, such as `.mono-btn`, `.icon-btn` and
`.task-sheet-actions > button`, rather than introducing a new button style.

Switches (`USwitch`) are green when on, in every theme: `app/app.config.ts` makes
`success` their default color, so give them no `color`. Size `xl` in Settings
rows, `lg` in windows.

A choice among **2 to 4 options** in Settings is a segmented control, never radio
rows or a select: [SettingsChoice.vue](../app/components/SettingsChoice.vue), a
single-choice `UToggleGroup` drawn by `.hw-seg` as a compact segmented button, not
tabs: as wide as its options (never full width), always one row, about a normal
button's height, square cells under 1 px rules, uppercase mono labels with a small
Lucide icon left of the label where one helps. The chosen option is filled (accent
background, `--on-accent` text), with no bar on top. On a narrow phone the cells
and letters tighten and a long label wraps inside its cell, never into a grid.
The chosen option's description shows under it, and tapping it again keeps
it. Examples: Appearance › Theme (Dark, Light, System), the Typewriter, a Pace
account's mode, a notification level, *Files shown from conversations*, and in a
project's sheet its placement, repository visibility and workspace instructions.
Five options or more stay a `USelect`: a list that can grow (Settings › Projects'
tab filter) passes through `SettingsChoice` anyway, which turns into a select
past 4. On/off stays a switch.

Every touch target must be at least **44 × 44 px**. The drawn control can be
smaller if its actual hit area reaches that minimum. Example: `.prompt-send` is
32 px with `::after { inset: -8px }`, producing a 48 px hit area. Reserve space
for the expanded target: it must not overlap a neighbor's hit area. Coarse-pointer
`.icon-btn` controls are 44 × 44 px; `.hw-sheet-handle` draws a small bar within
a 44 px-high button. To reach 44 px by touch without drawing a bigger control,
use `.hit-44` (end of `main.css`): an invisible `::before` of at least 44 × 44 px
centred on the control. Settings' controls drawn for a mouse (Nuxt UI `sm` buttons,
the ⠿ handles, A− / A+) get it there by selector. Check hit geometry, not just the
visible icon.

## Phone headers and sheets

Phone header bars must be **44 px high**, excluding safe-area insets. Build around
the existing 44 px `.icon-btn` controls and `.agent-top` structure; do not add
padding that unnecessarily increases the bar height. These selectors are the
integration points, not evidence that every current header already meets this rule.

Reuse [AppSheet.vue](../app/components/AppSheet.vue) for drawers and sheets:
it is Nuxt UI's `UDrawer` on the phone and `UModal` on a computer (same props and
slots, `PHONE_QUERY` decides), restyled by `.hw-sheet` / `.hw-scrim` (square, no
library rounding). Outside tap and downward swipe close a phone sheet (the
drawer's own drag, from the handle, the header or the content scrolled to its
top); the handle also supports tap, and Escape closes either. On a phone the back
gesture closes the topmost open window first (a sheet, the menu, a confirmation,
search, the interactive terminal; `useSheetBack`), and only then navigates. A
sheet keeps the layout it opened with until it closes: rotating a large phone to
a wide landscape does not swap the drawer for a window or lose what is typed. On open, focus goes
to the sheet itself (no outline), not to its handle or first button; Tab reaches
the buttons, which keep their keyboard focus ring; the focus stays inside while
it is open and returns where it was on close. Every sheet, with a title or not,
shows AppSheet's square close cross (`.hw-sheet-close`, `i-lucide-x`, ghost): a
44 px square at the header's right, centred on the title's first line
(`--head-line`), the drawn cross on the content's right edge, on the phone and
on a computer; a sheet without a title keeps a header row with the cross only.
Do not draw another. A sheet's own header controls (a project's ⋯ menu) go in
AppSheet's `actions` slot, just before the cross. The handle is AppSheet's own `.hw-sheet-handle` (36 × 4 px bar in a
44 px target), not the drawer's. Full-screen
`screen` views disable sheet dragging, so retain an explicit navigation action
when using that mode.

Sheets and settings pages never scroll sideways, and have **one vertical
scroll**, the sheet's body: a tab's content takes its natural height, with no
inner scroll box. That scroll ends at the sheet's bottom edge: the gap under
the last element and the phone's home bar room are padding inside it
(`--sheet-end` on `.hw-sheet`, on the footer when the sheet has one), never a
band under the scrolled content; a sheet's own content adds no bottom padding.
A bar pinned at the bottom of the scroll (`position: sticky; bottom: 0`, a
task's To do buttons on the phone, the folder picker's buttons) is the body's
last element and carries that padding itself; the body then has none, so the
bar sits on the sheet's edge and nothing scrolls under it.
Home's list follows the same rule: its scroll runs to the screen's bottom edge,
under the floating **+ New** (`.fab-wrap`, `position: absolute`), and its bottom
padding (the button's height plus the safe area) lets the last card scroll clear
of the button; no footer band is reserved for it.
What could overflow shrinks, wraps or is ellipsized: grid
and flex children get `min-width: 0` (`minmax(0, 1fr)` tracks), long names and
paths wrap with `overflow-wrap: anywhere`, fields are `w-full` or
`min(100%, …)`. The one exception is a row meant to be swiped (the phone's row
of screenshots in a task's To do). Scrollbars are the app's, set once in
[main.css](../app/assets/css/main.css): thin, in the theme's line color, never
the browser default; a strip of chips may hide its bar instead. On a computer
the project and task sheets are 920 px wide. The check is
[core-sheets.spec.ts](../tests/e2e/core-sheets.spec.ts).

Reuse [MenuSheet.vue](../app/components/MenuSheet.vue), `.menu`, `.menu-group`,
`.menu-sep` and `.menu-note` for action lists and grouped menus. MenuSheet draws its
items as `.menu.rows`: square full-width rows (52 px, `--surface`, a 1 px `--line`
between rows and around each block, `--surface-2` when pressed or focused), a
`separator` starting a new block 12 px below, a `group` as the block's mono label,
`nav` items ending with a chevron, and no Cancel row (the header's cross closes it;
Cancel stays only beside another button, as in a confirmation or a form); `openMenu`'s third
argument puts a project's key badge before the title. Use
[SpaceMenu.vue](../app/components/SpaceMenu.vue) as the example of a menu that
adapts between phone sheets and desktop dropdowns. Avoid parallel sheet or menu
implementations.

## Text and layout checks

Follow [Contributing: Conventions](../CONTRIBUTING.md#conventions) for English
only interface text and `t()` / `tl()` usage; French translations are optional. Do not duplicate
those translation rules here. Examples: the translated Send label in
[Composer.vue](../app/components/Composer.vue) and Back in
[AgentView.vue](../app/components/AgentView.vue).

For every interface change, inspect the layout on an iPhone-sized phone and a
computer (iPhone 13 and 1440 × 900 are the repository's screenshot sizes). Check
text wrapping, header height, touch targets and their neighbors, menu and sheet
dismissal, scrolling, keyboard and safe areas. Use the existing responsive
`.agent-top` and `.hw-sheet.screen` styles as integration examples. Follow the
[device guide](devices.md) and the [iOS convention](../CONTRIBUTING.md#conventions);
use the isolated demo screenshot workflow in
[Contributing](../CONTRIBUTING.md#the-browser-demo) for visual evidence.

**Nothing scrolls sideways: a sheet's or a page's content never exceeds its
width.** Use no negative horizontal margin (`margin-left`, `margin-right`, a
shorthand's sides, Tailwind `-mx-*`): to align an icon or a swatch inside a
larger touch target, place it inside with padding or `justify-items: start`.
One stays only when its parent clips (`overflow: hidden`) or has at least that
much padding, and its line then says why: `/* overflow-safe: <why> */`.
[tests/negativeMargins.test.ts](../tests/negativeMargins.test.ts) fails on any
other in `app/`.
