# backlot-header

Test plugin for the wherdr plugin API ([docs/plugins.md](../../../plugins.md)) and the
first user of `wherdr.readDoc`: a read-only header widget for
[backlot](https://github.com/followcat/backlot)'s `backlot` core document.

- `manifest.json`, `index.js`: what you install (`index.js` is prebuilt). The
  manifest declares `"docs": ["backlot"]`, the only name the widget reads.
- `src/index.ts`: the source. Rebuild with `npm run build:example-plugin` from the repo root.

**What it shows.** A header button with a count of what needs the person:
permission prompts, stalls, tasks at their rework cap, and backlot's open
cards. Tapping it opens one small block per studio with its title, each role's
state, the first owed step (`next`) and those needs. With no `backlot`
document, or one that is not `backlot/1`, the widget draws nothing.

**What it never does.** It never answers a prompt, sends a message, opens a
terminal or acts on a studio: every button in wherdr's own views stays the
person's. It polls `readDoc('backlot')` every 2 s while the page is visible,
with the ETag, and stops while it is hidden.

Install: copy `manifest.json` and `index.js` to `<DATA_DIR>/plugins/backlot-header/`,
reload the page, and turn Community plugins on. Remove: delete that folder.
