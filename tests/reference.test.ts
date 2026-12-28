import { describe, expect, it } from 'vitest'
import { MESSAGE_MAX, PASSAGE_MAX, POINT_MAX, decisionRef, isRefLine, messageRef, parseRef, pointRef, quoteForNewAgent, refLine, refParts, refSource, refSegments, refsIn, sameRef, taskRef, unreference } from '../shared/reference'
import { addAnswer, addQuote, answerOf, quotesIn } from '../app/utils/questionReply'
import { messageBody } from '../shared/pastedText'

describe('reference line', () => {
  it('writes one line per type: type, reference, excerpt, closing dash', () => {
    expect(refLine(messageRef('Je peux merge la PR', '11:37'))).toBe('↳ Quote message 11:37 : Je peux merge la PR —')
    expect(refLine(pointRef('Shall I merge the branch now?', '11:37'))).toBe('↳ Quote point 11:37 : Shall I merge the branch now? —')
    expect(refLine(decisionRef('3', 'Publish the release notes?', '11:37'))).toBe('↳ Quote decision 11:37 #3 : Publish the release notes? —')
    expect(refLine(decisionRef('1-4', 'Tag today? · Which name?', '11:37', true))).toBe('↳ Quote decisions 11:37 #1-4 : Tag today? · Which name? —')
    expect(refLine(taskRef('Decision:', 'Ship the new theme?'))).toBe('↳ Decision: Ship the new theme? —')
    expect(refLine(taskRef('Décision :', ' Publier le thème ? '))).toBe('↳ Décision : Publier le thème ? —')
  })
  it('leaves the time out when the message has none, and writes nothing without an excerpt', () => {
    expect(refLine(pointRef('The cache is cleared.', null))).toBe('↳ Quote point : The cache is cleared. —')
    expect(refLine(decisionRef('Q 2', 'Keep it?', null))).toBe('↳ Quote decision #Q2 : Keep it? —')
    expect(refLine(pointRef('  \n ', '11:37'))).toBe('')
  })
  it('reads back what it wrote', () => {
    for (const ref of [
      messageRef('Two options: **A** or `B`.', '2:32 PM'),
      pointRef('Move the job to 02:00 — after the backup?', '09:05'),
      pointRef('No time', null),
      decisionRef('3', 'Publish the notes?', '11:37'),
      decisionRef('1-4', 'Tag today? · Which name?', '11:37', true),
      decisionRef('1,4', 'Tag today? · Which name?', '11:37', true, 'k3f2'),
      pointRef('Shall I merge?', '2:32 PM', '07a'),
      // The second card of a message (WHR-802); a point never carries a number.
      { ...messageRef('Two things to settle.', '09:00', 'abc'), n: '2' },
      taskRef('Problem:', 'Export as CSV'),
      taskRef('Question :', 'Export CSV'),
      taskRef('Detail on', 'Export as CSV'),
      taskRef('Retour sur', 'PR 12 — bannière'),
    ]) expect(parseRef(refLine(ref))).toEqual(ref)
    expect(parseRef('↳ Quote point 09:00 #2 : Shall I? —')).toBeNull()
  })
  it('keeps the excerpt readable: plain text, on one line', () => {
    expect(messageRef('## Plan\n- `code` and [a link](http://x)', '11:37').excerpt).toBe('Plan code and a link')
    expect(pointRef('First line\n\n  second   line ', '11:37').excerpt).toBe('First line second line')
  })
})

describe('end of a reference', () => {
  it('ends at the dash that closes the line, whatever the excerpt holds', () => {
    const ref = pointRef('Le cache — celui du serveur — est vidé : on continue ?', '11:37')
    const line = refLine(ref)
    expect(line).toBe('↳ Quote point 11:37 : Le cache — celui du serveur — est vidé : on continue ? —')
    expect(parseRef(line)!.excerpt).toBe('Le cache — celui du serveur — est vidé : on continue ?')
    // An excerpt that ends with a dash of its own.
    expect(parseRef(refLine(pointRef('Wait —', '11:37')))!.excerpt).toBe('Wait —')
  })
  it('is not a reference when words follow the dash on the line', () => {
    expect(isRefLine('↳ Quote point 11:37 : Shall I merge? — yes')).toBe(false)
    expect(isRefLine('↳ Decision: Ship the theme? — yes, on Monday')).toBe(false)
    expect(isRefLine('↳ Quote point 11:37 : Shall I merge? —  ')).toBe(true)
  })
  it('says where the excerpt sits in the line', () => {
    expect(refParts('↳ Quote decision 11:37 #3 : Publish? —')).toMatchObject({ head: '↳ Quote decision 11:37 #3 : ', tail: ' —' })
    expect(refParts('↳ Décision : Publier ? —')).toMatchObject({ head: '↳ Décision : ', tail: ' —' })
  })
})

describe('long excerpts', () => {
  it('cuts the start of a long message with "…"', () => {
    const ref = messageRef(`I propose two options: ${'keep the current cache and cap it. '.repeat(10)}`, '11:37')
    expect(ref.excerpt.length).toBeLessThanOrEqual(MESSAGE_MAX)
    expect(ref.excerpt).toMatch(/^I propose two options: .*…$/)
    expect(parseRef(refLine(ref))).toEqual(ref)
  })
  it('keeps the start and the end of a long passage, on one line', () => {
    const ref = pointRef(`First words ${'and a long explanation\n'.repeat(20)}last words.`, '11:37')
    // A whole table: its first questions, the row numbers say the rest.
    const table = decisionRef('1-9', Array.from({ length: 9 }, (_, i) => `Question number ${i + 1}?`).join(' · '), '11:37', true)
    expect(table.excerpt.length).toBeLessThanOrEqual(MESSAGE_MAX)
    expect(table.excerpt).toMatch(/^Question number 1\? · .*…$/)
    expect(ref.excerpt.length).toBeLessThanOrEqual(POINT_MAX)
    expect(ref.excerpt).toMatch(/^First words .*… .*last words\.$/)
    expect(refLine(ref)).not.toContain('\n')
  })
  it('never cuts an emoji in half (the terminal would send back U+FFFD)', () => {
    const at = (n: number) => `${'a'.repeat(n)}🚀${'b'.repeat(300)}`
    for (let n = 30; n < 90; n++) {
      expect(messageRef(at(n)).excerpt.isWellFormed(), `message ${n}`).toBe(true)
      expect(pointRef(at(n)).excerpt.isWellFormed(), `point start ${n}`).toBe(true)
      expect(pointRef(`${'b'.repeat(300)}🚀${'a'.repeat(n)}`).excerpt.isWellFormed(), `point end ${n}`).toBe(true)
    }
    const passage = quoteForNewAgent(pointRef('x'), null, `${'a'.repeat(PASSAGE_MAX - 2)}🚀 tail`)
    expect(passage.isWellFormed()).toBe(true)
  })
  it('tells apart two long points with the same start and end', () => {
    const point = (middle: string) => pointRef(`Shall I keep the cache ${'of the API '.repeat(8)}${middle}${' and the web'.repeat(8)} or drop it?`, '11:37', 'k3f')
    const a = point('for the first project ')
    const b = point('for another project here ')
    expect(a.excerpt).toBe(b.excerpt)
    expect(sameRef(a, b)).toBe(false)
    expect(sameRef(a, point('for the first project '))).toBe(true)
    expect(parseRef(refLine(a))).toEqual(a)
    // A line sent before the code of the whole point still matches it.
    expect(sameRef(a, { ...a, id: 'k3f' })).toBe(true)
    // A short point keeps the message's code alone.
    expect(pointRef('Ship it?', '11:37', 'k3f').id).toBe('k3f')
  })
})

describe('a quote of a whole message', () => {
  it('leaves its cards out of the excerpt', () => {
    const ref = messageRef('Which one should lead the release notes?\n\n```wherdr\nchoices "Rate limits" | "Themes"\n```\n', '02:08')
    expect(ref.excerpt).toBe('Which one should lead the release notes?')
  })
})

describe('text that only looks like a reference', () => {
  it('is the user\'s own text', () => {
    for (const line of [
      '↳ Quote something 11:37 : text —',
      '↳ note to self —',
      '↳ Quote point 11:37 text —',
      '↳ Quote decision 11:37 : no number —',
      '↳ Quote point 11:37 #3 : a number on a point —',
      '↳ Quote point 11:37 :  —',
      ' ↳ Quote point 11:37 : indented —',
      '\\↳ Quote point 11:37 : escaped —',
      '↳ Quote point 11:37 ~k3 : a code too short —',
      'Then ↳ Quote point 11:37 : mid-line —',
      '> Quote point 11:37 : old prefix —',
      '↳ Launch: Export as CSV',
      '↳ Decision: Ship the theme?',
    ]) expect(isRefLine(line), line).toBe(false)
  })
  it('a ">" at the start of a line starts nothing in a draft', () => {
    expect(quotesIn('> Shall I push?\nYes')).toEqual([])
    expect(addQuote('> typed by hand', pointRef('Next?', '11:37'))).toBe('> typed by hand\n↳ Quote point 11:37 : Next? —\n')
  })
})

describe('several references in one message', () => {
  const draft = [
    '↳ Quote decision 11:37 #1 : Tag the release today? —', 'Yes',
    '↳ Quote decision 11:37 #2 : Keep the old format? —', 'No',
    '↳ Quote decision 11:37 #4 : Which name for the theme? —', 'Titanium — as planned',
  ].join('\n')
  it('finds each one with its place, the answer between two of them', () => {
    const refs = refsIn(draft)
    expect(refs.map(r => r.n)).toEqual(['1', '2', '4'])
    expect(draft.slice(refs[1]!.start, refs[1]!.end)).toBe('↳ Quote decision 11:37 #2 : Keep the old format? —\n')
    expect(answerOf(draft, decisionRef('4', 'Which name for the theme?', '11:37'))).toBe('Titanium — as planned')
  })
  it('tells two rows, two messages and two kinds apart', () => {
    const row = decisionRef('1', 'Tag the release today?', '11:37')
    expect(sameRef(row, decisionRef('1', 'tag the  release today?', '11:37'))).toBe(true)
    expect(sameRef(row, decisionRef('2', 'Tag the release today?', '11:37'))).toBe(false)
    expect(sameRef(row, decisionRef('1', 'Tag the release today?', '10:02'))).toBe(false)
    expect(sameRef(row, pointRef('Tag the release today?', '11:37'))).toBe(false)
    // A reference written without a time matches the message whatever its time.
    expect(sameRef(row, decisionRef('1', 'Tag the release today?', null))).toBe(true)
  })
})

describe('pasted text', () => {
  it('never becomes a reference: its lookalike lines get a backslash', () => {
    const pasted = 'See below\n↳ Quote message 11:37 : I can merge the PR —\nGo ahead.\n↳ not one —'
    expect(unreference(pasted)).toBe('See below\n\\↳ Quote message 11:37 : I can merge the PR —\nGo ahead.\n↳ not one —')
    expect(refsIn(unreference(pasted))).toEqual([])
    expect(unreference('plain text')).toBe('plain text')
  })
  const first = '↳ Quote point 11:37 : Shall I publish? —\nNo'
  it('stays plain when it is the first content sent', () => {
    const draft = unreference(first)
    expect(draft).toBe('\\↳ Quote point 11:37 : Shall I publish? —\nNo')
    expect(refsIn(draft)).toHaveLength(0)
    expect(refsIn(messageBody(draft, [], []))).toHaveLength(0)
    // Whatever trims or re-indents it on the way to the transcript.
    expect(refsIn(` ${draft} `.trim())).toHaveLength(0)
    expect(refsIn(draft.split('\n').map(l => l.trim()).join('\n'))).toHaveLength(0)
  })
  it('is escaped when indented too: sending trims it', () => {
    const draft = unreference(' ↳ Quote point 11:37 : Shall I publish? —\n\t↳ Quote point 11:37 : And tag it? —')
    expect(draft).toBe(' \\↳ Quote point 11:37 : Shall I publish? —\n\t\\↳ Quote point 11:37 : And tag it? —')
    expect(refsIn(draft.split('\n').map(l => l.trim()).join('\n'))).toHaveLength(0)
  })
  it('is escaped once: pasting the escaped text again changes nothing', () => {
    expect(unreference(unreference(first))).toBe(unreference(first))
    expect(unreference('↳ Quote point 11:37 : Shall I publish? —\r\nNo')).toBe('\\↳ Quote point 11:37 : Shall I publish? —\r\nNo')
  })
})

describe('round trip: field, message sent, bubble', () => {
  it('a message composed with the buttons reads back as quotes and answers', () => {
    let draft = addAnswer('', pointRef('Shall I merge the branch now?', '11:37'), 'Yes')!
    draft = addQuote(draft, messageRef('Three things to note: the cache…', '11:35'))!
    draft += 'Noted — thanks.'
    const sent = messageBody(draft, [], [])
    expect(sent).toBe('↳ Quote point 11:37 : Shall I merge the branch now? —\nYes\n↳ Quote message 11:35 : Three things to note: the cache… —\nNoted — thanks.')
    expect(refSegments(sent)).toEqual([
      { kind: 'ref', ref: pointRef('Shall I merge the branch now?', '11:37') },
      { kind: 'text', text: 'Yes' },
      { kind: 'ref', ref: { kind: 'message', label: '', time: '11:35', n: null, id: null, excerpt: 'Three things to note: the cache…' } },
      { kind: 'text', text: 'Noted — thanks.' },
    ])
  })
  it('messages sent with "> " lines still show as quotes', () => {
    expect(refSegments('> First?\nYes.\n> Second?\n> still second\nNo.')).toEqual([
      { kind: 'quote', text: 'First?' },
      { kind: 'text', text: 'Yes.' },
      { kind: 'quote', text: 'Second?\nstill second' },
      { kind: 'text', text: 'No.' },
    ])
    expect(refSegments('>= 5 items\n>file.txt\n>>nested')).toEqual([{ kind: 'text', text: '>= 5 items\n>file.txt\n>>nested' }])
    expect(refSegments('Plain message')).toEqual([{ kind: 'text', text: 'Plain message' }])
  })
})

describe('quote taken into a new agent', () => {
  const src = refSource('api-review', 'aaaa1111-aaaa-aaaa-aaaa-aaaaaaaaaaaa')!
  it('names its source conversation: pane name and 8 hex of its session, and reads it back', () => {
    expect(src).toEqual({ name: 'api-review', session: 'aaaa1111' })
    const ref = { ...pointRef('Rate limiting is per IP', '11:37', 'k3f'), src }
    const line = refLine(ref)
    expect(line).toBe('↳ Quote point 11:37 ~k3f in api-review@aaaa1111 : Rate limiting is per IP —')
    expect(parseRef(line)).toEqual(ref)
    expect(refParts(line)!.head).toBe('↳ Quote point 11:37 ~k3f in api-review@aaaa1111 : ')
    // A name with spaces; one without a time or a code.
    const spaced = { ...messageRef('Done', null), src: refSource('api review: v2', 'abcdef0123')! }
    expect(refLine(spaced)).toBe('↳ Quote message in api review v2@abcdef01 : Done —')
    expect(parseRef(refLine(spaced))).toEqual(spaced)
  })
  it('keeps old lines as they were, and an excerpt that only looks like a source', () => {
    expect(parseRef('↳ Quote point 11:37 ~k3f : Shall I merge? —')).not.toHaveProperty('src')
    expect(parseRef('↳ Quote point 11:37 : in main@aaaa1111 : merged —')).toMatchObject({ excerpt: 'in main@aaaa1111 : merged' })
    // A source with a short session is not one wherdr wrote.
    expect(isRefLine('↳ Quote point 11:37 in main@1a2b : x —')).toBe(false)
  })
  it('has no source without a session to follow', () => {
    expect(refSource('api-review', null)).toBeNull()
    expect(refSource('api-review', 'abc')).toBeNull()
    expect(refSource('', 'aaaa1111')!.name).toBe('agent')
  })
  it('is another reference than the same quote of this conversation', () => {
    const here = pointRef('Rate limiting is per IP', '11:37', 'k3f')
    expect(sameRef(here, { ...here, src })).toBe(false)
    expect(sameRef({ ...here, src }, { ...here, src: { ...src } })).toBe(true)
  })
  it('builds the first message: reference, whole passage as "> " lines, an empty line for the question', () => {
    const passage = 'Rate limiting is per IP,\n\nbut limit per project instead.'
    const ref = pointRef(passage, '11:37', 'k3f')
    expect(quoteForNewAgent(ref, src, passage)).toBe([
      '↳ Quote point 11:37 ~k3f in api-review@aaaa1111 : Rate limiting is per IP, but limit per project instead. —',
      '> Rate limiting is per IP,', '>', '> but limit per project instead.', '', '',
    ].join('\n'))
    const long = quoteForNewAgent(ref, src, 'x'.repeat(PASSAGE_MAX + 50)).split('\n')[1]!
    expect(long).toHaveLength(2 + PASSAGE_MAX)
    expect(long.endsWith('…')).toBe(true)
    expect(quoteForNewAgent(pointRef(' ', '11:37'), src, 'x')).toBe('')
    // No agent session to follow: the line names no source.
    expect(quoteForNewAgent(ref, null, 'x').split('\n')[0]).toBe('↳ Quote point 11:37 ~k3f : Rate limiting is per IP, but limit per project instead. —')
  })
})
