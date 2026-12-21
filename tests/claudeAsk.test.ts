// Claude Code's AskUserQuestion box as a choice card.
// Fixtures: claude-ask-bar, claude-ask-window and claude-ask-typed are real
// screens of Claude Code 2.1 (Herdr test session; the window ones in a short
// pane); claude-ask-long rebuilds the shape of a user report (question wrapped
// without the "│" bar, descriptions on several lines); claude-ask.jsonl is a
// made-up transcript with the pending call behind those screens.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CLAUDE_CHAT, CLAUDE_FREE, completeClaudeAsk, keysFor, parseChoices, pendingClaudeAsk, screenChoices, type ClaudeAsked } from '../server/utils/choices'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const asked = () => pendingClaudeAsk(fx('claude-ask.jsonl').split('\n'))
const QUESTION = 'How would you prefer to store and manage your data in your project? Consider factors like data persistence, performance characteristics, ease of implementation, scalability requirements, and maintenance overhead. Which approach best aligns with your project\'s needs and constraints?'

describe('parseChoices on AskUserQuestion', () => {
  it('reads the reported screen: wrapped question, multi-line descriptions, free answer, separator', () => {
    const c = parseChoices(fx('claude-ask-long.txt'))!
    expect(c.question).toBe('Which of these approaches should the next thread take for the storage layer, given that the cache already holds most of the data and the sync job runs every five minutes?')
    expect(c.cursor).toBe(0)
    expect(c.options.map(o => o.label)).toEqual(['Keep the current cache (Recommended)', 'Move everything to the database', 'Split by data type', CLAUDE_FREE, CLAUDE_CHAT])
    expect(c.options[0]!.hint).toBe('Smallest change: the cache stays the single source of truth and the sync job only fills the gaps it finds.')
    expect(c.options[3]).toMatchObject({ free: true, hint: null, n: 4 })
    expect(c.options[4]!.free).toBeUndefined()
    // Herdr sees Claude as blocked: strict or not, the same card.
    expect(parseChoices(fx('claude-ask-long.txt'), { strict: true })).toEqual(c)
  })

  it('reads the question behind Claude\'s "│" bar', () => {
    const c = parseChoices(fx('claude-ask-bar.txt'))!
    expect(c.question).toBe(QUESTION)
    expect(c.options.map(o => o.n)).toEqual([1, 2, 3, 4, 5])
    expect(c.options[2]!.hint).toBe('Use a SQL or NoSQL database for data storage. Provides robust persistence, advanced querying capabilities, transaction support, and excellent scalability. More complex setup but handles large datasets and concurrent access reliably. Production-grade approach.')
  })

  it('reads a window on the options (short pane): numbers with gaps', () => {
    const c = parseChoices(fx('claude-ask-window.txt'))!
    expect(c.options.map(o => [o.n, o.label])).toEqual([[1, 'In-Memory Storage'], [5, CLAUDE_CHAT]])
    expect(c.cursor).toBe(0)
    // Keys counted on the numbers: 4 options further down.
    expect(keysFor(c, 1)).toEqual(['down', 'down', 'down', 'down', 'enter'])
  })

  it('reads the ↑ marker and the text typed in place of "Type something."', () => {
    const c = parseChoices(fx('claude-ask-typed.txt'))!
    expect(c.options.map(o => o.n)).toEqual([2, 3, 4, 5])
    expect(c.options[2]).toMatchObject({ label: CLAUDE_FREE, hint: 'Mixed approach', free: true })
    expect(c.cursor).toBe(2)
  })

  it('still refuses a numbering that goes back (history above a list)', () => {
    expect(parseChoices(['  3. Old item', '  4. Old item', '', '❯ 1. Yes', '  2. No'].join('\n'))).toBeNull()
    expect(parseChoices(['❯ 2. Yes', '  1. No'].join('\n'))).toBeNull()
  })
})

describe('pendingClaudeAsk / completeClaudeAsk', () => {
  it('keeps only the unanswered call, with every question', () => {
    const a = asked()
    expect(a.map(q => q.question)).toEqual([QUESTION, 'Which extras should be enabled?'])
    expect(a.map(q => q.multi)).toEqual([false, true])
  })

  it('fills the options hidden by a window, with their whole descriptions', () => {
    const c = completeClaudeAsk(parseChoices(fx('claude-ask-window.txt'))!, asked())
    expect(c.question).toBe(QUESTION)
    expect(c.options.map(o => o.label)).toEqual(['In-Memory Storage', 'File-Based Storage', 'Database', CLAUDE_FREE, CLAUDE_CHAT])
    expect(c.options.map(o => o.n)).toEqual([1, 2, 3, 4, 5])
    expect(c.options[3]!.free).toBe(true)
    expect(c.options[1]!.hint).toMatch(/^Persist data to files on disk/)
    expect(c.cursor).toBe(0)
    expect(keysFor(c, 2)).toEqual(['down', 'down', 'enter'])
  })

  it('keeps the cursor and the typed text of a window further down', () => {
    const c = completeClaudeAsk(parseChoices(fx('claude-ask-typed.txt'))!, asked())
    expect(c.cursor).toBe(3)
    expect(c.options[3]).toMatchObject({ label: CLAUDE_FREE, hint: 'Mixed approach', free: true })
    expect(keysFor(c, 0)).toEqual(['up', 'up', 'up', 'enter'])
  })

  it('leaves the screen as read when the options are not those of the call', () => {
    const shown = parseChoices(fx('claude-ask-long.txt'))!
    expect(completeClaudeAsk(shown, asked())).toBe(shown)
    expect(completeClaudeAsk(shown, [])).toBe(shown)
  })

  it('completes the screen re-read before answering, for Claude only', () => {
    expect(screenChoices(fx('claude-ask-window.txt'), 'claude', asked())!.options).toHaveLength(5)
    expect(screenChoices(fx('claude-ask-window.txt'), 'codex', asked())!.options).toHaveLength(2)
  })

  it('still reads the earlier AskUserQuestion fixture', () => {
    const c = screenChoices(fx('claude-ask.txt'), 'claude', [])!
    expect(c.options.map(o => o.label)).toEqual(['Pomme', 'Poire', 'Banane', CLAUDE_FREE, CLAUDE_CHAT])
    expect(c.options[3]!.free).toBe(true)
  })
})

describe('AskUserQuestion with several questions', () => {
  it('reads the single-choice tab under the tab header', () => {
    const c = parseChoices(fx('claude-ask-tabs-1.txt'))!
    expect(c.question).toBe('What is your favourite colour?')
    expect(c.options.map(o => o.label)).toEqual(['Red', 'Green', 'Blue', CLAUDE_FREE, CLAUDE_CHAT])
    expect(c.multi).toBeUndefined()
    expect(keysFor(c, 1)).toEqual(['down', 'enter'])
  })

  it('reads checkboxes, with Submit in its place in the list', () => {
    const c = parseChoices(fx('claude-ask-tabs-2.txt'))!
    expect(c.multi).toBe(true)
    expect(c.question).toBe('Which pets do you like?')
    expect(c.options.map(o => [o.label, o.checked, o.n])).toEqual([
      ['Cat', false, 1], ['Dog', false, 2], ['Fish', false, 3], [CLAUDE_FREE, false, 4], ['Submit', undefined, 5], [CLAUDE_CHAT, undefined, 6],
    ])
    expect(c.options[3]).toMatchObject({ hint: null, free: true })
    // A box is toggled with Space, Submit and Chat are confirmed with Enter.
    expect(keysFor(c, 1)).toEqual(['down', 'space'])
    expect(keysFor(c, 4)).toEqual(['down', 'down', 'down', 'down', 'enter'])
    expect(keysFor(c, 5)).toEqual(['down', 'down', 'down', 'down', 'down', 'enter'])
  })

  it('keeps the card with the cursor on Submit, and the boxes ticked', () => {
    const c = parseChoices(fx('claude-ask-tabs-submit.txt'))!
    expect(c.options[c.cursor]!.label).toBe('Submit')
    expect(c.options.filter(o => o.checked).map(o => o.label)).toEqual(['Cat', 'Dog'])
    expect(keysFor(c, 2)).toEqual(['up', 'up', 'space'])
    expect(keysFor(c, c.cursor)).toEqual(['enter'])
  })

  it('leaves checkboxes as read (no completion from the call)', () => {
    const c = parseChoices(fx('claude-ask-tabs-2.txt'))!
    expect(completeClaudeAsk(c, asked())).toBe(c)
  })
})

describe('AskUserQuestion review step', () => {
  it('shows the answers under "Submit answers"', () => {
    const c = parseChoices(fx('claude-ask-tabs-review.txt'))!
    expect(c.question).toBe('Ready to submit your answers?')
    expect(c.options.map(o => o.label)).toEqual(['Submit answers', 'Cancel'])
    expect(c.options[0]!.hint).toBe('Green · Cat, Dog, Fish')
  })
})

// One multiSelect question alone (the reported case): real screens of Claude
// Code 2.1.287 (Herdr test session, made-up content), a normal pane, a short one,
// a free answer typed in place, and claude-ask-multi.jsonl behind them.
describe('AskUserQuestion with a single multiSelect question', () => {
  const fruits = () => pendingClaudeAsk(fx('claude-ask-multi.jsonl').split('\n'))

  it('reads the whole box: boxes, free answer, Submit, Chat about this', () => {
    const c = parseChoices(fx('claude-ask-multi.txt'))!
    expect(c.multi).toBe(true)
    expect(c.question).toBe('Which fruits should go in the salad?')
    expect(c.options.map(o => [o.n, o.label, o.checked])).toEqual([
      [1, 'Apple', false], [2, 'Banana', false], [3, 'Mango', false], [4, 'Kiwi', false],
      [5, CLAUDE_FREE, false], [6, 'Submit', undefined], [7, CLAUDE_CHAT, undefined],
    ])
    expect(c.options[0]!.hint).toBe('Crisp and sweet')
    expect(c.options[4]!.free).toBe(true)
    expect(parseChoices(fx('claude-ask-multi.txt'), { strict: true })).toEqual(c)
    expect(keysFor(c, 2)).toEqual(['down', 'down', 'space'])
    expect(keysFor(c, 5)).toEqual(['down', 'down', 'down', 'down', 'down', 'enter'])
  })

  it('numbers Submit after the options hidden by a window (short pane)', () => {
    const c = parseChoices(fx('claude-ask-multi-window.txt'))!
    expect(c.options.map(o => [o.n, o.label])).toEqual([[1, 'Apple'], [2, 'Banana'], [6, 'Submit'], [7, CLAUDE_CHAT]])
    expect(keysFor(c, 2)).toEqual(['down', 'down', 'down', 'down', 'down', 'enter'])
  })

  it('completes a window from the pending call, keeping ticks seen earlier', () => {
    const checks = new Map()
    const full = parseChoices(fx('claude-ask-multi.txt'))!
    // Mango ticked while it was on screen…
    completeClaudeAsk({ ...full, options: full.options.map(o => (o.label === 'Mango' ? { ...o, checked: true } : o)) }, fruits(), checks)
    // …then the pane got short: Mango is hidden.
    const c = completeClaudeAsk(parseChoices(fx('claude-ask-multi-window.txt'))!, fruits(), checks)
    expect(c.multi).toBe(true)
    expect(c.options.map(o => [o.n, o.label, o.checked])).toEqual([
      [1, 'Apple', false], [2, 'Banana', false], [3, 'Mango', true], [4, 'Kiwi', false],
      [5, CLAUDE_FREE, false], [6, 'Submit', undefined], [7, CLAUDE_CHAT, undefined],
    ])
    expect(c.options[3]!.hint).toBe('Tangy and bright')
    expect(c.options[4]!.free).toBe(true)
    expect(c.cursor).toBe(0)
    expect(keysFor(c, 3)).toEqual(['down', 'down', 'down', 'space'])
  })

  it('completes a window with the cursor on the free answer', () => {
    const c = completeClaudeAsk(parseChoices(fx('claude-ask-multi-window-free.txt'))!, fruits())
    expect(c.options).toHaveLength(7)
    expect(c.cursor).toBe(4)
    expect(c.options[c.cursor]).toMatchObject({ label: CLAUDE_FREE, free: true, checked: false })
  })

  it('reads the text typed in place of "Type something", ticked', () => {
    const c = parseChoices(fx('claude-ask-multi-typed.txt'))!
    expect(c.options[c.cursor]).toMatchObject({ n: 5, label: CLAUDE_FREE, hint: 'Pretzels', checked: true, free: true })
  })

  it('shows the answers of the review step', () => {
    const c = parseChoices(fx('claude-ask-multi-review.txt'))!
    expect(c.options.map(o => o.label)).toEqual(['Submit answers', 'Cancel'])
    expect(c.options[0]!.hint).toBe('Chips, Lemonade')
  })
})

// A tall pane (herdr-projects coordinator, 77 rows) keeps the agent's previous
// replies on screen above the box: a numbered list there, at the column of the
// options, used to be taken for options and the whole box was rejected.
// Real Claude Code 2.1.287 screens at 105 columns, made-up content.
describe('AskUserQuestion below a numbered list in an earlier reply', () => {
  it('reads only the box of the first question tab', () => {
    const c = parseChoices(fx('claude-ask-history-tabs.txt'))!
    expect(c.question).toBe('Test 1 (single choice): which colour do you prefer? Also try « Type something » for a free answer.')
    expect(c.options.map(o => [o.n, o.label])).toEqual([[1, 'Blue'], [2, 'Green'], [3, 'Red'], [4, CLAUDE_FREE], [5, CLAUDE_CHAT]])
    expect(c.options[0]!.hint).toBe('Test option A')
    expect(parseChoices(fx('claude-ask-history-tabs.txt'), { strict: true })).toEqual(c)
  })

  it('reads a single multiSelect box with the list further up', () => {
    const c = parseChoices(fx('claude-ask-history-multi.txt'))!
    expect(c.multi).toBe(true)
    expect(c.question).toBe('Which fruits do you like?')
    expect(c.options.map(o => [o.n, o.label])).toEqual([
      [1, 'Apple'], [2, 'Banana'], [3, 'Mango'], [4, 'Kiwi'], [5, CLAUDE_FREE], [6, 'Submit'], [7, CLAUDE_CHAT],
    ])
  })

  it('ignores a list introduced by a sentence, every item at the option column', () => {
    const text = fx('claude-ask-history-tabs.txt').replace('● 1. Pick', '● Plan for the garden:\n  1. Pick')
    const c = parseChoices(text)!
    expect(c.options.map(o => o.label)).toEqual(['Blue', 'Green', 'Red', CLAUDE_FREE, CLAUDE_CHAT])
  })

  it('still reads a list right under its question', () => {
    const text = 'Pick one\n\n  1. Alpha\n❯ 2. Beta\n  3. Gamma\n\nEnter to select · ↑/↓ to navigate · Esc to cancel'
    expect(parseChoices(text)!.options.map(o => o.label)).toEqual(['Alpha', 'Beta', 'Gamma'])
  })
})

// Claude Code 2.1.339+ (recorded on 2.1.353, made-up content): "Ask" header, the free answer last
// and typed in place (`form`), no "Chat about this", "Next" in a form of several questions.
describe('AskUserQuestion of Claude Code 2.1.339+', () => {
  const core = (name: string) => fx(`core-screens/${name}.txt`)
  const FRUIT: ClaudeAsked = { call: 'toolu_1', question: 'Which fruit do you prefer?', multi: false, options: ['Apple', 'Pear', 'Banana'].map(label => ({ label, description: null })) }
  const PETS: ClaudeAsked = { call: 'toolu_2', question: 'Which pets do you like?', multi: true, options: ['Cat', 'Dog', 'Fish'].map(label => ({ label, description: null })) }
  const DRINKS: ClaudeAsked = { call: 'toolu_3', question: 'Which drinks do you like?', multi: true, options: ['Tea', 'Coffee', 'Juice'].map(label => ({ label, description: null })) }

  it('reads a single choice: options, the free answer last, typed in place', () => {
    const c = parseChoices(core('claude-question-2.1.353'))!
    expect(c).toMatchObject({ question: 'Which fruit do you prefer?', cursor: 0, form: true })
    expect(c.options.map(o => [o.n, o.label, o.free])).toEqual([[1, 'Apple', undefined], [2, 'Pear', undefined], [3, 'Banana', undefined], [4, CLAUDE_FREE, true]])
    expect(c.options[0]!.hint).toBe('Crisp and refreshing, sweet to tart')
    // A fixed option: arrows then Enter; the free row: arrows only (the text then goes there).
    expect(keysFor(c, 2)).toEqual(['down', 'down', 'enter'])
    expect(keysFor(c, 3)).toEqual(['down', 'down', 'down'])
    // The text typed in place replaces the placeholder.
    expect(parseChoices(fx('claude-ask-2.1.353-typed.txt'))!.options[3]).toMatchObject({ label: CLAUDE_FREE, hint: 'Kiwi', free: true })
    // The tabs header of several questions reads the same.
    expect(parseChoices(fx('claude-ask-2.1.353-tabs-1.txt'))).toMatchObject({ question: 'What is your favourite colour?', form: true })
  })

  it('reads a multiSelect question: boxes, the free box, Submit (Next in a form)', () => {
    const c = parseChoices(core('claude-question-multi-2.1.353'))!
    expect(c).toMatchObject({ multi: true, form: true, cursor: 0 })
    expect(c.options.map(o => [o.n, o.label, o.checked, o.free])).toEqual([
      [1, 'Cat', false, undefined], [2, 'Dog', false, undefined], [3, 'Fish', false, undefined], [4, CLAUDE_FREE, false, true], [5, 'Submit', undefined, undefined],
    ])
    expect(keysFor(c, 1)).toEqual(['down', 'space'])
    expect(keysFor(c, 3)).toEqual(['down', 'down', 'down'])
    expect(keysFor(c, 4)).toEqual(['down', 'down', 'down', 'down', 'enter'])
    const typed = parseChoices(fx('claude-ask-2.1.353-multi-typed.txt'))!
    expect(typed.options.filter(o => o.checked).map(o => [o.label, o.hint])).toEqual([['Cat', 'Independent, curious and cuddly on its own terms'], [CLAUDE_FREE, 'Hamster']])
    const next = parseChoices(fx('claude-ask-2.1.353-tabs-next.txt'))!
    expect(next.options[next.cursor]).toMatchObject({ n: 5, label: 'Next' })
    expect(next.options.map(o => o.checked)).toEqual([true, false, false, false, undefined])
  })

  it('reads the last step of several questions: the answers under Submit answers', () => {
    const c = parseChoices(fx('claude-ask-2.1.353-review.txt'))!
    expect(c.question).toBeNull()
    expect(c.form).toBeUndefined()
    expect(c.options.map(o => [o.label, o.hint])).toEqual([['Submit answers', 'Colour: Red · Drinks: Tea'], ['Cancel', null]])
  })

  it('completes from the transcript without "Chat about this"', () => {
    const c = completeClaudeAsk(parseChoices(fx('claude-ask-2.1.353-typed.txt'))!, [FRUIT])
    expect(c.options.map(o => [o.n, o.label, o.hint])).toEqual([[1, 'Apple', null], [2, 'Pear', null], [3, 'Banana', null], [4, CLAUDE_FREE, 'Kiwi']])
    expect(c).toMatchObject({ cursor: 3, form: true })
    const m = completeClaudeAsk(parseChoices(core('claude-question-multi-2.1.353'))!, [PETS])
    expect(m.options.map(o => o.label)).toEqual(['Cat', 'Dog', 'Fish', CLAUDE_FREE, 'Submit'])
    const n = completeClaudeAsk(parseChoices(fx('claude-ask-2.1.353-tabs-next.txt'))!, [FRUIT, DRINKS])
    expect(n.options.map(o => o.label)).toEqual(['Tea', 'Coffee', 'Juice', CLAUDE_FREE, 'Next'])
    expect(n.identity).toBeTruthy()
  })

  it('keeps the 2.1.339+ layout once the "Ask" header scrolled out (short pane)', () => {
    const tail = (s: string, n: number) => s.replace(/\s+$/, '').split('\n').slice(-n).join('\n')
    for (const screen of [core('claude-question-2.1.353'), fx('claude-ask-2.1.353-typed.txt')]) {
      const c = completeClaudeAsk(parseChoices(tail(screen, 11))!, [FRUIT])
      expect(c.form).toBe(true)
      expect(c.options.map(o => o.label)).toEqual(['Apple', 'Pear', 'Banana', CLAUDE_FREE])
      expect(keysFor({ ...c, cursor: 0 }, 3)).toEqual(['down', 'down', 'down'])
    }
    const m = completeClaudeAsk(parseChoices(tail(core('claude-question-multi-2.1.353'), 11))!, [PETS])
    expect(m.form).toBe(true)
    expect(m.options.map(o => o.label)).toEqual(['Cat', 'Dog', 'Fish', CLAUDE_FREE, 'Submit'])
  })

  it('reads the plan approval: its feedback typed in place', () => {
    const c = parseChoices(core('claude-plan-2.1.353'))!
    expect(c).toMatchObject({ question: 'Would you like to proceed?', form: true })
    expect(c.options.map(o => [o.label, o.hint, o.free])).toEqual([['Yes, and use auto mode', null, undefined], ['Yes, manually approve edits', null, undefined], ['Tell Claude what to change', null, true]])
    expect(keysFor(c, 1)).toEqual(['down', 'enter'])
    expect(keysFor(c, 2)).toEqual(['down', 'down'])
    expect(parseChoices(fx('claude-plan-2.1.353-typed.txt'))!.options[2]).toMatchObject({ label: 'Tell Claude what to change', hint: 'name it hi.txt', free: true })
    // A feedback too long for one row wraps at the hint's column, in front of the hint
    // (built by hand from the recording: no real wrapped screen yet).
    const wrapped = parseChoices(fx('claude-plan-2.1.353-typed.txt').replace('3. name it hi.txt\n', '3. name it hi.txt and put a second line in it, then\n        print it\n'))!
    expect(wrapped.options[2]).toMatchObject({ label: 'Tell Claude what to change', hint: 'name it hi.txt and put a second line in it, then print it', free: true })
    expect(keysFor(wrapped, 2)).toEqual([])
    // Past the 300-character cut of a hint, still the free answer.
    const rows = Array.from({ length: 6 }, (_, i) => `        row ${i} of a long feedback that keeps going on and on`).join('\n')
    const long = parseChoices(fx('claude-plan-2.1.353-typed.txt').replace('3. name it hi.txt\n', `3. name it hi.txt and more\n${rows}\n`))!
    expect(long.options[2]).toMatchObject({ label: 'Tell Claude what to change', free: true })
    expect(long.options[2]!.hint).toMatch(/^name it hi\.txt and more row 0/)
    expect(long.options[2]!.hint!.length).toBeLessThanOrEqual(300)
    expect(keysFor(long, 2)).toEqual([])
  })
})

// Every screen of the new layout on the first changed version (2.1.339) and the newest one
// recorded (2.1.353), plain text and ANSI (escapes removed): the same cards.
describe('Claude Code 2.1.339 and 2.1.353 recordings, plain and ANSI', () => {
  const FILES: Record<string, Record<string, string>> = {
    '2.1.339': Object.fromEntries(['question', 'question-multi', 'form', 'form-next', 'form-review', 'plan', 'permission'].map(k => [k, `claude-2.1.339-${k}`])),
    '2.1.353': {
      'question': 'core-screens/claude-question-2.1.353', 'question-multi': 'core-screens/claude-question-multi-2.1.353',
      'form': 'claude-ask-2.1.353-tabs-1', 'form-next': 'claude-ask-2.1.353-tabs-next', 'form-review': 'claude-ask-2.1.353-review',
      'plan': 'core-screens/claude-plan-2.1.353', 'permission': 'core-screens/claude-permission-2.1.353',
    },
  }
  // eslint-disable-next-line no-control-regex
  const plain = (ansi: string) => ansi.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
  const rows = Object.entries(FILES).flatMap(([version, files]) => Object.entries(files).flatMap(([screen, file]) =>
    (['txt', 'ansi'] as const).map(ext => ({ version, screen, ext, file }))))

  it.each(rows)('$version $screen ($ext)', ({ screen, ext, file }) => {
    const text = fx(`${file}.${ext}`)
    const c = parseChoices(ext === 'ansi' ? plain(text) : text)!
    const labels = c.options.map(o => o.label)
    const free = c.options.findIndex(o => o.free)
    switch (screen) {
      case 'question':
      case 'form':
        expect(c).toMatchObject({ form: true, cursor: 0 })
        expect(labels.slice(-1)).toEqual([CLAUDE_FREE])
        expect(keysFor(c, free)).toEqual(Array(free).fill('down'))
        expect(keysFor(c, 1)).toEqual(['down', 'enter'])
        if (screen === 'form') expect(c.question).toBe('What is your favourite colour?')
        break
      case 'question-multi':
        expect(c).toMatchObject({ form: true, multi: true, question: 'Which pets do you like?' })
        expect(labels.slice(-2)).toEqual([CLAUDE_FREE, 'Submit'])
        expect(keysFor(c, 0)).toEqual(['space'])
        expect(keysFor(c, free)).toEqual(Array(free).fill('down'))
        break
      case 'form-next':
        expect(c).toMatchObject({ form: true, multi: true, question: 'Which drinks do you like?' })
        expect(c.options[c.cursor]).toMatchObject({ label: 'Next', n: 5 })
        expect(c.options[0]!.checked).toBe(true)
        expect(keysFor(c, c.cursor)).toEqual(['enter'])
        break
      case 'form-review':
        expect(c.question).toBeNull()
        expect(labels).toEqual(['Submit answers', 'Cancel'])
        expect(c.options[0]!.hint).toMatch(/^Colour: \w+ · Drinks: Tea$/)
        expect(keysFor(c, 0)).toEqual(['enter'])
        break
      case 'plan':
        expect(c).toMatchObject({ question: 'Would you like to proceed?', form: true })
        expect(labels).toEqual(['Yes, and use auto mode', 'Yes, manually approve edits', 'Tell Claude what to change'])
        expect(keysFor(c, 2)).toEqual(['down', 'down'])
        break
      case 'permission':
        expect(c.question).toBe('Do you want to proceed?')
        expect(c.detail).toMatchObject({ tool: 'Bash command', command: 'mkdir -p out && date > out/now.txt' })
        expect(c.detail!.description).toMatch(/^Create out directory and write current date to/)
        expect(keysFor(c, 3)).toEqual(['down', 'down', 'down', 'enter'])
        break
    }
  })
})
