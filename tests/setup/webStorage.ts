// Node 25+ defines its own global localStorage, which is undefined unless node
// runs with --localstorage-file. The Nuxt test environment only copies the
// happy-dom globals Node lacks, so components would see that empty one: put an
// in-memory happy-dom Storage in its place.
import { Storage } from 'happy-dom'

for (const name of ['localStorage', 'sessionStorage'] as const) {
  if (!globalThis[name]) {
    Object.defineProperty(globalThis, name, { value: new Storage(), configurable: true, writable: true })
  }
}
