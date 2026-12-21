// Home's second line under "herdr-core is not responding": what to do about it.
// No HC_SOCKET (and no default session found at startup) is a configuration
// problem: starting hc alone does not fix it.
export const FIRST_LAUNCH_URL = 'https://github.com/afloury/wherdr/blob/v3/docs/quick-start.md#quick-start'

export function coreNoticeHint(errorKind: string | undefined) {
  return errorKind === 'configuration'
    ? { text: "Start wherdr with HC_SOCKET set to your hc session's socket.", link: 'See First launch' }
    : { text: 'Run hc server start for the configured core session.', link: null }
}
