import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useRouter } from '#app'
import ChatMarkdown from '~/components/ChatMarkdown.vue'
import QuotedText from '~/components/QuotedText.vue'
import { coordinators } from '~/composables/useCoordinators'
import type { CoordinatorView } from '#shared/pm/coordinator'

// WHR-864: a task id of a known project shows as its key badge, in the
// project's colour; a tap opens the task's sheet over the conversation.
const click = (el: Element) => { const e = new MouseEvent('click', { bubbles: true, cancelable: true }); el.dispatchEvent(e); return e.defaultPrevented }

describe('task ids in the conversation', () => {
  afterEach(() => { coordinators.value = [] })

  it('badges a known key in a reply and in the user\'s words, and opens the sheet', async () => {
    coordinators.value = [{ project: 'ACME', name: 'Acme', color: 'blue', terminal: 't1' } as CoordinatorView]
    const push = vi.spyOn(useRouter(), 'push').mockResolvedValue(undefined)
    const reply = await mountSuspended(ChatMarkdown, { props: { typing: null, html: '<p>Merged <strong>ACME-12</strong>, OTHER-3 and <code>ACME-4</code>.</p>' } })
    const badges = reply.findAll('[data-testid="project-badge"]')
    expect(badges.map(b => b.text())).toEqual(['ACME-12'])
    expect(badges[0]!.attributes('style')).toContain('--project-blue')
    expect(reply.text()).toBe('Merged ACME-12, OTHER-3 and ACME-4.')
    expect(click(badges[0]!.element)).toBe(true)

    const user = await mountSuspended(QuotedText, { props: { text: 'What about ACME-5?' } })
    expect(user.findAll('[data-testid="project-badge"]').map(b => b.text())).toEqual(['ACME-5'])
    expect(click(user.find('[data-testid="project-badge"]').element)).toBe(true)
    expect(push.mock.calls.map(c => (c[0] as { query: unknown }).query)).toEqual([{ task: 'ACME-12' }, { task: 'ACME-5' }])
    push.mockRestore()
    reply.unmount()
    user.unmount()
  }, 40000)
})
