import { expect, it } from 'vitest'
import { coreNoticeHint } from '../app/utils/coreNotice'

it('says "Run hc server start" only when HC_SOCKET is set, and what to set when it is not', () => {
  expect(coreNoticeHint(undefined)).toEqual({ text: 'Run hc server start for the configured core session.', link: null })
  expect(coreNoticeHint('configuration')).toEqual({ text: "Start wherdr with HC_SOCKET set to your hc session's socket.", link: 'See First launch' })
})
