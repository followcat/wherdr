// Late navigations: a navigation decided after an await (a request, a
// confirm) is dropped once any newer navigation happened meanwhile, so a late
// answer never moves the user away from where they went since (docs/design.md,
// Instant interactions). `here` returns the navigation's identity: once it
// changes the guard stays closed, even back on the same page.
export function stayGuard(here: () => unknown) {
  const from = here()
  let left = false
  return <R>(go: () => R): R | undefined => {
    left ||= !Object.is(here(), from)
    return left ? undefined : go()
  }
}

// Taken before the await, called after it:
// `const stay = whileHere(); const p = await launch(); if (p) stay(() => navigateTo(panePath(p.id)))`.
// Vue Router sets a new current route object on every finished navigation, a
// query change included (Settings opened as a panel beside a conversation).
export const whileHere = () => { const router = useRouter(); return stayGuard(() => router.currentRoute.value) }
