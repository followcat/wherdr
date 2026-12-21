// The number each Home counter last showed, by id: a counter mounted again (a new
// machine panel) rolls from it rather than appearing at its new value.
const last = new Map<string, number>()

// The number a counter starts from (its own value on the first paint); remembers value.
export function statStart(id: string, value: number) {
  const from = last.get(id) ?? value
  last.set(id, value)
  return from
}
